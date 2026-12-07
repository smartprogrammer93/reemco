"use client";

import { useEffect } from "react";

/**
 * Registers the PWA service worker (`public/sw.js`) after the page has loaded,
 * so registration never competes with the first paint or the LCP image.
 *
 * Production only: in development the worker's cached HTML would hide the
 * changes being worked on. Registration failure is silent — the site works
 * exactly as before, it just cannot be opened offline.
 */
export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const register = () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
    };
    if (document.readyState === "complete") {
      register();
      return;
    }
    window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, []);

  return null;
}
