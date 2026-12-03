import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

/**
 * Mobile pieces for the new screens (features.ui.pant: gestures). Plan name "pant"; built natively because pant
 * (a 2022 Vant port) needs SCSS and isn't maintained. Every gesture also has a button, so nothing needs a swipe.
 */

const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A panel that slides up from the bottom. Close: the ✕, tapping outside, Escape, or dragging it down (gestures on). */
export function Sheet({ title, onClose, children, gestures = true }: { title: string; onClose: () => void; children: ComponentChildren; gestures?: boolean }) {
  const [dy, setDy] = useState(0);
  const start = useRef<number | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", k);
    panel.current?.focus();
    return () => removeEventListener("keydown", k);
  }, []);
  const down = (e: PointerEvent) => gestures && (start.current = e.clientY);
  const move = (e: PointerEvent) => start.current !== null && setDy(Math.max(0, e.clientY - start.current));
  const up = () => {
    if (start.current === null) return;
    start.current = null;
    if (dy > 90) onClose();
    else setDy(0);
  };
  return (
    <div class="sheet-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={panel} style={dy ? { transform: `translateY(${dy}px)`, transition: "none" } : undefined}>
        <div class="sheet-head" onPointerDown={down as any} onPointerMove={move as any} onPointerUp={up} onPointerCancel={up}>
          {gestures ? <span class="sheet-grip" aria-hidden="true" /> : null}
          <strong>{title}</strong>
          <button class="icon-btn" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div class="sheet-body">{children}</div>
      </div>
    </div>
  );
}

/** A row you can swipe right (left action) or left (right action). With gestures off it's a plain row. */
export function SwipeRow({ children, onRight, onLeft, rightLabel, leftLabel, enabled }: { children: ComponentChildren; onRight?: () => void; onLeft?: () => void; rightLabel: string; leftLabel: string; enabled: boolean }) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number; w: number; locked?: "x" | "y" } | null>(null);
  // The latest distance, read on release: the rendered dx can lag a frame behind on a busy phone.
  const last = useRef(0);
  if (!enabled) return <div class="swipe-row">{children}</div>;
  const down = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest("button, input, textarea, select, a")) return;
    start.current = { x: e.clientX, y: e.clientY, w: (e.currentTarget as HTMLElement).offsetWidth };
    last.current = 0;
  };
  const move = (e: PointerEvent) => {
    const s = start.current;
    if (!s) return;
    const x = e.clientX - s.x;
    const y = e.clientY - s.y;
    if (!s.locked && Math.abs(x) + Math.abs(y) > 10) s.locked = Math.abs(x) > Math.abs(y) ? "x" : "y";
    if (s.locked === "x") setDx((last.current = Math.max(onLeft ? -s.w : 0, Math.min(onRight ? s.w : 0, x))));
  };
  const up = () => {
    const s = start.current;
    start.current = null;
    if (!s) return;
    const d = last.current;
    last.current = 0;
    const done = Math.abs(d) > s.w * 0.35;
    if (done && d > 0) onRight?.();
    if (done && d < 0) onLeft?.();
    setDx(0);
  };
  return (
    <div class="swipe-row" data-swiping={dx ? (dx > 0 ? "right" : "left") : undefined}>
      <div class="swipe-under" aria-hidden="true">
        <span class="swipe-ok">✓ {rightLabel}</span>
        <span class="swipe-no">{leftLabel} ✕</span>
      </div>
      <div class="swipe-top" style={dx ? { transform: `translateX(${dx}px)`, transition: "none" } : undefined} onPointerDown={down as any} onPointerMove={move as any} onPointerUp={up} onPointerCancel={up}>
        {children}
      </div>
    </div>
  );
}

/** Pull down at the top of the screen to refresh (gestures on). A Refresh button is always there too. */
export function PullToRefresh({ onRefresh, enabled, children }: { onRefresh: () => Promise<unknown> | void; enabled: boolean; children: ComponentChildren }) {
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const start = useRef<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  if (!enabled) return <>{children}</>;
  const atTop = () => {
    let el: HTMLElement | null = box.current;
    while (el) {
      if (el.scrollTop > 0) return false;
      el = el.parentElement;
    }
    return (document.scrollingElement?.scrollTop ?? 0) <= 0;
  };
  return (
    <div
      ref={box}
      onTouchStart={(e) => (start.current = atTop() ? e.touches[0].clientY : null)}
      onTouchMove={(e) => start.current !== null && setPull(Math.max(0, Math.min(110, (e.touches[0].clientY - start.current) * 0.5)))}
      onTouchEnd={async () => {
        start.current = null;
        if (pull > 60 && !busy) {
          setBusy(true);
          try {
            await onRefresh();
          } finally {
            setBusy(false);
          }
        }
        setPull(0);
      }}
    >
      <div class="pull-hint" style={{ height: busy ? "2.2rem" : `${pull}px`, transition: pull && !reduced() ? "none" : undefined }} aria-hidden={!busy}>
        {busy ? "Refreshing…" : pull > 60 ? "Release to refresh" : pull ? "Pull to refresh" : ""}
      </div>
      {children}
    </div>
  );
}

/** The bar along the bottom of the home screen. */
export function TabBar({ items }: { items: { key: string; label: string; icon: ComponentChildren; badge?: number; onClick: () => void }[] }) {
  return (
    <nav class="tabbar" aria-label="Screens">
      {items.map((t) => (
        <button key={t.key} onClick={t.onClick} aria-label={t.badge ? `${t.label}, ${t.badge} waiting` : t.label}>
          <span class="tabbar-icon">
            {t.icon}
            {t.badge ? <span class="badge">{t.badge > 99 ? "99+" : t.badge}</span> : null}
          </span>
          <span>{t.label}</span>
        </button>
      ))}
    </nav>
  );
}
