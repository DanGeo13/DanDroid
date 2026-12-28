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
 *
 * A long reply: following "the bottom" would show its END, so the person had to scroll up to find where it starts.
 * So once a reply to the person's latest message appears, the list follows only until the TOP of that reply reaches
 * the top of the screen, then holds there to read down. If the person scrolls down to the end themselves, it follows
 * the end again from there. Touching the chat stops all automatic scrolling at once, as in other chat apps.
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

/**
 * Where the newest reply to the person's latest message starts, as a scroll position (a little above its top), or
 * null when there's no reply yet (only the person's message and the "working" activity).
 */
export function replyTop(el: HTMLElement, inner: HTMLElement): number | null {
  const items = Array.from(inner.querySelectorAll<HTMLElement>(":scope > .msg"));
  let mine = -1;
  for (let i = items.length - 1; i >= 0; i--) if (items[i].classList.contains("mine")) { mine = i; break; }
  if (mine < 0) return null;
  const reply = items.slice(mine + 1).find((m) => !m.classList.contains("mine"));
  if (!reply) return null;
  return Math.max(0, Math.round(reply.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 8));
}

// Keep a reading position only while away from the latest message. The first
// message distinguishes a reopened conversation from a fresh one with Main.
const reading = new Map<string, { first: string; top: number }>();

export function useFollow(resetKey: string, first?: string) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Following the newest content. Starts true: opening a chat shows its latest messages.
  const following = useRef(true);
  const [away, setAway] = useState(false);
  // Well up in the chat, reading: the bottom bar can fold away. It comes back only at the end again, so the room it
  // gives and takes can never make it flicker.
  const [far, setFar] = useState(false);

  // Set by sending: hold the coming reply at its start (see above). "Back to latest" and opening a chat clear it.
  const pinning = useRef(false);

  const toEnd = useCallback((smooth = false, pinReply = false) => {
    const el = scroller.current;
    if (!el) return;
    following.current = true;
    pinning.current = pinReply;
    setAway(false);
    if (smooth && !reducedMotion()) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    else el.scrollTop = el.scrollHeight;
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el || !first) return;
    const saved = reading.get(resetKey);
    if (saved?.first !== first) return toEnd();
    following.current = false;
    el.scrollTop = saved.top;
    setAway(distanceFromEnd(el) > NEAR_END);
  }, [resetKey, first, toEnd]);

  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner) return;
    let lastTop = el.scrollTop;
    let wasNear = true;
    const onScroll = () => {
      const left = distanceFromEnd(el), near = left <= NEAR_END;
      if (near) setFar(false);
      else if (left > el.clientHeight / 2 && !following.current) setFar(true);
      // Moving up away from the end is the person reading back; reaching the end again resumes following.
      if (near) following.current = true;
      else if (el.scrollTop < lastTop) following.current = false;
      lastTop = el.scrollTop;
      wasNear = near;
      if (first) {
        if (near) reading.delete(resetKey);
        else if (!following.current) reading.set(resetKey, { first, top: lastTop });
      }
      setAway(!following.current);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    // Touching the chat (or the mouse wheel) means "stop moving, I'm reading": no more automatic scrolling until the
    // person goes back to the end themselves (scrolling there, or "Back to latest").
    const hold = () => {
      following.current = false;
      pinning.current = false;
      setAway(distanceFromEnd(el) > NEAR_END);
    };
    el.addEventListener("touchstart", hold, { passive: true });
    el.addEventListener("wheel", hold, { passive: true });
    // New messages, streamed words, the activity stream growing and the keyboard opening all change one of these two.
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      // Not following: offer "Back to latest" once there's something below.
      if (!following.current) return setAway(distanceFromEnd(el) > NEAR_END);
      const bottom = el.scrollHeight - el.clientHeight;
      const top = pinning.current ? replyTop(el, inner) : null;
      if (top === null) el.scrollTop = bottom;
      // The reply's start is at or below the top of the screen: follow down to it, never past it.
      else if (el.scrollTop <= top + 1) el.scrollTop = Math.min(bottom, top);
      // Past the reply's start: follow the end only when the person was reading at the end.
      else if (wasNear) el.scrollTop = bottom;
      lastTop = el.scrollTop;
      wasNear = distanceFromEnd(el) <= NEAR_END;
    }) : null;
    ro?.observe(el);
    ro?.observe(inner);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("touchstart", hold);
      el.removeEventListener("wheel", hold);
      ro?.disconnect();
    };
  }, [resetKey, first]);

  return { scroller, content, away, far, toEnd };
}
