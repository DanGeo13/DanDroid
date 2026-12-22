import { useEffect, useState } from "preact/hooks";
import { toast } from "./actions.tsx";
import { api } from "./api.ts";

/**
 * Your goals. They're meant to be kept by talking: you tell the main bot what you want to achieve or what you just
 * did, and it updates this list (engine my-goals.ts). Everything can be done by hand here too, and the last change
 * to each goal can be undone.
 */
type Step = { id: string; text: string; who: "me" | "dandroid"; when: string; repeats: boolean; done: boolean; thisWeek?: number; aWeek?: number };
type Goal = {
  id: string; title: string; why?: string; by?: string; status: "active" | "paused" | "done" | "dropped";
  waiting: boolean; steps: Step[]; done: number; total: number; lastNote?: { at: string; text: string }; undo?: string;
};
type Data = { goals: Goal[]; finished: Goal[] };

const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });

function GoalCard({ g, act, busy }: { g: Goal; act: (path: string, method: string, body?: unknown) => void; busy: boolean }) {
  const patch = (body: unknown) => act(`my-goals/${g.id}`, "PATCH", body);
  const over = g.status === "done" || g.status === "dropped";
  return (
    <article class="ongoing my-goal">
      <h3>{g.title}</h3>
      {g.status === "paused" ? <p class="muted">Paused</p> : over ? <p class="muted">{g.status === "done" ? "Finished" : "Dropped"}</p> : null}
      {g.why ? <p>{g.why}</p> : null}
      {g.by ? <p class="muted">By {day(g.by)}</p> : null}
      {g.total > 0 && !g.waiting ? <>
        <progress max={g.total} value={g.done} aria-label={`${g.title}: progress`} />
        <p class="muted">{g.done} of {g.total} {g.total === 1 ? "step" : "steps"} done</p>
      </> : null}
      {g.waiting ? <p><strong>Suggested plan.</strong> Nothing is set up until you say yes.</p> : null}
      {g.steps.length ? <ul>{g.steps.map((s) => (
        <li key={s.id} class={s.done ? "done" : ""}>
          <div>
            {s.text}
            {s.when || s.who === "dandroid" || s.repeats ? <small>{[s.when, s.who === "dandroid" ? "DanDroid does this" : "", s.repeats && s.who === "me" && !g.waiting ? `${s.thisWeek} of ${s.aWeek} this week` : "", s.done ? "Done" : ""].filter(Boolean).join(" · ")}</small> : null}
          </div>
          {over || g.waiting || (s.repeats && s.who === "dandroid") ? null
            : <button class="btn secondary" disabled={busy} aria-label={`${s.done ? "Not done" : s.repeats ? "Did it" : "Done"}: ${s.text}`} onClick={() => patch(s.done ? { undid: [s.id] } : { did: [s.id] })}>{s.done ? "Not done" : s.repeats ? "Did it" : "Done"}</button>}
        </li>
      ))}</ul> : over ? null : <p class="muted">No steps yet. Ask your main bot for a plan.</p>}
      {g.lastNote ? <p class="muted">Last note: {g.lastNote.text}</p> : null}
      <div class="brief-go">
        {g.waiting ? <button class="btn" disabled={busy} onClick={() => act(`my-goals/${g.id}/start`, "POST")}>Start this plan</button> : null}
        {over ? <button class="btn secondary" disabled={busy} onClick={() => patch({ status: "active" })}>Pick it back up</button> : <>
          {g.status === "active" && !g.waiting ? <button class="btn secondary" disabled={busy} onClick={() => patch({ status: "done" })}>Finished</button> : null}
          {g.waiting ? null : <button class="btn secondary" disabled={busy} onClick={() => patch({ status: g.status === "paused" ? "active" : "paused" })}>{g.status === "paused" ? "Carry on" : "Pause"}</button>}
          <button class="btn secondary" disabled={busy} onClick={() => patch({ status: "dropped" })}>Drop</button>
        </>}
        {g.undo ? <button class="btn secondary" disabled={busy} aria-label={`Undo: ${g.undo}`} onClick={() => act(`my-goals/${g.id}/undo`, "POST")}>Undo last change</button> : null}
      </div>
    </article>
  );
}

export function MyGoals({ openMain }: { openMain: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [by, setBy] = useState("");
  const load = () => void api<Data>("my-goals").then((d) => (setData(d), setError(""))).catch((e: Error) => setError(e.message));
  useEffect(() => {
    load();
    // A goal changed by voice or in chat shows here within a few seconds.
    const t = setInterval(() => document.visibilityState === "visible" && load(), 8000);
    return () => clearInterval(t);
  }, []);
  const act = async (path: string, method: string, body?: unknown) => {
    setBusy(true);
    try {
      setData(await api<Data>(path, { method, ...(body ? { body } : {}) }));
      return true;
    } catch (e) {
      toast((e as Error).message || "That didn't work");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const run = (path: string, method: string, body?: unknown) => void act(path, method, body);
  return (
    <section class="section">
      <h2>Your goals</h2>
      <p>Just tell your main bot, by voice or typing: “I want to run 5 km by Easter”, “I did my run today” or “drop the piano goal”. It keeps this list up to date for you.</p>
      <div class="brief-go"><button class="btn" onClick={openMain}>Talk to your main bot</button></div>
      {error ? <p role="alert">{error}</p> : !data ? <p class="muted" role="status">Loading…</p> : <>
        {data.goals.map((g) => <GoalCard key={g.id} g={g} act={run} busy={busy} />)}
        <details class="row-detail">
          <summary>Add a goal by hand</summary>
          <form class="goal-add" onSubmit={(e) => {
            e.preventDefault();
            void act("my-goals", "POST", { title, by }).then((ok) => { if (ok) { setTitle(""); setBy(""); } });
          }}>
            <label class="field">Goal<input type="text" value={title} maxLength={120} onInput={(e) => setTitle(e.currentTarget.value)} /></label>
            <label class="field">Finish by (if you like)<input type="date" value={by} onInput={(e) => setBy(e.currentTarget.value)} /></label>
            <button class="btn" disabled={busy || !title.trim()}>Add goal</button>
          </form>
        </details>
        {data.finished.length ? <details class="row-detail">
          <summary>Finished and dropped ({data.finished.length})</summary>
          {data.finished.map((g) => <GoalCard key={g.id} g={g} act={run} busy={busy} />)}
        </details> : null}
      </>}
    </section>
  );
}
