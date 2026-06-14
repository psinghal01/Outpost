import { useRef } from 'react';
import { useInView } from 'motion/react';

export function useReveal(threshold = 0.15) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: '-40px', amount: threshold });
  return [ref, inView] as const;
}
