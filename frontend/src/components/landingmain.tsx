import { lazy, Suspense } from 'react';
import './landing/landingmain.css';
import LandingNav from './landing/LandingNav';
import LandingHero from './landing/LandingHero';
import LandingFeatures from './landing/LandingFeatures';
import LandingComparison from './landing/LandingComparison';
import LandingHowItWorks from './landing/LandingHowItWorks';
import LandingTechStack, { Ticker } from './landing/LandingTechStack';
import LandingFAQ from './landing/LandingFAQ';
import LandingFooter from './landing/LandingFooter';
import {
  CanvasErrorBoundary,
  RailLine,
  RailContainer,
  FadeUp,
  SectionLabel,
  PrimaryCtaLink,
} from './landing/LandingHelpers';
import { useLandingBodyClass } from './landing/useReveal';

const ColorBends = lazy(() => import('./ColorBends'));
const DotField = lazy(() => import('./DotField'));

export default function OutpostLanding() {
  useLandingBodyClass(true);

  return (
    <div
      className="landingmain-container "
      style={{
        minHeight: '100vh',
        background: 'var(--bg)',
        color: 'var(--text-primary)',
        position: 'relative',
      }}
    >
      <div style={{ position: 'relative', zIndex: 1 }}>
        <LandingNav />

        {/* ═══ HERO Section with scoped ColorBends Background ═══ */}

        <div
          style={{
            position: 'relative',
            marginTop: '-64px', // Pull up behind the sticky navbar
            overflow: 'hidden',
          }}
        >
          {/* Background layer scoped strictly to the Hero section */}
          <div style={{ position: 'absolute', inset: 0, zIndex: 0, pointerEvents: 'none' }}>
            <CanvasErrorBoundary>
              <Suspense fallback={null}>
                <ColorBends
                  colors={['#A855F7', '#8a5cff']}
                  rotation={90}
                  speed={0.2}
                  scale={1}
                  frequency={1}
                  warpStrength={1}
                  mouseInfluence={1}
                  noise={0.15}
                  parallax={0.5}
                  iterations={1}
                  intensity={1}
                  bandWidth={6}
                  transparent
                  autoRotate={0}
                />
                <DotField
                  dotRadius={1.5}
                  dotSpacing={14}
                  bulgeStrength={67}
                  glowRadius={160}
                  sparkle={false}
                  waveAmplitude={0}
                  cursorRadius={500}
                  cursorForce={0.1}
                  bulgeOnly
                  gradientFrom="#A855F7"
                  gradientTo="#B497CF"
                  glowColor="#120F17"
                />
              </Suspense>
            </CanvasErrorBoundary>
          </div>

          {/* Hero Content Container */}
          <div
            style={{
              position: 'relative',
              zIndex: 1,
              maxWidth: '76rem',
              margin: '0 auto',
              width: 'calc(100% - clamp(1rem, 2vw, 2rem))',
              paddingTop: '64px', // Offset the negative margin-top
            }}
          >
            <LandingHero />
          </div>
        </div>

        {/* ═══ Rail + Ticker ═══ */}
        <RailContainer>
          <Ticker />
        </RailContainer>

        {/* ═══ FEATURES ═══ */}
        <RailLine />
        <RailContainer>
          <LandingFeatures />
        </RailContainer>

        {/* ═══ COMPARISON ═══ */}
        <RailLine />
        <RailContainer>
          <LandingComparison />
        </RailContainer>

        {/* ═══ HOW IT WORKS ═══ */}
        <RailLine />
        <RailContainer>
          <LandingHowItWorks />
        </RailContainer>

        {/* ═══ TECH STACK ═══ */}
        <RailLine />
        <RailContainer>
          <LandingTechStack />
        </RailContainer>

        {/* ═══ FAQ ═══ */}
        <RailLine />
        <RailContainer>
          <LandingFAQ />
        </RailContainer>

        {/* ═══ FINAL CTA ═══ */}
        <RailLine />
        <RailContainer>
          <section
            style={{
              position: 'relative',
              padding: 'clamp(80px, 12vw, 140px) clamp(20px, 4vw, 48px)',
              textAlign: 'center',
              overflow: 'hidden',
            }}
          >
            {/* Radial glow */}
            <div
              style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                width: 500,
                height: 500,
                pointerEvents: 'none',
                background: 'radial-gradient(circle, var(--primary-glow) 0%, transparent 65%)',
              }}
            />
            <FadeUp>
              <SectionLabel text="// Get started" />
              <h2
                style={{
                  fontFamily: 'var(--font-body)',
                  fontSize: 'clamp(40px, 8vw, 72px)',
                  fontWeight: 500,
                  letterSpacing: '-0.03em',
                  lineHeight: 1.06,
                  marginBottom: 20,
                }}
              >
                Deploy your next
                <br />
                <span
                  style={{
                    color: 'var(--primary)',
                    fontFamily: 'var(--font-body)',
                    fontWeight: 400,
                    fontSize: '0.95em',
                  }}
                >
                  Frontend App.
                </span>
              </h2>
              <p
                style={{
                  fontSize: 15,
                  color: 'var(--text-muted)',
                  maxWidth: 420,
                  margin: '0 auto 48px',
                  lineHeight: 1.7,
                }}
              >
                Join students, indie hackers, and startup builders who ship faster with Outpost.
              </p>
              <PrimaryCtaLink size="md" />
            </FadeUp>
          </section>
        </RailContainer>

        {/* ═══ FOOTER ═══ */}
        <RailLine />
        <LandingFooter />
      </div>
    </div>
  );
}
