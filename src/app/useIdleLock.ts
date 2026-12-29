import { useEffect } from "react";

/** How long Mizan stays open with nobody using it, on a device that keeps a copy. */
const IDLE_MS = 10 * 60_000;
const CHECK_MS = 15_000;
const SIGNS_OF_LIFE = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

/** Lock after ten minutes without a touch or a key, whether Mizan is in view or not. */
export function useIdleLock(active: boolean, lock: () => Promise<void>): void {
  useEffect(() => {
    if (!active) return undefined;
    let last = Date.now();
    const alive = () => { last = Date.now(); };
    const check = () => {
      if (Date.now() - last >= IDLE_MS) void lock();
    };
    // A sleeping phone or laptop stops the timer, so coming back into view is checked before anything else.
    const look = () => { if (document.visibilityState === "visible") check(); };
    const timer = window.setInterval(check, CHECK_MS);
    SIGNS_OF_LIFE.forEach((type) => window.addEventListener(type, alive, { capture: true, passive: true }));
    document.addEventListener("visibilitychange", look);
    return () => {
      window.clearInterval(timer);
      SIGNS_OF_LIFE.forEach((type) => window.removeEventListener(type, alive, { capture: true }));
      document.removeEventListener("visibilitychange", look);
    };
  }, [active, lock]);
}
