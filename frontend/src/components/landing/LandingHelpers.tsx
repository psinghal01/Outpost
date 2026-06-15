import React, { Component } from 'react';
import { motion } from 'motion/react';
import { Link } from 'react-router-dom';
import { useReveal } from './useReveal';

export class CanvasErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

export const FadeUp = ({
  children,
  delay = 0,
  className = '',
  style = {},
}: {
  children: React.ReactNode;
  delay?: number;
  className?: string;
  style?: React.CSSProperties;
}) => {
  const [ref, inView] = useReveal();
  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0, y: 18 }}
      animate={inView ? { opacity: 1, y: 0 } : {}}
      transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1], delay }}
      className={className}
      style={style}
    >
      {children}
    </motion.div>
  );
};

// ─── Rail Line (dashed horizontal separator) ─────────────────────────────────
export const RailLine = () => (
  <div
    aria-hidden="true"
    style={{
      position: 'relative',
      height: 1,
      width: '100%',
      maxWidth: '100vw',
      marginLeft: 'calc(50% - 50vw)',
      marginRight: 'calc(50% - 50vw)',
      backgroundImage:
        'repeating-linear-gradient(to right, var(--rail) 0px, var(--rail) 6px, transparent 6px, transparent 14px)',
      backgroundSize: '100% 1px',
      backgroundRepeat: 'no-repeat',
      overflow: 'hidden',
    }}
  />
);

// ─── Rail Container (vertical dashed borders on left/right) ──────────────────
export const RailContainer = ({
  children,
  style = {},
}: {
  children: React.ReactNode;
  style?: React.CSSProperties;
}) => (
  <div
    className="landingmain-container"
    style={{
      position: 'relative',
      maxWidth: '76rem',
      margin: '0 auto',
      width: 'calc(100% - clamp(1rem, 2vw, 2rem))',
      backgroundImage:
        'repeating-linear-gradient(to bottom, var(--rail) 0px, var(--rail) 6px, transparent 6px, transparent 14px), repeating-linear-gradient(to bottom, var(--rail) 0px, var(--rail) 6px, transparent 6px, transparent 14px)',
      backgroundSize: '1px 100%, 1px 100%',
      backgroundPosition: 'left top, right top',
      backgroundRepeat: 'no-repeat, no-repeat',
      ...style,
    }}
  >
    {children}
  </div>
);

// ─── Corner Bracket SVG ──────────────────────────────────────────────────────
export const CornerBracket = ({
  style,
  rotate = 0,
}: {
  style: React.CSSProperties;
  rotate?: number;
}) => (
  <svg
    viewBox="0 0 16 16"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    style={{
      position: 'absolute',
      width: 12,
      height: 12,
      color: 'var(--primary-dim)',
      transform: `rotate(${rotate}deg)`,
      ...style,
    }}
  >
    <path d="M1 1h6M1 1v6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="square" />
  </svg>
);

// ─── Section Label ───────────────────────────────────────────────────────────
export const SectionLabel = ({ text }: { text: string }) => (
  <span
    style={{
      fontFamily: 'var(--font-mono)',
      fontSize: 10,
      letterSpacing: '0.2em',
      color: 'rgba(192,132,252,0.7)',
      textTransform: 'uppercase',
      display: 'block',
      marginBottom: 12,
    }}
  >
    {text}
  </span>
);

export const CTA_SHADOW =
  '0 32px 64px -16px #0006, 0 16px 32px -8px #0006, 0 8px 16px -4px #0004, 0 4px 8px -2px #0004, 0 -8px 16px -1px #0003, 0 2px 4px -1px #0004, 0 0 0 1px #000, inset 0 0 0 1px #e58efa14, inset 0 1px rgba(200, 153, 248, 0.94)';

export function ArrowRightIcon({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" style={{ width: size, height: size }}>
      <path
        d="M3 8h10m0 0L9 4m4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PrimaryCtaLink({
  label = 'Start deploying',
  size = 'sm',
  fullWidth = false,
  className,
  onClick,
}: {
  label?: string;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  className?: string;
  onClick?: () => void;
}) {
  const isMd = size === 'md';
  return (
    <Link
      to="/deploy"
      {...(className ? { className } : {})}
      {...(onClick ? { onClick } : {})}
      style={{
        display: fullWidth ? 'flex' : 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: isMd || fullWidth ? 8 : 6,
        border: 'none',
        borderRadius: 6,
        boxShadow: CTA_SHADOW,
        background: 'var(--primary)',
        padding: fullWidth ? '12px' : isMd ? '12px 24px' : '7px 14px',
        fontSize: fullWidth ? 13 : isMd ? 14 : 12,
        fontWeight: fullWidth ? 600 : 500,
        color: '#000',
        textDecoration: 'none',
        transition: 'all 0.2s ease',
        fontFamily: 'var(--font-body)',
      }}
      onMouseEnter={
        fullWidth
          ? undefined
          : (e) => {
              e.currentTarget.style.background = isMd ? 'var(--primary-dim)' : '#ac6ef4';
              e.currentTarget.style.transform = 'translateY(-2px)';
            }
      }
      onMouseLeave={
        fullWidth
          ? undefined
          : (e) => {
              e.currentTarget.style.background = 'var(--primary)';
              e.currentTarget.style.transform = 'none';
            }
      }
    >
      {label}
      <ArrowRightIcon size={isMd ? 16 : 14} />
    </Link>
  );
}

export function BracketCard({
  children,
  borderColor = 'var(--border)',
  background = 'var(--bg-card)',
  innerBorderColor = 'var(--border-card)',
  innerPadding = 'clamp(16px, 4vw, 28px) clamp(14px, 3vw, 24px)',
  outerStyle,
  innerStyle,
}: {
  children: React.ReactNode;
  borderColor?: string;
  background?: string;
  innerBorderColor?: string;
  innerPadding?: string;
  outerStyle?: React.CSSProperties;
  innerStyle?: React.CSSProperties;
}) {
  return (
    <div
      style={{
        position: 'relative',
        borderRadius: 20,
        border: `1px solid ${borderColor}`,
        background,
        padding: 8,
        backdropFilter: 'blur(12px)',
        ...outerStyle,
      }}
    >
      <CornerBracket style={{ top: -6, left: -6 }} rotate={0} />
      <CornerBracket style={{ top: -6, right: -6 }} rotate={90} />
      <CornerBracket style={{ bottom: -6, left: -6 }} rotate={-90} />
      <CornerBracket style={{ bottom: -6, right: -6 }} rotate={180} />

      <div
        style={{
          borderRadius: 14,
          border: `1px solid ${innerBorderColor}`,
          background: 'var(--bg-card-inner)',
          padding: innerPadding,
          ...innerStyle,
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function DoubleBorderCard({
  children,
  outerStyle,
  innerStyle,
  onMouseEnter,
  onMouseLeave,
}: {
  children: React.ReactNode;
  outerStyle?: React.CSSProperties;
  innerStyle?: React.CSSProperties;
  onMouseEnter?: React.MouseEventHandler<HTMLDivElement>;
  onMouseLeave?: React.MouseEventHandler<HTMLDivElement>;
}) {
  return (
    <div
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{
        borderRadius: 14,
        border: '1px solid var(--border-card)',
        background: 'var(--bg-card)',
        padding: 6,
        ...outerStyle,
      }}
    >
      <div
        style={{
          borderRadius: 8,
          border: '1px solid var(--border-card)',
          background: 'var(--bg-card-inner)',
          ...innerStyle,
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function TerminalHeader({
  title,
  rightText,
  dotSize = 10,
}: {
  title: string;
  rightText?: string;
  dotSize?: number;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderBottom: '1px solid rgba(255,255,255,0.05)',
        background: 'rgba(255,255,255,0.015)',
        padding: '10px 14px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span
          style={{
            width: dotSize,
            height: dotSize,
            borderRadius: '50%',
            background: 'var(--primary-dim)',
          }}
        />
        <span
          style={{
            width: dotSize,
            height: dotSize,
            borderRadius: '50%',
            background: 'var(--text-faint)',
          }}
        />
        <span
          style={{
            width: dotSize,
            height: dotSize,
            borderRadius: '50%',
            background: 'rgba(255,255,255,0.08)',
          }}
        />
      </div>
      <span
        style={{
          fontFamily: 'var(--font-mono)',
          fontSize: rightText ? 10 : 9,
          letterSpacing: '0.15em',
          color: 'var(--text-faint)',
          textTransform: 'uppercase',
        }}
      >
        {title}
      </span>
      {rightText ? (
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: 'var(--text-faint)' }}>
          {rightText}
        </span>
      ) : null}
    </div>
  );
}
