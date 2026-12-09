/**
 * Keeps a chat scrolled to the newest thing (the reply, the live activity, the "working" dots) while the person is
 * reading at the bottom, and leaves them alone once they scroll up to read earlier messages.
 *
 * Why the old way failed: it scrolled only when the message count or the last message's text changed. The "working"
 * indicator (and the live activity) appears a moment after the person's own message, in a separate update, so it
 * landed below the visible area. The keyboard opening shrinks the list without changing any message, too.
 *
 * The fix is geometric, not timed: whenever the list's content or its visible height changes (ResizeObserver), and the
 * person was at the bottom, put them back at the bottom. "At the bottom" is measured from real scroll positions, so a
 * person who scrolls up stays where they are and gets a "Back to latest" button instead.
 */
import { useCallback, useEffect, useRef, useState } from "preact/hooks";

/** Within this many pixels of the end still counts as "at the bottom" (about one line at large text). */
export const NEAR_END = 48;

export const distanceFromEnd = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }) =>
  Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);

const reducedMotion = () => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return true;
  }
};

export function useFollow(resetKey: string) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Following the newest content. Starts true: opening a chat shows its latest messages.
  const following = useRef(true);
  const [away, setAway] = useState(false);

  const toEnd = useCallback((smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    following.current = true;
    setAway(false);
    if (smooth && !reducedMotion()) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    else el.scrollTop = el.scrollHeight;
  }, []);

  // A different chat starts at its latest message.
  useEffect(() => toEnd(), [resetKey, toEnd]);

  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner) return;
    let lastTop = el.scrollTop;
    const onScroll = () => {
      const near = distanceFromEnd(el) <= NEAR_END;
      // Moving up away from the end is the person reading back; reaching the end again resumes following.
      if (near) following.current = true;
      else if (el.scrollTop < lastTop) following.current = false;
      lastTop = el.scrollTop;
      setAway(!following.current);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    // New messages, streamed words, the activity stream growing and the keyboard opening all change one of these two.
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      if (following.current) {
        el.scrollTop = el.scrollHeight;
        lastTop = el.scrollTop;
      }
    }) : null;
    ro?.observe(el);
    ro?.observe(inner);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [resetKey]);

  return { scroller, content, away, toEnd };
}
