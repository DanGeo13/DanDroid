import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { CardView } from "./chat.tsx";
import { dictate } from "./dictate.ts";
import { IconCheck, IconMic, IconPlus } from "./icons.tsx";
import { FeatureIcon } from "./nav/components.tsx";
import { TabHeader, type TabLinks } from "./nav/header.tsx";
import { parseLink, taskItems, type Feature, type NavContext, type Route } from "./nav/registry.ts";
import { OfferCard } from "./offers.tsx";
import { useRoute } from "./payday.tsx";
import { WorkWord, type Feed, type Head, type Suggestion, type Todo, type TodoView } from "./todo-parts.tsx";
import type { Bot, Card } from "./types.ts";

/**
 * Tasks: everything that needs you, in one list, most urgent first: approvals, steps a bot suggests, your own tasks
 * (engine/src/todos.ts sorts them in plain code), heads-ups, and what your bots are working on. Start hands a task to
 * Main as your own message, so approvals work as usual; the row then shows how that work is really going.
 * Nothing here acts on its own.
 */
const fail = (e: unknown) => toast((e as Error).message || "That didn't work.");
type Go = (r: Route) => void;
type Retry = () => void;

function dueText(iso: string): { text: string; late: boolean } {
  const d = new Date(iso);
  const late = d.getTime() < Date.now();
  const time = d.getHours() + d.getMinutes() !== 0 ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  if (late) return { text: `Overdue · ${d.toLocaleDateString([], { day: "numeric", month: "short" })}`, late };
  if (d.toDateString() === new Date().toDateString()) return { text: time ? `Due today ${time}` : "Due today", late };
  return { text: `Due ${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}${time ? ` ${time}` : ""}`, late };
}

const ago = (iso: string) => {
  const d = new Date(iso), mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60_000));
  return mins < 1 ? "just now" : mins < 60 ? `${mins} min ago`
    : d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
};

function Problem({ name, retry }: { name: string; retry: Retry }) {
  return <p class="task-error" role="alert">Couldn't load {name}. <button class="btn small secondary" onClick={retry}>Try again</button></p>;
}

function Group({ title, count, children }: { title: string; count?: number; children: preact.ComponentChildren }) {
  return <section class="task-group">
    <h2>{title}{count ? <span class="task-count">{count}</span> : null}</h2>
    {children}
  </section>;
}

type Act = (id: string, body: object, msg: string) => void;

/** One of your tasks: tick it off, start it, or tap its name for the details and how the work is going. */
function TaskRow({ t, busy, act, start, openMain }: { t: Todo; busy: boolean; act: Act; start: (t: { id: string }) => void; openMain: () => void }) {
  const [open, setOpen] = useState(false);
  const due = t.due ? dueText(t.due) : null;
  return (
    <li class="task-row">
      <button class="task-tick" disabled={busy} onClick={() => act(t.id, { done: true }, `Done: ${t.title}`)} aria-label={`Mark "${t.title}" done`}>
        <span><IconCheck /></span>
      </button>
      <button class="task-body" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class="task-title">{t.title}</span>
        {due ? <small class={due.late ? "task-late" : undefined}>{due.text}</small> : null}
        {t.work ? <WorkWord state={t.work.state} /> : null}
      </button>
      {t.work ? (
        <button class="btn small secondary" onClick={openMain} aria-label={`Open the chat about "${t.title}"`}>Open</button>
      ) : (
        <button class="btn small secondary" disabled={busy} onClick={() => start(t)} aria-label={`Start: ${t.title}`}>Start</button>
      )}
      {open ? (
        <div class="task-more">
          {t.note ? <p>{t.note}</p> : null}
          {t.why ? <p>Why: {t.why}</p> : null}
          {t.work?.steps.length ? (
            <ol class="task-steps">
              {t.work.earlier ? <li>{t.work.earlier} earlier {t.work.earlier === 1 ? "step" : "steps"}</li> : null}
              {t.work.steps.map((s, i) => <li key={i} class={s.done ? "done" : undefined}>{s.text}</li>)}
            </ol>
          ) : null}
          {!t.note && !t.why && !t.work ? <p>Start hands this to Main. Anything that sends, pays or deletes still waits for your OK.</p> : null}
          <div class="head-actions">
            <button class="btn small secondary" disabled={busy} aria-pressed={t.important} onClick={() => act(t.id, { important: !t.important }, t.important ? "No longer important" : "Marked important")}>
              {t.important ? "Not important" : "Mark important"}
            </button>
            {t.work && t.work.state !== "working" ? <button class="btn small secondary" disabled={busy} onClick={() => start(t)}>Start again</button> : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** Something DanDroid noticed: what, why, and Start, Later or Discard. A reply opens its Reply Desk card. */
function SuggestedRow({ s, busy, act, start, go }: { s: Suggestion; busy: boolean; act: Act; start: (t: { id: string }) => void; go: Go }) {
  return (
    <li class="task-row suggested">
      <div class="task-body">
        <span class="task-title">{s.title}</span>
        <small>{s.due ? `${dueText(s.due).text}. ` : ""}{s.why}{s.by && !s.asked ? ` (${s.by})` : ""}</small>
      </div>
      <div class="head-actions">
        {s.kind === "task" && s.asked ? <>
          <button class="btn small" disabled={busy} onClick={() => act(s.id, { accept: true }, "Added to your list")} aria-label={`Add to my list: ${s.title}`}>Add to my list</button>
          <button class="btn small secondary" disabled={busy} onClick={() => start(s)} aria-label={`Start: ${s.title}`}>Start</button>
          <button class="btn small secondary" disabled={busy} onClick={() => act(s.id, { dismiss: true }, "Discarded")} aria-label={`Discard: ${s.title}`}>Discard</button>
        </> : s.kind === "task" ? <>
          <button class="btn small" disabled={busy} onClick={() => start(s)} aria-label={`Start: ${s.title}`}>Start</button>
          <button class="btn small secondary" disabled={busy} onClick={() => act(s.id, { accept: true }, "Kept for later")} aria-label={`Later: ${s.title}`}>Later</button>
          <button class="btn small secondary" disabled={busy} onClick={() => act(s.id, { dismiss: true }, "Discarded")} aria-label={`Discard: ${s.title}`}>Discard</button>
        </> : <button class="btn small" onClick={() => go({ kind: "replydesk", id: s.replyId! })} aria-label={`Open: ${s.title}`}>See the reply</button>}
      </div>
    </li>
  );
}

/** One heads-up: what, why, where it came from, one button that opens it, and Dismiss. */
function HeadCard({ head: h, go, done }: { head: Head; go: Go; done: Retry }) {
  const [status, setStatus] = useState("");
  const read = () => api("alerts/read", { body: { ids: h.alertIds } });
  const dismiss = async () => {
    setStatus("busy");
    try { await read(); done(); } catch { setStatus("failed"); }
  };
  return <article class="head-card" aria-labelledby={`head-${h.id}`}>
    <strong id={`head-${h.id}`}>{h.title}</strong>
    {h.detail && <p>{h.detail}</p>}
    <p>Why: {h.why}</p>
    {h.remembered && <p>I remembered: {h.remembered.text}<br /><small>{h.remembered.from}</small></p>}
    <small>{h.source} · {ago(h.at)}</small>
    <div class="head-actions">
      <button class="btn small" onClick={() => {
        void read().catch(() => {});
        go((h.action.link && parseLink(h.action.link)) || (h.action.botId ? { kind: "chat", botId: h.action.botId } : { kind: "alerts" }));
      }}>{h.action.label}</button>
      <button class="btn secondary small" disabled={status === "busy"} onClick={dismiss} aria-label={`Dismiss "${h.title}"`}>{status === "failed" ? "Try again" : "Dismiss"}</button>
    </div>
  </article>;
}

export function Tasks({ ctx, tabs, cards, bots, badges, go, open, refresh, onCounts }: {
  ctx: NavContext; tabs: TabLinks; cards: Card[]; bots: Bot[]; badges: Record<string, number>;
  go: Go; open: (f: Feature) => void; refresh: Retry; onCounts: (replies: number, tasks: number) => void;
}) {
  const list = useRoute<TodoView>("todos");
  const feed = useRoute<Feed>("for-you");
  const v = list.data;
  const { replies, tasks, offers, headsUp: heads, work } = feed.data ?? {};
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [allHeads, setAllHeads] = useState(false);
  const [cardError, setCardError] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const cached = useRef(feed.data);
  const reload = () => { list.retry(); feed.retry(); };

  useEffect(() => {
    // A saved copy from an earlier visit may be old, so it never sets the badge.
    if (replies && tasks && feed.data !== cached.current) onCounts(replies.count, tasks.count);
  }, [feed.data]);
  useEffect(() => {
    let timer = 0;
    const update = () => {
      timer ||= window.setTimeout(() => { timer = 0; reload(); }, 400);
    };
    window.addEventListener("dandroid-feed", update);
    return () => { clearTimeout(timer); window.removeEventListener("dandroid-feed", update); };
  }, []);

  const run = async (fn: () => Promise<unknown>, msg?: string) => {
    setBusy(true);
    try {
      await fn();
      if (msg) toast(msg);
      reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const act: Act = (id, body, msg) => void run(() => api(`todos/${id}`, { body }), msg);
  const start = (t: { id: string }) => void run(() => api(`todos/${t.id}/start`, { method: "POST" }), "Main has started on it");
  const openMain = () => go({ kind: "list" });
  const add = (text = title) => {
    const t = text.trim();
    if (!t) return input.current?.focus();
    void run(async () => {
      await api("todos", { body: { title: t } });
      setTitle("");
    }, "Added");
  };
  const speak = async () => {
    setListening(true);
    try {
      const said = (await dictate()).trim();
      if (said) add(said);
    } catch (e) {
      fail(e);
    } finally {
      setListening(false);
    }
  };
  const rows = (items: Todo[]) => <ul class="task-list">{items.map((t) => <TaskRow key={t.id} t={t} busy={busy} act={act} start={start} openMain={openMain} />)}</ul>;
  const helpers = bots.filter((b) => b.helper);
  const quiet = !cards.length && v && !v.important.length && !v.suggested.length && offers?.length === 0 && heads?.length === 0;

  return (
    <>
      <TabHeader title="Tasks" {...tabs} />
      <div class="page tasks-page">
        <nav class="jump" aria-label="More that needs you">
          {taskItems(ctx).map((f) => <button key={f.id} onClick={() => open(f)}>
            <FeatureIcon icon={f.icon} />{f.name}{badges[f.id] ? <span class="badge">{badges[f.id]}</span> : null}
          </button>)}
        </nav>
        {cards.length > 0 && <Group title="Needs your OK" count={cards.length}>
          {cardError && <p role="alert">Couldn't save your answer. Try again.</p>}
          {cards.map((card) => <div class="task-card" key={card.id}>
            <small>{bots.find((b) => b.id === card.botId)?.name}</small>
            <CardView card={card} about onError={() => setCardError(true)} onDone={() => { setCardError(false); refresh(); }} />
          </div>)}
        </Group>}
        {feed.error ? <Problem name="your updates" retry={feed.retry} /> : null}
        {list.error ? <Problem name="your tasks" retry={list.retry} /> : null}
        {!v && !list.error ? <p class="muted" role="status">Loading…</p> : null}
        {offers === null && <Problem name="suggested steps" retry={feed.retry} />}
        {!!offers?.length && <Group title="Ready to go" count={offers.length}>
          {offers.map((o) => <OfferCard key={o.id} offer={o} changed={feed.retry} />)}
        </Group>}
        {quiet ? <p class="task-empty" role="status">Nothing needs you right now.</p> : null}
        {!!v?.important.length && <Group title="Important" count={v.important.length}>
          {rows(v.important)}
          {v.olderImportant ? <p class="help">{v.olderImportant} older important {v.olderImportant === 1 ? "task is" : "tasks are"} under Can wait, so this list stays short.</p> : null}
        </Group>}
        {!!v?.suggested.length && <Group title="Suggested" count={v.suggested.length}>
          <ul class="task-list">{v.suggested.map((s) => <SuggestedRow key={s.id} s={s} busy={busy} act={act} start={start} go={go} />)}</ul>
        </Group>}
        {heads === null && <Problem name="heads-ups" retry={feed.retry} />}
        {!!heads?.length && <Group title="Heads-up" count={heads.length}>
          {heads.slice(0, allHeads ? undefined : 3).map((h) => <HeadCard key={h.id} head={h} go={go} done={reload} />)}
          {heads.length > 3 && !allHeads && <button class="list-more" onClick={() => setAllHeads(true)}>{`Show ${heads.length - 3} more`}</button>}
        </Group>}
        {work === null && <Problem name="ongoing jobs" retry={feed.retry} />}
        {!!(work?.length || helpers.length) && <Group title="Working on it">
          <ul class="task-list">
            {helpers.map((b) => <li class="task-row" key={b.id}>
              <button class="task-body" onClick={() => go({ kind: "chat", botId: b.id })}>
                <span class="task-title">{b.helper!.job}</span>
                {b.busy ? <WorkWord state="working" /> : <small>Waiting</small>}
                <small>{b.name}, a helper Main started. It closes by itself.</small>
              </button>
            </li>)}
            {work?.map((w) => <li class="task-row" key={w.id}>
              <button class="task-body" onClick={() => go({ kind: "jobs" })}>
                <span class="task-title">{w.title}</span>
                {w.needsYou ? <WorkWord state="needs-you" /> : w.status === "running" ? <WorkWord state="working" /> : <small>{w.nextCheckAt ? `Next check ${new Date(w.nextCheckAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}` : "Waiting to start"}</small>}
              </button>
              <button class="btn small secondary" disabled={busy} aria-label={`Stop: ${w.title}`} onClick={() => void run(() => api(`ongoing/${w.id}/stop`, { body: {} }), "Stopped")}>Stop</button>
            </li>)}
          </ul>
          <button class="list-more" onClick={() => go({ kind: "jobs" })}>All ongoing jobs</button>
        </Group>}
        {!!v?.canWait.length && <Group title="Can wait" count={v.canWait.length}>{rows(v.canWait)}</Group>}
        {!!v?.doneToday.length && <details class="task-group fold">
          <summary>Done today<span class="task-count">{v.doneToday.length}</span></summary>
          <ul class="task-list">
            {v.doneToday.map((t) => <li class="task-row is-done" key={t.id}>
              <div class="task-body"><span class="task-title">{t.title}</span></div>
              <button class="btn small secondary" disabled={busy} aria-label={`Undo: ${t.title}`} onClick={() => act(t.id, { done: false }, "Back on the list")}>Undo</button>
            </li>)}
          </ul>
        </details>}
      </div>
      <form class="task-add" onSubmit={(e) => (e.preventDefault(), add())}>
        <label class="sr-only" for="task-new">New task</label>
        <input id="task-new" ref={input} value={title} maxLength={140} placeholder={listening ? "Listening…" : "Add a task"} onInput={(e) => setTitle(e.currentTarget.value)} disabled={busy} enterKeyHint="done" autoComplete="off" />
        <button type="button" class={`icon-btn${listening ? " listening" : ""}`} onClick={speak} disabled={busy || listening} aria-label={listening ? "Listening…" : "Say a task"}>
          <IconMic />
        </button>
        <button type="submit" class="send" disabled={busy || !title.trim()} aria-label="Add task">
          <IconPlus />
        </button>
      </form>
    </>
  );
}
