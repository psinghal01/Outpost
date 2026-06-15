import { useEffect, useRef } from 'react';
import { useInView } from 'motion/react';

export function useReveal(threshold = 0.15) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: '-40px', amount: threshold });
  return [ref, inView] as const;
}

export function useLandingBodyClass(withScrollVisibility = false) {
  useEffect(() => {
    document.body.classList.add('landing-main-active');
    if (!withScrollVisibility) {
      return () => {
        document.body.classList.remove('landing-main-active');
      };
    }

    document.documentElement.classList.add('landing-main-active');
    let scrollTimeout: ReturnType<typeof setTimeout>;
    const handleScroll = () => {
      document.body.classList.add('is-scrolling');
      document.documentElement.classList.add('is-scrolling');
      clearTimeout(scrollTimeout);
      scrollTimeout = setTimeout(() => {
        document.body.classList.remove('is-scrolling');
        document.documentElement.classList.remove('is-scrolling');
      }, 1000);
    };

    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    return () => {
      document.body.classList.remove('landing-main-active');
      document.documentElement.classList.remove('landing-main-active');
      document.body.classList.remove('is-scrolling');
      document.documentElement.classList.remove('is-scrolling');
      window.removeEventListener('scroll', handleScroll, { capture: true });
      clearTimeout(scrollTimeout);
    };
  }, [withScrollVisibility]);
}
