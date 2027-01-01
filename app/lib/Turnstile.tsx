"use client";

import { useEffect, useRef } from "react";

// Cloudflare Turnstile (free CAPTCHA). The site key is public by design.
// When NEXT_PUBLIC_TURNSTILE_SITE_KEY is not set the widget renders nothing
// and onToken is never called, so sign-in works exactly as before. The
// matching secret key lives only in Supabase (Auth → Attack Protection).
export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
declare global {
  interface Window { turnstile?: TurnstileApi }
}

const SCRIPT_ID = "cf-turnstile-script";

export default function Turnstile({
  onToken,
  resetSignal,
}: {
  onToken: (token: string | null) => void;
  /** Change this number to get a fresh challenge (tokens are single-use). */
  resetSignal?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const idRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) return;
    function render() {
      if (!window.turnstile || !ref.current || idRef.current) return;
      idRef.current = window.turnstile.render(ref.current, {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (t: string) => onTokenRef.current(t),
        "expired-callback": () => onTokenRef.current(null),
        "error-callback": () => onTokenRef.current(null),
      });
    }
    let script = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
    if (window.turnstile) {
      render();
    } else {
      if (!script) {
        script = document.createElement("script");
        script.id = SCRIPT_ID;
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        document.head.appendChild(script);
      }
      script.addEventListener("load", render);
    }
    return () => {
      script?.removeEventListener("load", render);
      if (idRef.current && window.turnstile) {
        window.turnstile.remove(idRef.current);
        idRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (resetSignal === undefined || !idRef.current || !window.turnstile) return;
    window.turnstile.reset(idRef.current);
    onTokenRef.current(null);
  }, [resetSignal]);

  if (!TURNSTILE_SITE_KEY) return null;
  return <div ref={ref} style={{ marginBottom: "16px", minHeight: "65px" }} />;
}
