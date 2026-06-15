import React from 'react';
import { Link } from 'react-router-dom';
import {
  GITHUB_AUTHOR_HANDLE,
  GITHUB_AUTHOR_URL,
  GITHUB_DOCS_URL,
  GITHUB_REPO_URL,
} from '../../config';

export default function LandingFooter() {
  return (
    <footer
      style={{
        borderTop: '1px solid var(--border)',
        padding: '40px clamp(16px, 4vw, 48px)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 20,
        maxWidth: '76rem',
        margin: '0 auto',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <img src="/logo_outpost.svg" alt="Outpost logo" width={18} height={18} />
        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 500, fontSize: 14 }}>
          Outpost
        </span>
        <span
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            color: 'var(--text-faint)',
            marginLeft: 16,
          }}
        >
          by{' '}
          <a
            href={GITHUB_AUTHOR_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:underline font-semibold"
          >
            {GITHUB_AUTHOR_HANDLE}
          </a>
        </span>
      </div>
      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
        {[
          { label: 'GitHub', href: GITHUB_REPO_URL },
          { label: 'Docs', href: GITHUB_DOCS_URL },
          { label: 'Architecture', href: '/#architecture' },
          { label: 'Contact', href: GITHUB_AUTHOR_URL },
        ].map((item) => {
          const linkStyle: React.CSSProperties = {
            fontSize: 12,
            fontFamily: 'var(--font-mono)',
            color: 'var(--text-muted)',
            cursor: 'pointer',
            transition: 'color 0.2s',
            textDecoration: 'none',
          };
          const onEnter = (e: React.MouseEvent<HTMLAnchorElement>) => {
            e.currentTarget.style.color = 'var(--text-primary)';
          };
          const onLeave = (e: React.MouseEvent<HTMLAnchorElement>) => {
            e.currentTarget.style.color = 'var(--text-muted)';
          };

          if (item.href.startsWith('http')) {
            return (
              <a
                key={item.label}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                style={linkStyle}
                onMouseEnter={onEnter}
                onMouseLeave={onLeave}
              >
                {item.label}
              </a>
            );
          }

          return (
            <Link
              key={item.label}
              to={item.href}
              style={linkStyle}
              onMouseEnter={onEnter}
              onMouseLeave={onLeave}
            >
              {item.label}
            </Link>
          );
        })}
      </div>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--text-faint)' }}>
        {new Date().getFullYear()} © All rights reserved.
      </span>
    </footer>
  );
}
