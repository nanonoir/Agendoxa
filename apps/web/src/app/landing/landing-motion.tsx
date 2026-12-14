"use client";

import { useLayoutEffect, useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { ScrollToPlugin } from "gsap/ScrollToPlugin";
import { motion, motionEase, preset, type Preset } from "./motion";

const precisePointer = "(hover: hover) and (pointer: fine)";
const focusable = "a[href], button, input, select, textarea, [tabindex]";

type Cleanup = () => void;
function on<K extends keyof HTMLElementEventMap>(
  target: HTMLElement | Window,
  type: K,
  listener: (event: HTMLElementEventMap[K]) => void,
  cleanups: Cleanup[],
) {
  target.addEventListener(type, listener as EventListener);
  cleanups.push(() =>
    target.removeEventListener(type, listener as EventListener),
  );
}

// A reveal step: one preset applied to one or more targets.
type Step = [Preset, Element[]];
// Headings run the word mask; every other child slides up, in DOM order.
function steps(container: Element): Step[] {
  return [...container.children].flatMap((child): Step[] => {
    if (child.matches("h2"))
      return [["mask", [...child.querySelectorAll("[data-word]")]]];
    if (child.querySelector("h2")) return steps(child);
    return [["slide-up", [child]]];
  });
}

export function LandingMotion() {
  const marker = useRef<HTMLSpanElement>(null);

  // Layout effect: start states are applied before the first client paint.
  useLayoutEffect(() => {
    const root = marker.current?.closest<HTMLElement>("[data-landing]");
    if (!root) return;
    gsap.registerPlugin(ScrollTrigger, ScrollToPlugin);
    const ease = motionEase();
    const header = root.querySelector<HTMLElement>("[data-header]");
    const media = gsap.matchMedia();
    const cleanups: Cleanup[] = [];

    const menu = root.querySelector<HTMLDialogElement>("#landing-menu");
    const opener = header?.querySelector<HTMLElement>("[data-menu-open]");
    if (menu && opener) {
      on(opener, "click", () => menu.showModal(), cleanups);
      on(
        menu,
        "click",
        (event) => {
          if (
            (event.target as Element).closest(
              "button:not([data-theme-toggle]), a",
            )
          )
            menu.close();
        },
        cleanups,
      );
      on(
        window,
        "resize",
        () => {
          if (menu.open && !opener.offsetWidth) menu.close();
        },
        cleanups,
      );
    }

    // In-page links scroll smoothly, keep the URL clean (no #) and move focus
    // to the destination. Without JS they still work as native anchors.
    on(
      root,
      "click",
      (event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        const link = (event.target as Element).closest<HTMLAnchorElement>(
          'a[href^="#"]',
        );
        if (!link || link.hasAttribute("data-native-anchor")) return;
        const target = document.getElementById(
          decodeURIComponent(link.hash.slice(1)),
        );
        if (!target) return;
        event.preventDefault();
        const reduce = window.matchMedia(motion.reduce).matches;
        const current = window.scrollY;
        const top =
          target.id === "contenido"
            ? 0
            : target.getBoundingClientRect().top + current;
        // Scrolling down hides the header (motion only), so it needs no room.
        // Keyboard focus in the header keeps it visible, so leave room then.
        const headerHides =
          !reduce &&
          top > current &&
          top > 200 &&
          !header?.querySelector(":focus-visible");
        const room =
          top === 0 ? 0 : (headerHides ? 0 : (header?.offsetHeight ?? 0)) + 16;
        const y = Math.max(0, top - room);
        const land = () => {
          if (!target.matches(focusable)) target.setAttribute("tabindex", "-1");
          target.focus({ preventScroll: true });
        };
        if (reduce) {
          window.scrollTo({ top: y, behavior: "instant" });
          land();
          return;
        }
        gsap.to(window, {
          scrollTo: { y, autoKill: true },
          duration: gsap.utils.clamp(
            motion.duration,
            1.2,
            motion.duration + Math.abs(y - current) / 4000,
          ),
          ease,
          overwrite: true,
          onComplete: land,
        });
      },
      cleanups,
    );

    media.add(motion.motionOk, () => {
      const local: Cleanup[] = [];
      // Animations still waiting for their trigger; focusing inside one
      // completes it at once (focusCapture).
      const pending: [Element, gsap.core.Animation][] = [];

      const reveal = (
        trigger: Element,
        list: Step[],
        stagger = motion.stagger,
      ) => {
        const timeline = gsap.timeline({
          scrollTrigger: { trigger, start: motion.start, once: true },
        });
        let at = 0;
        for (const [kind, targets] of list) {
          if (!targets.length) continue;
          const [from, to] = preset(kind, { stagger });
          timeline.fromTo(targets, from, to, at);
          at += stagger * (kind === "mask" ? targets.length : 1);
        }
        pending.push([trigger, timeline]);
      };
      for (const block of root.querySelectorAll("[data-reveal]"))
        reveal(block, steps(block));
      for (const block of root.querySelectorAll<HTMLElement>(
        "[data-reveal-self]",
      ))
        reveal(block, [[block.dataset.revealSelf as Preset, [block]]]);
      for (const group of root.querySelectorAll("[data-stagger]"))
        reveal(group, [["slide-up", [...group.children]]]);

      on(
        root,
        "focusin",
        (event) => {
          for (const [trigger, animation] of pending) {
            if (!trigger.contains(event.target as Node)) continue;
            animation.scrollTrigger?.kill();
            animation.progress(1);
          }
        },
        local,
      );

      // Header hides while scrolling down past 200px and returns on scroll up
      // or when it receives keyboard focus.
      if (header) {
        let hidden = false;
        const setHidden = (next: boolean) => {
          if (next === hidden) return;
          hidden = next;
          gsap.to(header, {
            yPercent: next ? -100 : 0,
            duration: 0.4,
            ease,
            overwrite: true,
          });
        };
        ScrollTrigger.create({
          start: 0,
          end: "max",
          onUpdate: (self) => {
            if (self.scroll() < 200 || self.direction < 0) setHidden(false);
            else if (!header.querySelector(":focus-visible")) setHidden(true);
          },
        });
        on(header, "focusin", () => setHidden(false), local);
      }

      // Idle float: Doxa bobs while its floor shadow shrinks and fades.
      const float = root.querySelector("[data-doxa-float]");
      const shadow = root.querySelector("[data-doxa-shadow]");
      if (float && shadow) {
        const idle = {
          duration: 3.2,
          repeat: -1,
          yoyo: true,
          ease: "sine.inOut",
        };
        gsap.fromTo(
          float,
          { y: 8, rotation: 1 },
          { y: -14, rotation: -1.5, ...idle },
        );
        gsap.fromTo(
          shadow,
          { scaleX: 1, opacity: 0.9 },
          { scaleX: 0.78, opacity: 0.5, ...idle },
        );
      }
      return () => local.forEach((cleanup) => cleanup());
    });

    // Pointer effects only on precise pointers; quickTo writes straight to the
    // DOM, so React never re-renders.
    media.add(`${motion.motionOk} and ${precisePointer}`, () => {
      const local: Cleanup[] = [];

      // Magnetic buttons follow the cursor a little.
      for (const element of root.querySelectorAll<HTMLElement>(
        "[data-magnet]",
      )) {
        const pull = { duration: 0.4, ease: "power3" };
        const toX = gsap.quickTo(element, "x", pull);
        const toY = gsap.quickTo(element, "y", pull);
        on(
          element,
          "pointermove",
          (event) => {
            const box = element.getBoundingClientRect();
            toX((event.clientX - box.left - box.width / 2) * 0.25);
            toY((event.clientY - box.top - box.height / 2) * 0.35);
          },
          local,
        );
        on(
          element,
          "pointerleave",
          () => {
            toX(0);
            toY(0);
          },
          local,
        );
      }

      // Doxa reacts only while the pointer is over its hover zone: it tilts
      // toward the cursor relative to its own center and the halo drifts the
      // other way. Outside the zone only the idle float runs.
      const hit = root.querySelector<HTMLElement>("[data-doxa-hit]");
      const tilt = root.querySelector<HTMLElement>("[data-doxa-tilt]");
      const halo = root.querySelector<HTMLElement>("[data-doxa-halo]");
      if (hit && tilt && halo) {
        gsap.set(tilt, { transformPerspective: 900 });
        const follow = { duration: 0.9, ease: "power3.out" };
        const rotateX = gsap.quickTo(tilt, "rotationX", follow);
        const rotateY = gsap.quickTo(tilt, "rotationY", follow);
        const moveX = gsap.quickTo(tilt, "x", follow);
        const moveY = gsap.quickTo(tilt, "y", follow);
        const haloX = gsap.quickTo(halo, "x", follow);
        const haloY = gsap.quickTo(halo, "y", follow);
        on(
          hit,
          "pointerenter",
          () =>
            gsap.to(tilt, {
              scale: 1.06,
              duration: 0.5,
              ease: "back.out(2.4)",
            }),
          local,
        );
        on(
          hit,
          "pointermove",
          (event) => {
            const box = hit.getBoundingClientRect();
            const nx = gsap.utils.clamp(
              -1,
              1,
              (event.clientX - (box.left + box.width / 2)) / (box.width / 2),
            );
            const ny = gsap.utils.clamp(
              -1,
              1,
              (event.clientY - (box.top + box.height / 2)) / (box.height / 2),
            );
            rotateY(nx * 14);
            rotateX(-ny * 10);
            moveX(nx * 12);
            moveY(ny * 8);
            haloX(-nx * 18);
            haloY(-ny * 12);
          },
          local,
        );
        on(
          hit,
          "pointerleave",
          () => {
            for (const to of [rotateX, rotateY, moveX, moveY, haloX, haloY])
              to(0);
            gsap.to(tilt, { scale: 1, duration: 0.6, ease: "power3.out" });
          },
          local,
        );
      }
      return () => local.forEach((cleanup) => cleanup());
    });

    return () => {
      media.revert();
      cleanups.forEach((cleanup) => cleanup());
    };
  }, []);

  return <span ref={marker} hidden />;
}
