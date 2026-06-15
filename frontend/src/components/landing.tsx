import { useState, useEffect, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import axios from 'axios';
import { useSearchParams } from 'react-router-dom';
import './landing/landingmain.css';
import LandingNav from './landing/LandingNav';
import {
  RailLine,
  RailContainer,
  FadeUp,
  SectionLabel,
  BracketCard,
  DoubleBorderCard,
  TerminalHeader,
} from './landing/LandingHelpers';
import { useLandingBodyClass } from './landing/useReveal';
import {
  BACKEND_UPLOAD_URL,
  MAX_POLL_ERRORS,
  POLL_INTERVAL_MS,
  getSandboxUrl,
  isValidDeploymentId,
} from '../config';
import { type EnvVarItem, parseDotEnv } from '../utils/envParser';
import { getApiErrorMessage } from '../utils/errors';

interface EnvVarRow extends EnvVarItem {
  id: string;
}

function createEnvRowId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const TERMINAL_LINE_STYLE: React.CSSProperties = {
  fontFamily: 'var(--font-mono)',
  fontSize: 'clamp(10px, 2.5vw, 12px)',
};

const BUILD_INPUT_STYLE: React.CSSProperties = {
  background: 'rgba(0, 0, 0, 0.4)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  padding: '8px 10px',
  color: 'var(--text-primary)',
  fontFamily: 'var(--font-mono)',
  fontSize: 12,
  outline: 'none',
};

const ENV_INPUT_STYLE: React.CSSProperties = {
  ...BUILD_INPUT_STYLE,
  flex: 1,
  minWidth: 0,
  padding: '6px 8px',
  fontSize: 11,
};

export function Landing() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [repoUrl, setRepoUrl] = useState('');
  const [submittedRepoUrl, setSubmittedRepoUrl] = useState('');
  const [uploadId, setUploadId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [deployed, setDeployed] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [status, setStatus] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showBuildSettings, setShowBuildSettings] = useState(false);
  const [installCommand, setInstallCommand] = useState('');
  const [buildCommand, setBuildCommand] = useState('');
  const [outputDir, setOutputDir] = useState('');
  const [envVars, setEnvVars] = useState<EnvVarRow[]>([]);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeIdRef = useRef('');
  const isPollingRef = useRef(false);
  const nextLogIndexRef = useRef(0);
  const pollErrorsRef = useRef(0);
  const logsEndRef = useRef<HTMLDivElement>(null);

  const stopPolling = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    isPollingRef.current = false;
  }, []);

  const resetDeploymentState = useCallback(() => {
    stopPolling();
    activeIdRef.current = '';
    setUploading(false);
    setDeployed(false);
    setUploadId('');
    setSubmittedRepoUrl('');
    setLogs([]);
    setStatus('');
    setErrorMsg(null);
    nextLogIndexRef.current = 0;
    pollErrorsRef.current = 0;
  }, [stopPolling]);

  const startPolling = useCallback(
    (id: string, controller: AbortController) => {
      const fetchLogs = async () => {
        try {
          const logsResponse = await axios.get(`${BACKEND_UPLOAD_URL}/logs`, {
            params: { id, fromIndex: nextLogIndexRef.current },
            signal: controller.signal,
          });
          const incoming: string[] = logsResponse.data?.logs ?? [];
          if (incoming.length > 0) {
            setLogs((prev) => [...prev, ...incoming]);
            nextLogIndexRef.current =
              typeof logsResponse.data?.nextIndex === 'number'
                ? logsResponse.data.nextIndex
                : nextLogIndexRef.current + incoming.length;
          }
          return true;
        } catch (logErr) {
          if (!axios.isCancel(logErr)) {
            console.error('Error checking logs:', logErr);
          }
          return false;
        }
      };

      const pollOnce = async () => {
        if (isPollingRef.current) return;
        isPollingRef.current = true;
        try {
          const response = await axios.get(`${BACKEND_UPLOAD_URL}/status`, {
            params: { id },
            signal: controller.signal,
          });
          const currentStatus: string = response.data.status;
          setStatus(currentStatus);
          pollErrorsRef.current = 0;

          const logsOk = await fetchLogs();

          if (currentStatus === 'deployed') {
            if (!logsOk) await fetchLogs();
            stopPolling();
            setDeployed(true);
            setUploading(false);
          } else if (currentStatus === 'failed' || currentStatus === 'unknown') {
            if (!logsOk && currentStatus === 'failed') await fetchLogs();
            stopPolling();
            setUploading(false);
            setErrorMsg(
              currentStatus === 'unknown'
                ? 'Deployment job was not found or expired.'
                : 'Build failed. Check the status log below for details.',
            );
          }
        } catch (err) {
          if (axios.isCancel(err)) return;
          console.error('Error checking status:', err);
          pollErrorsRef.current += 1;
          if (pollErrorsRef.current >= MAX_POLL_ERRORS) {
            stopPolling();
            setUploading(false);
            setErrorMsg('Lost connection to the API while checking deployment status.');
          }
        } finally {
          isPollingRef.current = false;
        }
      };

      void pollOnce();
      intervalRef.current = setInterval(() => {
        void pollOnce();
      }, POLL_INTERVAL_MS);
    },
    [stopPolling],
  );

  const beginPolling = useCallback(
    (id: string) => {
      stopPolling();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      activeIdRef.current = id;
      nextLogIndexRef.current = 0;
      pollErrorsRef.current = 0;
      startPolling(id, controller);
    },
    [startPolling, stopPolling],
  );

  useLandingBodyClass(false);

  useEffect(() => {
    return () => {
      stopPolling();
    };
  }, [stopPolling]);

  useEffect(() => {
    const paramId = searchParams.get('id')?.trim() || '';
    if (!paramId) {
      if (activeIdRef.current) {
        resetDeploymentState();
      }
      return;
    }
    if (!isValidDeploymentId(paramId) || paramId === activeIdRef.current) {
      return;
    }

    resetDeploymentState();
    setUploadId(paramId);
    setStatus('checking');
    beginPolling(paramId);
  }, [searchParams, beginPolling, resetDeploymentState]);

  useEffect(() => {
    if (logsEndRef.current) {
      logsEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs]);

  const handleDeploy = async () => {
    if (isDeployInProgress) return;
    const trimmedUrl = repoUrl.trim();
    if (!trimmedUrl) return;

    resetDeploymentState();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setSubmittedRepoUrl(trimmedUrl);
    setUploading(true);

    try {
      const cleanedEnvVars = envVars
        .map((item) => ({ key: item.key.trim(), value: item.value }))
        .filter((item) => item.key.length > 0);
      const res = await axios.post(
        `${BACKEND_UPLOAD_URL}/deploy`,
        {
          repoURL: trimmedUrl,
          ...(installCommand.trim() ? { installCommand: installCommand.trim() } : {}),
          ...(buildCommand.trim() ? { buildCommand: buildCommand.trim() } : {}),
          ...(outputDir.trim() ? { outputDir: outputDir.trim() } : {}),
          ...(cleanedEnvVars.length > 0 ? { envVars: cleanedEnvVars } : {}),
        },
        { signal: controller.signal },
      );
      const id = typeof res.data?.id === 'string' ? res.data.id.trim() : '';
      if (!isValidDeploymentId(id)) {
        setErrorMsg('Received an invalid deployment ID from the server.');
        setUploading(false);
        return;
      }
      setUploadId(id);
      setSearchParams({ id }, { replace: true });
      setUploading(false);
      beginPolling(id);
    } catch (err: unknown) {
      if (axios.isCancel(err)) return;
      console.error('Deployment request failed:', err);
      setErrorMsg(getApiErrorMessage(err, 'Deployment request failed. Please try again.'));
      setUploading(false);
    }
  };

  const isDeployInProgress =
    uploading ||
    (uploadId !== '' &&
      status !== 'checking' &&
      status !== 'failed' &&
      status !== 'unknown' &&
      !deployed &&
      !errorMsg);
  const isSubmitDisabled = isDeployInProgress || status === 'checking' || !repoUrl.trim();

  const handleReset = () => {
    resetDeploymentState();
    setSearchParams({}, { replace: true });
  };

  const getButtonLabel = () => {
    if (uploading) return 'Uploading code...';
    if (errorMsg || status === 'failed' || status === 'unknown') {
      return 'Deployment Failed (Try Again)';
    }
    if (status === 'checking') return 'Checking status...';
    if (uploadId && !deployed) return 'Deploying app...';
    if (deployed) return 'Deployed';
    return 'Deploy Now';
  };

  return (
    <div
      className="landingmain-container"
      style={{
        minHeight: '100vh',
        background: 'var(--bg)',
        color: 'var(--text-primary)',
        display: 'flex',
        flexDirection: 'column',
        backgroundImage:
          'radial-gradient(circle at 1px 1px, rgba(206, 159, 253, 0.49) 0.62px, transparent 0)',
        backgroundSize: '25px 25px',
        backgroundRepeat: 'repeat',
      }}
    >
      <LandingNav />

      <div style={{ opacity: 0.72, filter: 'blur(14px)', transform: 'translateY(18px)' }}>
        <RailLine />
      </div>

      <div
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 'clamp(24px, 6vw, 60px) clamp(12px, 3vw, 20px)',
        }}
      >
        <RailContainer
          style={{
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            width: '100%',
            padding: '40px 0',
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 'min(480px, 100%)',
              margin: '0 auto',
              position: 'relative',
              zIndex: 1,
            }}
          >
            <FadeUp>
              <div style={{ textAlign: 'center', marginBottom: 32 }}>
                <SectionLabel text="// Pipeline" />
                <h1
                  style={{
                    fontFamily: 'var(--font-body)',
                    fontSize: 'clamp(22px, 5vw, 28px)',
                    fontWeight: 500,
                    letterSpacing: '-0.02em',
                    color: 'var(--text-primary)',
                  }}
                >
                  Deploy repository
                </h1>
              </div>

              {/* Deployment Card */}
              <BracketCard>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleDeploy();
                  }}
                  style={{ display: 'flex', flexDirection: 'column', gap: 20 }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <label
                      htmlFor="repo-url-input"
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11,
                        letterSpacing: '0.1em',
                        textTransform: 'uppercase',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      GitHub Repository URL
                    </label>
                    <input
                      id="repo-url-input"
                      type="text"
                      inputMode="url"
                      onChange={(e) => {
                        setRepoUrl(e.target.value);
                        if (
                          deployed ||
                          errorMsg ||
                          status === 'checking' ||
                          status === 'failed' ||
                          status === 'unknown'
                        ) {
                          resetDeploymentState();
                          setSearchParams({}, { replace: true });
                        }
                      }}
                      value={repoUrl}
                      disabled={isDeployInProgress}
                      placeholder="https://github.com/username/repo"
                      style={{
                        background: 'rgba(0, 0, 0, 0.4)',
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                        padding: '12px 14px',
                        color: 'var(--text-primary)',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 13,
                        outline: 'none',
                        transition: 'border-color 0.2s, box-shadow 0.2s',
                      }}
                      onFocus={(e) => {
                        e.currentTarget.style.borderColor = 'var(--primary-dim)';
                        e.currentTarget.style.boxShadow = '0 0 12px var(--primary-glow)';
                      }}
                      onBlur={(e) => {
                        e.currentTarget.style.borderColor = 'var(--border)';
                        e.currentTarget.style.boxShadow = 'none';
                      }}
                    />
                  </div>

                  {/* Collapsible Build & Environment Settings */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <button
                      type="button"
                      onClick={() => setShowBuildSettings((prev) => !prev)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        color: 'var(--primary-dim)',
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11,
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      {showBuildSettings ? '▾' : '▸'} Build &amp; Environment Settings (Optional)
                    </button>

                    {showBuildSettings && (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 12,
                          padding: 12,
                          borderRadius: 8,
                          border: '1px solid var(--border)',
                          background: 'rgba(0, 0, 0, 0.25)',
                        }}
                      >
                        <input
                          type="text"
                          value={installCommand}
                          onChange={(e) => setInstallCommand(e.target.value)}
                          disabled={isDeployInProgress}
                          placeholder="Install command (e.g. npm ci)"
                          aria-label="Install Command"
                          style={BUILD_INPUT_STYLE}
                        />
                        <input
                          type="text"
                          value={buildCommand}
                          onChange={(e) => setBuildCommand(e.target.value)}
                          disabled={isDeployInProgress}
                          placeholder="Build command (e.g. npm run build)"
                          aria-label="Build Command"
                          style={BUILD_INPUT_STYLE}
                        />
                        <input
                          type="text"
                          value={outputDir}
                          onChange={(e) => setOutputDir(e.target.value)}
                          disabled={isDeployInProgress}
                          placeholder="Output directory (e.g. dist)"
                          aria-label="Output Directory"
                          style={BUILD_INPUT_STYLE}
                        />

                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            marginTop: 4,
                          }}
                        >
                          <span
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: 11,
                              color: 'var(--text-secondary)',
                            }}
                          >
                            Environment Variables ({envVars.length})
                          </span>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <label
                              style={{
                                fontFamily: 'var(--font-mono)',
                                fontSize: 11,
                                color: 'var(--primary)',
                                border: '1px solid var(--border)',
                                borderRadius: 6,
                                padding: '4px 8px',
                                cursor: isDeployInProgress ? 'not-allowed' : 'pointer',
                              }}
                            >
                              Upload .env
                              <input
                                type="file"
                                accept=".env,.env.*,text/plain"
                                disabled={isDeployInProgress}
                                style={{ display: 'none' }}
                                onChange={async (e) => {
                                  const file = e.target.files?.[0];
                                  if (!file) return;
                                  const text = await file.text();
                                  const parsed = parseDotEnv(text);
                                  setEnvVars((prev) => {
                                    const merged = new Map(prev.map((p) => [p.key, p]));
                                    for (const item of parsed) {
                                      const existing = merged.get(item.key);
                                      merged.set(item.key, {
                                        id: existing?.id ?? createEnvRowId(),
                                        key: item.key,
                                        value: item.value,
                                      });
                                    }
                                    return Array.from(merged.values());
                                  });
                                  e.target.value = '';
                                }}
                              />
                            </label>
                            <button
                              type="button"
                              disabled={isDeployInProgress}
                              onClick={() =>
                                setEnvVars((prev) => [
                                  ...prev,
                                  { id: createEnvRowId(), key: '', value: '' },
                                ])
                              }
                              style={{
                                background: 'transparent',
                                color: 'var(--text-secondary)',
                                border: '1px solid var(--border)',
                                borderRadius: 6,
                                padding: '4px 8px',
                                fontFamily: 'var(--font-mono)',
                                fontSize: 11,
                                cursor: isDeployInProgress ? 'not-allowed' : 'pointer',
                              }}
                            >
                              + Add
                            </button>
                          </div>
                        </div>

                        {envVars.map((envItem, idx) => (
                          <div
                            key={envItem.id}
                            style={{ display: 'flex', gap: 6, alignItems: 'center' }}
                          >
                            <input
                              type="text"
                              value={envItem.key}
                              disabled={isDeployInProgress}
                              placeholder="KEY"
                              aria-label={`Env key ${idx + 1}`}
                              onChange={(e) => {
                                const val = e.target.value;
                                setEnvVars((prev) =>
                                  prev.map((row, i) => (i === idx ? { ...row, key: val } : row)),
                                );
                              }}
                              style={ENV_INPUT_STYLE}
                            />
                            <input
                              type="password"
                              value={envItem.value}
                              disabled={isDeployInProgress}
                              placeholder="VALUE"
                              aria-label={`Env value ${idx + 1}`}
                              onChange={(e) => {
                                const val = e.target.value;
                                setEnvVars((prev) =>
                                  prev.map((row, i) => (i === idx ? { ...row, value: val } : row)),
                                );
                              }}
                              style={ENV_INPUT_STYLE}
                            />
                            <button
                              type="button"
                              disabled={isDeployInProgress}
                              aria-label={`Remove env ${idx + 1}`}
                              onClick={() => setEnvVars((prev) => prev.filter((_, i) => i !== idx))}
                              style={{
                                background: 'transparent',
                                color: 'var(--error)',
                                border: '1px solid var(--border)',
                                borderRadius: 6,
                                padding: '6px 8px',
                                fontFamily: 'var(--font-mono)',
                                fontSize: 11,
                                cursor: isDeployInProgress ? 'not-allowed' : 'pointer',
                              }}
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {errorMsg && (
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
                      }}
                    >
                      ✖ {errorMsg}
                    </p>
                  )}

                  <motion.button
                    type="submit"
                    whileHover={isSubmitDisabled ? {} : { scale: 1.02 }}
                    whileTap={isSubmitDisabled ? {} : { scale: 0.98 }}
                    disabled={isSubmitDisabled}
                    style={{
                      background: isSubmitDisabled ? 'rgba(255,255,255,0.04)' : 'var(--primary)',
                      color: isSubmitDisabled ? 'var(--text-muted)' : '#000',
                      border: 'none',
                      borderRadius: 8,
                      padding: '14px',
                      fontSize: 14,
                      fontWeight: 600,
                      fontFamily: 'var(--font-body)',
                      cursor: isSubmitDisabled ? 'not-allowed' : 'pointer',
                      transition: 'background 0.2s, color 0.2s',
                    }}
                  >
                    {getButtonLabel()}
                  </motion.button>

                  {isDeployInProgress && (
                    <button
                      type="button"
                      onClick={handleReset}
                      style={{
                        background: 'transparent',
                        color: 'var(--text-muted)',
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                        padding: '10px 14px',
                        fontSize: 12,
                        fontFamily: 'var(--font-mono)',
                        cursor: 'pointer',
                      }}
                    >
                      Cancel &amp; Reset
                    </button>
                  )}
                </form>
              </BracketCard>
            </FadeUp>

            {/* Console output while building */}
            <AnimatePresence>
              {(uploading || uploadId !== '') && (
                <motion.div
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -16 }}
                  transition={{ duration: 0.5 }}
                  style={{ marginTop: 24 }}
                >
                  <DoubleBorderCard
                    outerStyle={{
                      position: 'relative',
                      borderRadius: 16,
                      border: '1px solid var(--border)',
                    }}
                    innerStyle={{ borderRadius: 10, overflow: 'hidden' }}
                  >
                    <TerminalHeader title="status log" dotSize={8} />

                    {/* Terminal lines */}
                    <div
                      style={{
                        padding: 16,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        maxHeight: '280px',
                        overflowY: 'auto',
                      }}
                    >
                      <p
                        style={{
                          ...TERMINAL_LINE_STYLE,
                          color: 'var(--text-secondary)',
                          wordBreak: 'break-all',
                        }}
                      >
                        {submittedRepoUrl || repoUrl
                          ? `$ outpost deploy --repo ${submittedRepoUrl || repoUrl}`
                          : `$ outpost deploy --id ${uploadId}`}
                      </p>
                      {uploading && (
                        <p style={{ ...TERMINAL_LINE_STYLE, color: 'var(--primary-dim)' }}>
                          ✦ Cloned repository & uploading source files...
                        </p>
                      )}
                      {uploadId && (
                        <p style={{ ...TERMINAL_LINE_STYLE, color: 'var(--primary-dim)' }}>
                          ✦ Code uploaded. Build Job ID:{' '}
                          <span style={{ color: 'var(--primary)' }}>{uploadId}</span>
                        </p>
                      )}

                      {logs.map((log, index) => {
                        let color = 'var(--text-secondary)';
                        if (
                          log.includes('✖') ||
                          log.toLowerCase().includes('failed') ||
                          /\berror\b/i.test(log) ||
                          log.includes('-err]')
                        ) {
                          color = 'var(--error)'; // soft red
                        } else if (
                          log.includes('✓') ||
                          log.toLowerCase().includes('successfully') ||
                          log.toLowerCase().includes('live')
                        ) {
                          color = 'var(--green)';
                        } else if (log.includes('✦')) {
                          color = 'var(--primary-dim)';
                        }
                        return (
                          <p
                            key={index}
                            style={{
                              ...TERMINAL_LINE_STYLE,
                              color,
                              wordBreak: 'break-all',
                              whiteSpace: 'pre-wrap',
                            }}
                          >
                            {log}
                          </p>
                        );
                      })}

                      {uploadId && status === 'checking' && !errorMsg && logs.length === 0 && (
                        <p style={{ ...TERMINAL_LINE_STYLE, color: 'var(--purple-soft)' }}>
                          ✦ Fetching deployment status &amp; logs...
                        </p>
                      )}
                      {uploadId &&
                        !deployed &&
                        status !== 'checking' &&
                        status !== 'failed' &&
                        status !== 'unknown' &&
                        !errorMsg &&
                        logs.length === 0 && (
                          <p style={{ ...TERMINAL_LINE_STYLE, color: 'var(--purple-soft)' }}>
                            ✦ Enqueued in Redis. Waiting for worker build...
                          </p>
                        )}
                      {deployed && (
                        <>
                          <p style={{ ...TERMINAL_LINE_STYLE, color: 'var(--green)' }}>
                            ✓ Build finished. Deployed successfully to production!
                          </p>
                          <p style={{ ...TERMINAL_LINE_STYLE, color: 'var(--green)' }}>
                            ↗ URL: {getSandboxUrl(uploadId)}
                          </p>
                        </>
                      )}
                      <div ref={logsEndRef} />
                    </div>
                  </DoubleBorderCard>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Success Card */}
            <AnimatePresence>
              {deployed && (
                <motion.div
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -16 }}
                  transition={{ duration: 0.5 }}
                  style={{ marginTop: 24 }}
                >
                  <BracketCard
                    borderColor="var(--primary-dim)"
                    background="rgba(192,132,252,0.02)"
                    innerBorderColor="rgba(192,132,252,0.15)"
                    innerPadding="24px"
                  >
                    <h2
                      style={{
                        fontSize: 18,
                        fontWeight: 500,
                        color: 'var(--text-primary)',
                        marginBottom: 8,
                        fontFamily: 'var(--font-body)',
                      }}
                    >
                      Deployment Success
                    </h2>
                    <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 20 }}>
                      Your website has been deployed successfully to the cloud.
                    </p>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <label
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 10,
                            color: 'var(--text-muted)',
                          }}
                        >
                          Dev Sandbox URL
                        </label>
                        <input
                          readOnly
                          type="url"
                          value={getSandboxUrl(uploadId)}
                          onClick={(e) => e.currentTarget.select()}
                          style={{
                            background: 'rgba(0, 0, 0, 0.4)',
                            border: '1px solid var(--border)',
                            borderRadius: 6,
                            padding: '10px',
                            color: 'var(--text-secondary)',
                            fontFamily: 'var(--font-mono)',
                            fontSize: 'clamp(10px, 2.5vw, 12px)',
                            outline: 'none',
                            cursor: 'pointer',
                            width: '100%',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        />
                      </div>

                      <motion.a
                        href={getSandboxUrl(uploadId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        whileHover={{ scale: 1.02 }}
                        whileTap={{ scale: 0.98 }}
                        style={{
                          display: 'block',
                          textAlign: 'center',
                          background: 'var(--primary)',
                          color: '#000',
                          border: 'none',
                          borderRadius: 8,
                          padding: '12px',
                          fontSize: 13,
                          fontWeight: 600,
                          fontFamily: 'var(--font-body)',
                          textDecoration: 'none',
                          transition: 'background 0.2s',
                        }}
                      >
                        Visit Production Website →
                      </motion.a>
                    </div>
                  </BracketCard>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </RailContainer>
      </div>
    </div>
  );
}
