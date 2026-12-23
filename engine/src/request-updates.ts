/**
 * Tells you when something you asked for is ready, if you've moved on.
 *
 * A quick answer needs no alert. One that took a while, or was worked on next to another request, does: a phone
 * notification when DanDroid isn't on the screen, and just the in-app list and the chat when it is. The same alert is
 * what spoken updates read out (spoken-updates.ts).
 */
import { onTurnEnd } from "./agent.ts";
import { getBot } from "./bots.ts";
import { notifyUser } from "./notify.ts";
import { phoneState } from "./phone-state.ts";
import { settings } from "./settings.ts";
import { clip } from "./util.ts";

/** Longer than this and you've probably looked away. */
export const WHILE_MS = Number(process.env.MAUSDROID_REQUEST_WHILE_MS ?? 30_000);
/** The assistant pop-up and calls tell you themselves. */
const TELLS = /^(you|voice|share)$/;

/** The start of a reply as plain words, for a notification or to be spoken. */
export function gist(reply: string, max = 220): string {
  const plain = reply
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*•]|\d+[.)])\s+/gm, "")
    .replace(/[*_`~#|]+/g, "")
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= max) return plain;
  // Whole sentences where they fit, so it never stops mid-thought when it's read out.
  const cut = plain.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return end > 40 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" ") > 40 ? cut.lastIndexOf(" ") : max).replace(/[,;:]$/, "")}…`;
}

let started = false;
export function startRequestUpdates() {
  if (started) return;
  started = true;
  onTurnEnd((botId, reply, info) => {
    if (info.aborted || info.tags.length || !TELLS.test(info.source ?? "") || !info.msgIds?.length) return;
    if (!info.side && (info.tookMs ?? 0) < WHILE_MS) return;
    if (!getBot(botId) || getBot(botId)!.helper) return;
    const asked = clip((info.asked ?? "").replace(/\s+/g, " ").trim() || "Your request", 70);
    void phoneState().then((phone) =>
      notifyUser({
        type: "request-done",
        title: info.failed ? `Couldn't finish: ${asked}` : `Done: ${asked}`,
        body: gist(reply) || (info.failed ? "Open the chat to see why." : "The answer is in the chat."),
        botId,
        // One alert per request, even when the same thing was asked before.
        eventId: `request:${info.msgIds!.at(-1)}`,
        durableEvent: true,
        skipRoutineTriggers: true,
        silentRecord: phone?.visible === true,
        heard: info.source === "voice" && settings().voice.readReplies !== "never" || settings().voice.readReplies === "always",
      }),
    ).catch(() => {});
  });
}
