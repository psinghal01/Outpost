import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Link, useLocation } from 'react-router-dom';
import { PrimaryCtaLink } from './LandingHelpers';

const NAV_ITEMS = [
  { label: 'Features', href: '/#features' },
  { label: 'Architecture', href: '/#architecture' },
  { label: 'Comparison', href: '/#comparison' },
  { label: 'FAQ', href: '/#faq' },
];

function NavLinkItem({
  item,
  style,
  onClick,
  onMouseEnter,
  onMouseLeave,
}: {
  item: (typeof NAV_ITEMS)[number];
  style: React.CSSProperties;
  onClick?: () => void;
  onMouseEnter?: React.MouseEventHandler<HTMLAnchorElement>;
  onMouseLeave?: React.MouseEventHandler<HTMLAnchorElement>;
}) {
  return (
    <Link
      to={item.href}
      style={style}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {item.label}
    </Link>
  );
}

function DashboardLink({
  isDashboard,
  mobile = false,
  onClick,
}: {
  isDashboard: boolean;
  mobile?: boolean;
  onClick?: () => void;
}) {
  return (
    <Link
      to="/dashboard"
      {...(onClick ? { onClick } : {})}
      style={{
        display: mobile ? 'flex' : 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 6,
        border: isDashboard ? '1px solid var(--primary-dim)' : '1px solid var(--border)',
        background: isDashboard ? 'var(--primary-subtle)' : 'rgba(255,255,255,0.03)',
        padding: mobile ? '12px' : '7px 14px',
        fontSize: mobile ? 13 : 12,
        fontWeight: 500,
        fontFamily: 'var(--font-mono)',
        color: isDashboard ? 'var(--primary)' : 'var(--text-secondary)',
        textDecoration: 'none',
        transition: mobile ? undefined : 'all 0.2s ease',
      }}
    >
      Dashboard
    </Link>
  );
}

export default function LandingNav() {
  const { pathname } = useLocation();
  const isDashboard = pathname === '/dashboard';
  const [scrolled, setScrolled] = useState(false);
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 30);
    window.addEventListener('scroll', onScroll);
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div style={{ position: 'sticky', top: 0, zIndex: 50, width: '100%' }}>
      <motion.nav
        initial={{ opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, delay: 0.1 }}
        style={{
          position: 'relative',
          zIndex: 55,
          display: 'flex',
          height: 64,
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
          maxWidth: '100%',
          margin: '0 auto',
          borderRadius: 0,
          border: 'none',
          borderBottom:
            scrolled || isOpen ? '1px solid var(--border)' : '1px solid rgba(255,255,255,0.035)',
          background: scrolled || isOpen ? 'var(--nav-bg-scrolled)' : 'var(--nav-bg-idle)',
          backdropFilter: 'blur(20px)',
          WebkitBackdropFilter: 'blur(20px)',
          padding: '0 clamp(20px, 3vw, 48px)',
          transition: 'background 0.3s ease, border-color 0.3s ease',
        }}
      >
        {/* Logo */}
        <Link
          to="/"
          onClick={() => setIsOpen(false)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            textDecoration: 'none',
            color: 'inherit',
          }}
        >
          <motion.span
            initial={{ opacity: 0, scale: 0.6, rotate: -16 }}
            animate={{ opacity: 1, scale: 1, rotate: 0 }}
            transition={{ duration: 0.5, delay: 0.15, type: 'spring' }}
            style={{ display: 'inline-flex' }}
          >
            <img src="/logo_outpost.svg" alt="Outpost logo" width={32} height={32} />
          </motion.span>
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 18,
              fontWeight: 500,
              letterSpacing: '-0.02em',
              color: 'var(--text-primary)',
            }}
          >
            Outpost
          </span>
        </Link>

        {/* Nav Links (desktop) */}
        <div
          className="desktop-only"
          style={{
            position: 'absolute',
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            fontFamily: 'var(--font-mono)',
            fontSize: 12,
            color: 'var(--text-muted)',
          }}
        >
          {NAV_ITEMS.map((item) => {
            const linkStyle: React.CSSProperties = {
              padding: '6px 10px',
              borderRadius: 4,
              color: 'inherit',
              textDecoration: 'none',
              transition: 'all 0.2s',
              cursor: 'pointer',
            };
            const onEnter = (e: React.MouseEvent<HTMLAnchorElement>) => {
              e.currentTarget.style.background = 'var(--primary-subtle)';
              e.currentTarget.style.color = 'var(--primary)';
            };
            const onLeave = (e: React.MouseEvent<HTMLAnchorElement>) => {
              e.currentTarget.style.background = 'transparent';
              e.currentTarget.style.color = 'var(--text-muted)';
            };

            return (
              <NavLinkItem
                key={item.label}
                item={item}
                style={linkStyle}
                onMouseEnter={onEnter}
                onMouseLeave={onLeave}
              />
            );
          })}
        </div>

        {/* CTA Buttons (desktop) */}
        <div className="desktop-only" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <DashboardLink isDashboard={isDashboard} />
          <PrimaryCtaLink />
        </div>

        {/* Mobile menu toggle button */}
        <button
          onClick={() => setIsOpen(!isOpen)}
          className="mobile-only"
          aria-label={isOpen ? 'Close navigation menu' : 'Open navigation menu'}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--text-primary)',
            cursor: 'pointer',
            padding: 8,
            display: 'none',
            alignItems: 'center',
            justifyContent: 'center',
            outline: 'none',
          }}
        >
          {isOpen ? (
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          ) : (
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <line x1="4" y1="6" x2="20" y2="6" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="18" x2="20" y2="18" />
            </svg>
          )}
        </button>
      </motion.nav>

      {/* Mobile Drawer Overlay */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            style={{
              position: 'absolute',
              top: 64,
              left: 0,
              right: 0,
              background: 'var(--nav-bg-drawer)',
              backdropFilter: 'blur(20px)',
              WebkitBackdropFilter: 'blur(20px)',
              borderBottom: '1px solid var(--border)',
              padding: '24px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: 20,
              zIndex: 49,
              overflow: 'hidden',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {NAV_ITEMS.map((item) => {
                const mobileLinkStyle: React.CSSProperties = {
                  fontFamily: 'var(--font-mono)',
                  fontSize: 14,
                  color: 'var(--text-secondary)',
                  textDecoration: 'none',
                  padding: '8px 0',
                  borderBottom: '1px solid rgba(255,255,255,0.02)',
                };
                return (
                  <NavLinkItem
                    key={item.label}
                    item={item}
                    style={mobileLinkStyle}
                    onClick={() => setIsOpen(false)}
                  />
                );
              })}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
              <DashboardLink isDashboard={isDashboard} mobile onClick={() => setIsOpen(false)} />
              <PrimaryCtaLink fullWidth onClick={() => setIsOpen(false)} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
