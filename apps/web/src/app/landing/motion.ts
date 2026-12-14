import gsap from "gsap";
import { CustomEase } from "gsap/CustomEase";

// Landing motion tokens. Presets animate only opacity and transform and end
// with clearProps, so every element finishes on `transform: none`.
export const motion = {
  duration: 0.65,
  delay: 0,
  stagger: 0.1,
  slideDistance: 24,
  scaleFrom: 0.96,
  // Viewport amount "some", margin 0: start as soon as any part is visible.
  start: "top bottom",
  reduce: "(prefers-reduced-motion: reduce)",
  motionOk: "(prefers-reduced-motion: no-preference)",
} as const;

export type Preset = "slide-up" | "scale" | "mask";

let ease: string | undefined;
// cubic-bezier(0.25, 0.1, 0.25, 1), registered once on the client.
export function motionEase() {
  if (!ease) {
    gsap.registerPlugin(CustomEase);
    CustomEase.create("landing", "0.25,0.1,0.25,1");
    ease = "landing";
  }
  return ease;
}

const from: Record<Preset, gsap.TweenVars> = {
  "slide-up": { opacity: 0, y: motion.slideDistance },
  scale: { opacity: 0, scale: motion.scaleFrom },
  // Words rise from below their own line; the wrapper clips them.
  mask: { yPercent: 110 },
};
const to: Record<Preset, gsap.TweenVars> = {
  "slide-up": { opacity: 1, y: 0 },
  scale: { opacity: 1, scale: 1 },
  mask: { yPercent: 0 },
};

// Explicit from/to, so the start state never depends on computed styles.
export function preset(
  kind: Preset,
  vars: gsap.TweenVars = {},
): [gsap.TweenVars, gsap.TweenVars] {
  return [
    { ...from[kind] },
    {
      ...to[kind],
      duration: motion.duration,
      delay: motion.delay,
      ease: motionEase(),
      clearProps: "opacity,transform",
      ...vars,
    },
  ];
}
