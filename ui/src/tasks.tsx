import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { dictate } from "./dictate.ts";
import { IconCheck, IconMic, IconPlay, IconStar, IconX } from "./icons.tsx";
import { ScreenHeader } from "./nav/header.tsx";

/**
 * Tasks: your own list, with suggestions from DanDroid. The engine (todos.ts) sorts it into Important, Suggested
 * and Can wait in plain code. Start hands a task to Main as your own message (approvals work as usual); a reply
 * suggestion opens its Reply Desk card. Nothing here acts on its own.
 */
interface Todo { id: string; title: string; note?: string; source: "you" | "suggested"; why?: string; by?: string; important: boolean; due?: string; startedAt?: string }
interface Suggestion { id: string; title: string; why: string; by?: string; kind: "task" | "reply"; replyId?: string }
interface View { important: Todo[]; olderImportant: number; suggested: Suggestion[]; canWait: Todo[]; doneToday: Todo[]; needsYou: number }

const fail = (e: unknown) => toast((e as Error).message || "That didn't work.");

function dueText(iso: string): { text: string; late: boolean } {
  const d = new Date(iso);
  const ms = d.getTime() - Date.now();
  const late = ms < 0;
  const sameDay = d.toDateString() === new Date().toDateString();
  const hasTime = d.getHours() + d.getMinutes() !== 0;
  const time = hasTime ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  if (late) return { text: `Overdue · ${d.toLocaleDateString([], { day: "numeric", month: "short" })}`, late };
  if (sameDay) return { text: hasTime ? `Today ${time}` : "Today", late };
  return { text: d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }) + (time ? ` ${time}` : ""), late };
}

function TaskRow({ t, busy, act, start }: { t: Todo; busy: boolean; act: (id: string, body: object, msg: string) => void; start: (t: Todo) => void }) {
  const due = t.due ? dueText(t.due) : null;
  return (
    <li class="task-row">
      <button class="task-tick" disabled={busy} onClick={() => act(t.id, { done: true }, `Done: ${t.title}`)} aria-label={`Mark "${t.title}" done`}>
        <IconCheck />
      </button>
      <div class="task-body">
        <span class="task-title">{t.title}</span>
        {due || t.note || t.startedAt ? (
          <small>
            {due ? <span class={due.late ? "task-late" : ""}>{due.text}</span> : null}
            {due && (t.note || t.startedAt) ? " · " : ""}
            {t.startedAt ? "Main is on it" : t.note}
          </small>
        ) : null}
      </div>
      <button class={`icon-btn task-star${t.important ? " on" : ""}`} disabled={busy} aria-pressed={t.important} aria-label={t.important ? "Not important" : "Mark important"} onClick={() => act(t.id, { important: !t.important }, t.important ? "No longer important" : "Marked important")}>
        <IconStar />
      </button>
      <button class="btn small secondary" disabled={busy} onClick={() => start(t)}>
        Start
      </button>
    </li>
  );
}

export function Tasks({ onBack, openChat, openReply }: { onBack: () => void; openChat: (botId: string) => void; openReply: (id: string) => void }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = () =>
    void api<View>("todos")
      .then((v) => (setView(v), setError("")))
      .catch((e) => setError((e as Error).message || "Couldn't load your tasks."));
  useEffect(() => {
    load();
    const on = () => load();
    window.addEventListener("dandroid-todos", on);
    return () => window.removeEventListener("dandroid-todos", on);
  }, []);

  const run = async (fn: () => Promise<unknown>, msg?: string) => {
    setBusy(true);
    try {
      await fn();
      if (msg) toast(msg);
      load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const act = (id: string, body: object, msg: string) => void run(() => api(`todos/${id}`, { body }), msg);
  const start = (t: { id: string }) =>
    void run(async () => {
      const r = await api<{ botId: string }>(`todos/${t.id}/start`, { method: "POST" });
      openChat(r.botId);
    });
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

  const total = view ? view.important.length + view.suggested.length + view.canWait.length : 0;
  return (
    <>
      <ScreenHeader title="Tasks" sub={view ? (view.needsYou ? `${view.needsYou} need${view.needsYou === 1 ? "s" : ""} you` : "Nothing urgent") : undefined} onBack={onBack} />
      <div class="page tasks-page">
        <form class="task-add" onSubmit={(e) => (e.preventDefault(), add())}>
          <label class="sr-only" for="task-new">New task</label>
          <input id="task-new" ref={input} value={title} maxLength={140} placeholder="Add a task…" onInput={(e) => setTitle(e.currentTarget.value)} disabled={busy} enterKeyHint="done" autoComplete="off" />
          <button type="button" class={`icon-btn${listening ? " listening" : ""}`} onClick={speak} disabled={busy || listening} aria-label={listening ? "Listening…" : "Say a task"}>
            <IconMic />
          </button>
          <button type="submit" class="btn" disabled={busy}>
            Add
          </button>
        </form>

        {error ? (
          <p class="task-error" role="alert">
            {error} <button class="btn small secondary" onClick={load}>Try again</button>
          </p>
        ) : !view ? (
          <p class="muted" role="status">Loading…</p>
        ) : (
          <>
            <section class="task-group important" aria-labelledby="tg-important">
              <h2 id="tg-important">
                Important <span class="task-count">{view.important.length}</span>
              </h2>
              {view.important.length ? (
                <ul class="task-list">{view.important.map((t) => <TaskRow key={t.id} t={t} busy={busy} act={act} start={start} />)}</ul>
              ) : (
                <p class="help">Nothing urgent. Star a task, or give it a due date, to put it here.</p>
              )}
              {view.olderImportant ? (
                <p class="task-older">
                  {view.olderImportant} older important task{view.olderImportant === 1 ? " is" : "s are"} under Can wait, so this list stays short.
                </p>
              ) : null}
            </section>

            {view.suggested.length ? (
              <section class="task-group suggested" aria-labelledby="tg-suggested">
                <h2 id="tg-suggested">
                  Suggested <span class="task-count">{view.suggested.length}</span>
                </h2>
                <p class="help">Things DanDroid noticed. Nothing happens unless you tap Start.</p>
                <ul class="task-list">
                  {view.suggested.map((s) => (
                    <li class="task-row" key={s.id}>
                      <div class="task-body">
                        <span class="task-title">{s.title}</span>
                        <small class="task-why">{s.why}{s.by ? ` — ${s.by}` : ""}</small>
                      </div>
                      {s.kind === "task" ? (
                        <>
                          <button class="icon-btn" disabled={busy} aria-label={`Not needed: ${s.title}`} onClick={() => act(s.id, { dismiss: true }, "Removed")}>
                            <IconX />
                          </button>
                          <button class="btn small secondary" disabled={busy} onClick={() => act(s.id, { accept: true }, "Kept for later")}>
                            Later
                          </button>
                          <button class="btn small" disabled={busy} onClick={() => start(s)}>
                            <IconPlay /> Start
                          </button>
                        </>
                      ) : (
                        <button class="btn small" disabled={busy} onClick={() => openReply(s.replyId!)}>
                          Reply
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <details class="task-group canwait" open={view.canWait.length > 0 && view.canWait.length <= 5}>
              <summary>
                <h2>
                  Can wait <span class="task-count">{view.canWait.length}</span>
                </h2>
              </summary>
              {view.canWait.length ? (
                <ul class="task-list">{view.canWait.map((t) => <TaskRow key={t.id} t={t} busy={busy} act={act} start={start} />)}</ul>
              ) : (
                <p class="help">Nothing here.</p>
              )}
            </details>

            {view.doneToday.length ? (
              <details class="task-done">
                <summary>Done today · {view.doneToday.length}</summary>
                <ul class="task-list">
                  {view.doneToday.map((t) => (
                    <li class="task-row is-done" key={t.id}>
                      <div class="task-body">
                        <span class="task-title">{t.title}</span>
                      </div>
                      <button class="btn small secondary" disabled={busy} onClick={() => act(t.id, { done: false }, "Back on the list")}>
                        Undo
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}

            {!total && !view.doneToday.length ? <p class="help task-empty">Add a task above, or tell Main “add … to my tasks”.</p> : null}
          </>
        )}
      </div>
    </>
  );
}
