"use client";

import { useEffect, useState } from "react";
import { shopperCopy } from "@/lib/shopper-copy";
import type { Locale } from "@/lib/i18n";

type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed" }>;
};

/**
 * The install affordance for the PWA (plan §5.4).
 *
 * The browser only fires `beforeinstallprompt` when the app really is
 * installable (manifest, icons, a service worker, a secure origin), so this
 * button appears exactly when installing is possible — and not at all on iOS
 * Safari, which has its own Share → Add to Home Screen path. Hydration-safe:
 * nothing is rendered on the server; the prompt is captured after mount.
 */
export default function InstallApp({ locale }: { locale: Locale }) {
  const t = shopperCopy(locale);
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallPrompt);
    };
    const onInstalled = () => setPrompt(null);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (!prompt) return null;

  return (
    <button
      type="button"
      aria-label={t.installAppAria}
      onClick={() => {
        const event = prompt;
        setPrompt(null);
        void event.prompt();
      }}
      className="sc-footer-lang"
    >
      <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M12 4v10M8 10.5 12 14l4-3.5M5 19h14" />
      </svg>
      {t.installApp}
    </button>
  );
}
