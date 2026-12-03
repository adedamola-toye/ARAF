"use client";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";

/**
 * Doherty threshold: every in-app link answers within one frame. A thin bar appears at the top the moment a
 * link is clicked and the link itself pulses to confirm the choice; the bar finishes when the new page arrives.
 */
function Feedback() {
  const pathname = usePathname();
  const search = useSearchParams();
  const [busy, setBusy] = useState(false);
  const last = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setBusy(false);
    last.current?.removeAttribute("data-pressed");
    last.current = null;
  }, [pathname, search]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
      if (url.pathname === location.pathname && url.search === location.search) return;
      last.current?.removeAttribute("data-pressed");
      a.setAttribute("data-pressed", "");
      last.current = a;
      setBusy(true);
    };
    // Capture phase: Next.js links cancel the click (client navigation) before it would bubble to the document.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  return <div className="nav-progress" data-busy={busy ? "" : undefined} aria-hidden="true" />;
}

export function NavFeedback() {
  return (
    <Suspense fallback={null}>
      <Feedback />
    </Suspense>
  );
}
