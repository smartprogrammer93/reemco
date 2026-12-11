"use client";

import { useEffect } from "react";

/**
 * Registers the PWA service worker (`public/sw.js`) after the page has loaded,
 * so registration never competes with the first paint or the LCP image.
 *
 * It then primes the worker with the document it is on: the first navigation of
 * a visit happens before the worker controls the page, so without this the very
 * first results page a shopper opens would not be the one kept for offline.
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
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .then(() => navigator.serviceWorker.ready)
        .then((registration) => {
          // The worker never calls clients.claim(), so a first install does not
          // fire controllerchange during this page's lifetime. Message the
          // active worker directly instead: a page does not have to be
          // controlled to message it, and without this the first results page
          // of a visit would never be kept for offline.
          const worker = navigator.serviceWorker.controller ?? registration.active;
          worker?.postMessage({ type: "prime", url: window.location.href });
        })
        .catch(() => undefined);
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
