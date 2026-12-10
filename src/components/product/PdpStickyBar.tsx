"use client";

import { useEffect, useState } from "react";

/**
 * The phone "Go to store" bar (plan D3.3 item 2 / REEA-1917 item 2).
 *
 * It stays out of the first screen — the buybox already owns it — and appears
 * only after the shopper scrolls the buybox away, so the best total and its
 * store CTA are always one tap away. The price arrives pre-formatted from the
 * server: no clock and no locale formatter runs during render.
 */
export function PdpStickyBar({
  targetId,
  price,
  href,
  label,
}: {
  /** The buybox element id; the bar shows when it leaves the viewport. */
  targetId: string;
  /** "KD 419.900" / "419.900 د.ك", formatted on the server. */
  price: string;
  href: string;
  label: string;
}) {
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const target = document.getElementById(targetId);
    if (!target) return;
    const observer = new IntersectionObserver(
      ([entry]) => setShow(!entry.isIntersecting),
      { rootMargin: "-70px 0px 0px 0px", threshold: 0 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [targetId]);

  if (!show) return null;

  return (
    <div className="fixed inset-x-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-40 border-t border-line bg-surface px-4 py-2 shadow-e2 md:hidden">
      <div className="flex items-center gap-3">
        <bdi dir="ltr" className="numeric shrink-0 text-[20px] font-bold leading-tight text-ink">
          {price}
        </bdi>
        <a
          href={href}
          target="_blank"
          rel="sponsored noopener"
          className="flex h-11 min-w-0 flex-1 items-center justify-center rounded-md bg-primary px-4 text-[14px] font-semibold text-on-primary hover:bg-primary-hover"
        >
          {label}
        </a>
      </div>
    </div>
  );
}
