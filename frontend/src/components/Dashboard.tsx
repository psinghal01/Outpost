import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Link, useNavigate } from 'react-router-dom';
import './landing/landingmain.css';
import LandingNav from './landing/LandingNav';
import {
  BracketCard,
  DoubleBorderCard,
  FadeUp,
  PrimaryCtaLink,
  RailContainer,
  RailLine,
  SectionLabel,
} from './landing/LandingHelpers';
import { useLandingBodyClass } from './landing/useReveal';
import { BACKEND_UPLOAD_URL } from '../config';
import { getApiErrorMessage } from '../utils/errors';

export interface DashboardDeployment {
  id: string;
  repoUrl: string;
  deployedUrl: string;
  status: string;
  installCommand: string | null;
  buildCommand: string | null;
  outputDir: string | null;
  envKeys: string[];
  createdAt: string;
  updatedAt: string;
}

async function fetchDeploymentsList(signal: AbortSignal): Promise<DashboardDeployment[]> {
  const res = await axios.get<{ deployments: DashboardDeployment[] }>(
    `${BACKEND_UPLOAD_URL}/deployments`,
    { signal },
  );
  return Array.isArray(res.data?.deployments) ? res.data.deployments : [];
}

function getStatusColor(status: string): { color: string; bg: string; border: string } {
  if (status === 'deployed') {
    return {
      color: 'var(--green)',
      bg: 'rgba(74, 222, 128, 0.08)',
      border: 'rgba(74, 222, 128, 0.25)',
    };
  }
  if (status === 'failed') {
    return {
      color: 'var(--error)',
      bg: 'var(--error-bg)',
      border: 'var(--error-border)',
    };
  }
  return {
    color: 'var(--primary)',
    bg: 'rgba(192, 132, 252, 0.08)',
    border: 'rgba(192, 132, 252, 0.25)',
  };
}

export function Dashboard() {
  useLandingBodyClass(false);
  const navigate = useNavigate();
  const [deployments, setDeployments] = useState<DashboardDeployment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const runFetch = useCallback((controller: AbortController) => {
    fetchDeploymentsList(controller.signal)
      .then((list) => {
        setError(null);
        setDeployments(list);
      })
      .catch((err: unknown) => {
        if (axios.isCancel(err)) return;
        setError(getApiErrorMessage(err, 'Failed to load deployments.'));
      })
      .finally(() => {
        if (abortControllerRef.current === controller) {
          setLoading(false);
        }
      });
  }, []);

  const handleRefresh = useCallback(() => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setError(null);
    setLoading(true);
    runFetch(controller);
  }, [runFetch]);

  useEffect(() => {
    const controller = new AbortController();
    abortControllerRef.current = controller;
    runFetch(controller);
    return () => {
      controller.abort();
    };
  }, [runFetch]);

  const handleRedeploy = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      const res = await axios.post<{ id: string }>(
        `${BACKEND_UPLOAD_URL}/deployments/${id}/redeploy`,
      );
      if (res.data?.id) {
        navigate(`/deploy?id=${res.data.id}`);
      }
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, 'Redeploy failed.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (
      typeof window !== 'undefined' &&
      typeof window.confirm === 'function' &&
      !window.confirm(`Delete deployment ${id}? This will remove its build artifacts and logs.`)
    ) {
      return;
    }
    setBusyId(id);
    setError(null);
    try {
      await axios.delete(`${BACKEND_UPLOAD_URL}/deployments/${id}`);
      setDeployments((prev) => prev.filter((item) => item.id !== id));
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, 'Delete failed.'));
    } finally {
      setBusyId(null);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return deployments.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (!q) return true;
      return item.repoUrl.toLowerCase().includes(q) || item.id.toLowerCase().includes(q);
    });
  }, [deployments, search, statusFilter]);

  return (
    <div
      className="landingmain-container"
      style={{
        minHeight: '100vh',
        background: 'var(--bg)',
        color: 'var(--text-primary)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <LandingNav />
      <RailLine />

      <div style={{ flex: 1, padding: 'clamp(32px, 5vw, 56px) clamp(12px, 3vw, 20px)' }}>
        <RailContainer style={{ padding: 'clamp(20px, 3vw, 36px)' }}>
          <FadeUp>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'flex-end',
                gap: 16,
                marginBottom: 28,
              }}
            >
              <div>
                <SectionLabel text="// Control Plane" />
                <h1
                  style={{
                    fontFamily: 'var(--font-body)',
                    fontSize: 'clamp(24px, 4vw, 34px)',
                    fontWeight: 500,
                    letterSpacing: '-0.03em',
                  }}
                >
                  Deployments Dashboard
                </h1>
              </div>

              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <button
                  type="button"
                  onClick={handleRefresh}
                  style={{
                    background: 'rgba(255,255,255,0.04)',
                    color: 'var(--text-secondary)',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: '8px 14px',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  Refresh
                </button>
                <PrimaryCtaLink label="New Deployment" />
              </div>
            </div>
          </FadeUp>

          {/* Filters */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 12,
              marginBottom: 24,
            }}
          >
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by repository URL or deployment ID..."
              aria-label="Filter deployments"
              style={{
                flex: '1 1 240px',
                background: 'rgba(0, 0, 0, 0.4)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: '10px 14px',
                color: 'var(--text-primary)',
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                outline: 'none',
              }}
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
              style={{
                background: 'rgba(0, 0, 0, 0.5)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: '10px 14px',
                color: 'var(--text-primary)',
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                outline: 'none',
              }}
            >
              <option value="all">All statuses</option>
              <option value="deployed">Deployed</option>
              <option value="building">Building</option>
              <option value="uploaded">Uploaded</option>
              <option value="failed">Failed</option>
            </select>
          </div>

          {error && (
            <p
              role="alert"
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                color: 'var(--error)',
                background: 'var(--error-bg)',
                border: '1px solid var(--error-border)',
                borderRadius: 8,
                padding: '10px 12px',
                marginBottom: 20,
              }}
            >
              ✖ {error}
            </p>
          )}

          {loading ? (
            <p style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-muted)' }}>
              Loading deployments...
            </p>
          ) : filtered.length === 0 ? (
            <BracketCard>
              <div style={{ textAlign: 'center', padding: '24px 12px' }}>
                <p
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 13,
                    color: 'var(--text-muted)',
                    marginBottom: 16,
                  }}
                >
                  {deployments.length === 0
                    ? 'No deployments found yet.'
                    : 'No deployments match your filter.'}
                </p>
                <PrimaryCtaLink label="Deploy your first repo" size="md" />
              </div>
            </BracketCard>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {filtered.map((item) => {
                const badge = getStatusColor(item.status);
                const isBusy = busyId === item.id;
                return (
                  <DoubleBorderCard key={item.id} innerStyle={{ padding: '18px 20px' }}>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 16,
                      }}
                    >
                      <div
                        style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            flexWrap: 'wrap',
                          }}
                        >
                          <span
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: 12,
                              color: 'var(--primary)',
                              fontWeight: 600,
                            }}
                          >
                            {item.id}
                          </span>
                          <span
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: 10,
                              textTransform: 'uppercase',
                              letterSpacing: '0.1em',
                              color: badge.color,
                              background: badge.bg,
                              border: `1px solid ${badge.border}`,
                              borderRadius: 999,
                              padding: '2px 8px',
                            }}
                          >
                            {item.status}
                          </span>
                          <span
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: 11,
                              color: 'var(--text-faint)',
                            }}
                          >
                            {new Date(item.createdAt).toLocaleString()}
                          </span>
                        </div>

                        <p
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 13,
                            color: 'var(--text-primary)',
                            wordBreak: 'break-all',
                          }}
                        >
                          {item.repoUrl}
                        </p>

                        <a
                          href={item.deployedUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 12,
                            color: 'var(--green)',
                            textDecoration: 'none',
                            wordBreak: 'break-all',
                          }}
                        >
                          ↗ {item.deployedUrl}
                        </a>

                        {(item.installCommand ||
                          item.buildCommand ||
                          item.outputDir ||
                          item.envKeys.length > 0) && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                            {item.installCommand && (
                              <span
                                style={{
                                  fontFamily: 'var(--font-mono)',
                                  fontSize: 10,
                                  color: 'var(--text-secondary)',
                                  border: '1px solid var(--border)',
                                  borderRadius: 4,
                                  padding: '2px 6px',
                                }}
                              >
                                install: {item.installCommand}
                              </span>
                            )}
                            {item.buildCommand && (
                              <span
                                style={{
                                  fontFamily: 'var(--font-mono)',
                                  fontSize: 10,
                                  color: 'var(--text-secondary)',
                                  border: '1px solid var(--border)',
                                  borderRadius: 4,
                                  padding: '2px 6px',
                                }}
                              >
                                build: {item.buildCommand}
                              </span>
                            )}
                            {item.outputDir && (
                              <span
                                style={{
                                  fontFamily: 'var(--font-mono)',
                                  fontSize: 10,
                                  color: 'var(--text-secondary)',
                                  border: '1px solid var(--border)',
                                  borderRadius: 4,
                                  padding: '2px 6px',
                                }}
                              >
                                out: {item.outputDir}
                              </span>
                            )}
                            {item.envKeys.length > 0 && (
                              <span
                                style={{
                                  fontFamily: 'var(--font-mono)',
                                  fontSize: 10,
                                  color: 'var(--primary-dim)',
                                  border: '1px solid var(--border)',
                                  borderRadius: 4,
                                  padding: '2px 6px',
                                }}
                              >
                                {item.envKeys.length} env var{item.envKeys.length === 1 ? '' : 's'}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                        <Link
                          to={`/deploy?id=${item.id}`}
                          style={{
                            background: 'rgba(255,255,255,0.04)',
                            color: 'var(--text-secondary)',
                            border: '1px solid var(--border)',
                            borderRadius: 6,
                            padding: '6px 12px',
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                            textDecoration: 'none',
                          }}
                        >
                          View Logs
                        </Link>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRedeploy(item.id)}
                          style={{
                            background: 'rgba(192, 132, 252, 0.12)',
                            color: 'var(--primary)',
                            border: '1px solid rgba(192, 132, 252, 0.3)',
                            borderRadius: 6,
                            padding: '6px 12px',
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                            cursor: isBusy ? 'not-allowed' : 'pointer',
                          }}
                        >
                          Redeploy
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(item.id)}
                          style={{
                            background: 'var(--error-bg)',
                            color: 'var(--error)',
                            border: '1px solid var(--error-border)',
                            borderRadius: 6,
                            padding: '6px 12px',
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11,
                            cursor: isBusy ? 'not-allowed' : 'pointer',
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </DoubleBorderCard>
                );
              })}
            </div>
          )}
        </RailContainer>
      </div>
    </div>
  );
}
