/**
 * The start of the day in Main's chat: what's waiting, up to two tasks DanDroid could take on, and why. Put together
 * from the task list and the Tasks feed in plain code: no AI writes it, and nothing starts until Start is tapped.
 */
import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { IconArrow, IconCheck, IconNews } from "./icons.tsx";
import type { Route } from "./nav/registry.ts";
import { todayDate, useRoute } from "./payday.tsx";
import { WorkWord, type Feed, type Todo, type TodoView } from "./todo-parts.tsx";

const hello = (d = new Date()) => (d.getHours() < 12 ? "Good morning" : d.getHours() < 18 ? "Good afternoon" : "Good evening");
const some = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : []);

/** One plain sentence from the real counts. */
export function daySummary(v: TodoView, feed: Feed): string {
  const parts = [
    ...some(v.important.length, "important task", "important tasks"),
    ...some(feed.replies?.count ?? 0, "message that may need a reply", "messages that may need a reply"),
    ...some(feed.headsUp?.length ?? 0, "heads-up", "heads-ups"),
  ];
  if (!parts.length) return "Nothing needs you right now.";
  return `You have ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]}.`;
}

type Pick = { id: string; title: string; why: string; suggested?: boolean; asked?: boolean; work?: Todo["work"] };
/** Suggestions first (each says why), then important tasks. Two at most. */
export const dayPicks = (v: TodoView): Pick[] => [
  ...v.suggested.filter((s) => s.kind === "task").map((s) => ({ id: s.id, title: s.title, why: s.why, suggested: true, asked: s.asked })),
  ...v.important.map((t) => ({ id: t.id, title: t.title, why: t.why || t.note || (t.due ? `Due ${new Date(t.due).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}.` : "You marked this important."), work: t.work })),
].slice(0, 2);

export function DayCard({ go }: { go: (r: Route) => void }) {
  const todos = useRoute<TodoView>("todos");
  const feed = useRoute<Feed>("for-you");
  const [busy, setBusy] = useState("");
  useEffect(() => {
    let timer = 0;
    const update = () => {
      timer ||= window.setTimeout(() => { timer = 0; todos.retry(); feed.retry(); }, 400);
    };
    window.addEventListener("dandroid-feed", update);
    return () => { clearTimeout(timer); window.removeEventListener("dandroid-feed", update); };
  }, []);
  // Nothing half-finished in the chat: it appears once both are here.
  if (!todos.data || !feed.data) return null;
  const v = todos.data;
  const picks = dayPicks(v);
  const brief = feed.data.briefs?.find((b) => b.date === todayDate());
  const more = v.important.length + v.suggested.length + v.canWait.length - picks.length;
  const run = async (t: Pick, path: string, body: object) => {
    setBusy(t.id);
    try {
      await api(`todos/${t.id}${path}`, { body });
    } catch (e) {
      toast((e as Error).message);
    }
    setBusy("");
  };
  return (
    <section class="day-card" aria-label="Your day">
      <h2>{hello()}{feed.data.name ? `, ${feed.data.name}` : ""}</h2>
      <p>{daySummary(v, feed.data)}</p>
      {picks.map((t) => (
        <div class="day-pick" key={t.id}>
          <div>
            <strong>{t.title}</strong>
            <p>{t.why}</p>
            {t.work ? <WorkWord state={t.work.state} /> : null}
          </div>
          {t.work ? null : <div class="head-actions">
            {t.asked
              ? <button class="btn small" disabled={!!busy} aria-label={`Add to my list: ${t.title}`} onClick={() => void run(t, "", { accept: true })}>Add to my list</button>
              : <button class="btn small" disabled={!!busy} aria-label={`Start: ${t.title}`} onClick={() => void run(t, "/start", {})}>{busy === t.id ? "One moment…" : "Start"}</button>}
            {t.suggested ? <button class="btn secondary small" disabled={!!busy} aria-label={`Discard: ${t.title}`} onClick={() => void run(t, "", { dismiss: true })}>Discard</button> : null}
          </div>}
        </div>
      ))}
      {picks.some((t) => !t.work && !t.asked) ? <p class="help">Start hands it to me. Anything that sends, pays or deletes still waits for your OK.</p> : null}
      {v.doneToday.slice(0, 2).map((t) => <p class="day-done" key={t.id}><IconCheck /> {t.title}</p>)}
      <div class="day-links">
        {brief ? <button onClick={() => go({ kind: "briefing", id: brief.id })}><IconNews /> Morning Brief</button> : null}
        <button onClick={() => go({ kind: "tasks" })}>{more > 0 ? `${more} more in Tasks` : "Open Tasks"} <IconArrow /></button>
      </div>
    </section>
  );
}
