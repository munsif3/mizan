const RETRY_MS = 30_000;

/**
 * App Check adds reCAPTCHA's script once and waits for it with no way to try
 * again, and Firestore waits for App Check. Opened without internet, Mizan would
 * therefore never connect, even long after the connection is back.
 */
export function keepLoadingSecurityScript(): void {
  const script = document.querySelector<HTMLScriptElement>('script[src*="/recaptcha/enterprise.js"]');
  script?.addEventListener("error", () => {
    const again = () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", again);
      const next = document.createElement("script");
      next.src = script.src;
      next.onload = script.onload;
      script.replaceWith(next);
      keepLoadingSecurityScript();
    };
    const timer = window.setTimeout(again, RETRY_MS);
    window.addEventListener("online", again);
  }, { once: true });
}
