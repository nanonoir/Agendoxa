"use client";

import { useEffect, useRef } from "react";
import { fetchCurrentSession } from "@/lib/api/session-client";

const MIN_INTERVAL_MS = 2_000;

/**
 * Rechecks `GET /api/v1/session` when the tab regains focus or visibility, so
 * a sign-in/sign-out made in another tab is noticed. `unavailable` never
 * counts as a change (no false logout). Calls `onChange` with the observed
 * state only when it differs from `expected`.
 */
export function useSessionRecheckOnFocus(
  expected: "authenticated" | "unauthenticated",
  onChange: (observed: "authenticated" | "unauthenticated") => void,
  enabled = true,
) {
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });

  useEffect(() => {
    if (!enabled) return;
    let inFlight = false;
    let lastRun = 0;
    let disposed = false;

    async function recheck() {
      if (inFlight || document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastRun < MIN_INTERVAL_MS) return;
      inFlight = true;
      lastRun = now;
      const current = await fetchCurrentSession();
      inFlight = false;
      if (disposed || current.kind === "unavailable") return;
      if (current.kind !== expected) onChangeRef.current(current.kind);
    }

    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      disposed = true;
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [expected, enabled]);
}
