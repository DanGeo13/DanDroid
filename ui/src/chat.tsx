import { ChatOffer } from "./offers.tsx";
import { DesignCard } from "./design-card.tsx";
import { BrowserCard } from "./browser-card.tsx";
import { useEffect, useRef, useState, useLayoutEffect } from "preact/hooks";
import { api } from "./api.ts";
import { aboutBot } from "./bot-about.ts";
import { dictate, finishDictation } from "./dictate.ts";
import { useFollow } from "./follow.ts";
import { DONE, LiveActivity, TaskDetails, type Task } from "./activity.tsx";
import { Markdown } from "./markdown.tsx";
import { ResponseActions, toast } from "./actions.tsx";
import { ReplyCard } from "./reply.tsx";
import type { Bot, Card, Msg } from "./types.ts";
import { IconChat, IconArrow, IconBack, IconDown, IconMic, IconMicOff, IconMore, IconPlus, IconSend, IconStop, IconVoice, IconX, BotPicto } from "./icons.tsx";
import type { VoiceControl } from "./call.tsx";
import { DayCard } from "./day-card.tsx";
import { lazyScreen } from "./lazy.tsx";
import { TabHeader, type TabLinks } from "./nav/header.tsx";
import type { Route } from "./nav/registry.ts";
const AddSheet = lazyScreen(() => import("./add-sheet.tsx").then((m) => m.AddSheet), true);
const CallScreen = lazyScreen(() => import("./call.tsx").then((m) => m.CallScreen), true);
const DictationBar = lazyScreen(() => import("./dictation-bar.tsx").then((m) => m.DictationBar), true);
import { fileIcon, fileSize, uploadFile, type Attachment } from "./files.ts";

/** Bot picture: emoji on its colour. `size` in rem so it follows the text-size setting. */
/** A bot's sign square: its hand-drawn pictogram in white on black. */
export function Avatar({ bot, size = 3, live = false }: { bot: Pick<Bot, "name">; size?: number; live?: boolean }) {
  return (
    <div class="avatar" style={{ width: `${size}rem`, height: `${size}rem` }}>
      <BotPicto name={bot.name} />
      {live ? <span class="live" /> : null}
    </div>
  );
}

/** Under one of your requests while others are being worked on too: what it's doing, and its own Stop. */
function RunRow({ botId, m, task }: { botId: string; m: Msg; task?: Task }) {
  const [stopping, setStopping] = useState(false);
  if (m.run === "stopped") return <div class="run-row muted">Stopped</div>;
  const step = task && [...task.steps].reverse().find((s) => !DONE.includes(s.status));
  const words = m.run === "waiting" ? "Waiting its turn" : step?.summary ?? "Working on this";
  const stop = async () => {
    setStopping(true);
    try {
      await api(`bots/${botId}/messages/${m.id}/stop`, { body: {} });
    } catch (e) {
      setStopping(false);
      toast(`⚠️ ${(e as Error).message}`);
    }
  };
  return (
    <div class="run-row">
      {m.run === "working" && task?.steps.length ? (
        <details>
          <summary><span class="act-mark live" aria-hidden="true"><i /></span><span role="status">{words}</span></summary>
          <LiveActivity task={task} />
        </details>
      ) : (
        <span class="run-words" role="status">{words}</span>
      )}
      <button class="btn secondary small" disabled={stopping} onClick={stop} aria-label={`Stop: ${m.text.slice(0, 60)}`}>{stopping ? "Stopping…" : "Stop"}</button>
    </div>
  );
}

/** "I'll remember: …", with Undo. */
function RememberedRow({ m }: { m: Msg }) {
  const [state, setState] = useState<"" | "busy" | "failed">("");
  const undo = async () => {
    setState("busy");
    try { await api(`remembered/${m.remembered!.id}/undo`, { method: "POST" }); setState(""); } catch { setState("failed"); }
  };
  return <div class="note remembered">
    <span>{m.text}{m.source && !m.remembered!.undone ? ` (from ${m.source})` : ""}</span>
    {!m.remembered!.undone && <button class="btn secondary small" disabled={state === "busy"} onClick={undo} aria-label={`Undo: ${m.text}`}>{state === "failed" ? "Try again" : "Undo"}</button>}
  </div>;
}

/** A suggestion under your own message: save it as a loose end or to memory, or hide it. */
function NotedRow({ botId, m }: { botId: string; m: Msg }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const n = m.noted!;
  const act = async (action: "save" | "dismiss" | "undo") => {
    setBusy(true);
    setErr("");
    try {
      await api(`bots/${botId}/messages/${m.id}/note`, { body: { action } });
    } catch (e) {
      setErr(String((e as Error).message ?? e));
    }
    setBusy(false);
  };
  if (n.status === "saved") return <div class="noted muted">✓ I'll remember this{n.kind === "loose-end" ? " as a loose end" : ""} <button class="btn secondary small" style={{ minHeight: 48 }} disabled={busy} onClick={() => act("undo")} aria-label="Undo: don't remember this">Undo</button>{err ? <div class="help">{err}</div> : null}</div>;
  return (
    <div class="noted">
      <span class="muted">{n.kind === "loose-end" ? "📌 Sounds like something you plan to do" : "💡 Might be worth remembering"}</span>{" "}
      <button class="btn small" disabled={busy} onClick={() => act("save")}>
        {n.kind === "loose-end" ? "Save as a loose end" : "Save to memory"}
      </button>{" "}
      <button class="btn secondary small" disabled={busy} onClick={() => act("dismiss")}>
        Not now
      </button>
      {err ? <div class="help">{err}</div> : null}
    </div>
  );
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(Date.now() - 86400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  if (Date.now() - +d < 6 * 86400_000) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
}

const SUGGESTIONS = ["What can you do for me?", "Give me a morning briefing every weekday at 7am", "Summarise today's news in 5 points", "Find the best price for…"];

export function CardView({ card, onDone, onError, showIcon = true, about = false }: { card: Card; about?: boolean; onDone?: () => void; onError?: (error: unknown) => void; showIcon?: boolean }) {
  const [answer, setAnswer] = useState("");
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const send = async (body: object) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      await api(`cards/${card.id}`, { body });
      onDone?.();
    } catch (error) {
      if (onError) onError(error);
      else throw error;
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  if (card.kind === "question")
    return (
      <div class="card">
        <h3>❓ {card.title}</h3>
        {about && card.about ? <p class="help reply-to">About: {card.about}</p> : null}
        {card.options?.length ? (
          <div class="actions">
            {card.options.map((o) => (
              <button class="btn secondary small" disabled={sending} onClick={() => send({ allow: true, answer: o })}>
                {o}
              </button>
            ))}
          </div>
        ) : null}
        <div class="inline" style={{ marginTop: 8 }}>
          <input value={answer} onInput={(e) => setAnswer((e.target as HTMLInputElement).value)} placeholder="Type an answer" />
          <button class="btn small" disabled={sending || !answer.trim()} onClick={() => send({ allow: true, answer })}>
            Send
          </button>
        </div>
      </div>
    );
  return (
    <div class="card">
      <h3>{showIcon ? "✋ " : ""}Needs your OK: {card.title}</h3>
      {about && card.about ? <p class="help reply-to">About: {card.about}</p> : null}
      {card.detail ? <pre>{card.detail}</pre> : null}
      <div class="actions">
        <button class="btn small" disabled={sending} onClick={() => send({ allow: true })}>
          Approve
        </button>
        {card.tool ? (
          <button class="btn secondary small" disabled={sending} onClick={() => send({ allow: true, always: true })}>
            Always allow {card.toolLabel ?? card.tool}
          </button>
        ) : null}
        <button class="btn danger small" disabled={sending} onClick={() => send({ allow: false })}>
          Deny
        </button>
      </div>
    </div>
  );
}

function ToolLine({ m }: { m: Msg }) {
  const [open, setOpen] = useState(false);
  const t = m.tool!;
  const icon = t.status === "running" ? "⏳" : t.status === "denied" ? "🚫" : t.isError ? "⚠️" : "✓";
  const nice = t.name.replace(/^composio__COMPOSIO_/, "apps · ").replace(/^composio__/, "apps · ").replace(/_/g, " ").toLowerCase();
  return (
    <button class={`tool ${open ? "open" : ""}`} onClick={() => setOpen(!open)}>
      <span>
        {icon} {nice}
      </span>
      {open ? (
        <pre>
          {JSON.stringify(t.input, null, 1)}
          {t.result ? `\n\n→ ${t.result}` : ""}
        </pre>
      ) : null}
    </button>
  );
}

/** A file in a message: pictures as thumbnails, other files as a card that opens it. */
function FileChip({ a }: { a: Attachment }) {
  if (a.kind === "image")
    return (
      <a href={`api/files/${a.id}`} target="_blank" class="thumb">
        <img src={`api/files/${a.id}`} alt={a.name} loading="lazy" />
      </a>
    );
  if (a.kind === "video") return <video class="thumb" src={`api/files/${a.id}`} controls preload="metadata" />;
  if (a.kind === "audio") return <audio src={`api/files/${a.id}`} controls preload="metadata" style={{ maxWidth: "100%" }} />;
  return (
    <a href={`api/files/${a.id}`} target="_blank" class="file-chip">
      <span>{fileIcon(a)}</span>
      <span class="fname">{a.name}</span>
      <span class="muted">{fileSize(a.size)}</span>
    </a>
  );
}

/** What it's really doing right now, in the engine's own words. */
const doing = (task?: Task) => [...(task?.steps ?? [])].reverse().find((s) => !DONE.includes(s.status))?.summary ?? "Thinking it through";

/** DanDroid itself, at the top of Main's chat: the glowing orb, moving only while it works, and one line about what it's doing. */
const Presence = ({ words, busy, open }: { words: string; busy: boolean; open: () => void }) => (
  <button class="presence" onClick={open} aria-label={`${words}. Edit this bot`}>
    <span class={`orb ${busy ? "thinking" : "still"}`} aria-hidden="true" />
    <span class="presence-words">{words}</span>
  </button>
);

/** The bots Main has spun off, just above the message box: what each is doing, one tap to look in. */
const HelperStrip = ({ helpers, go }: { helpers: Bot[]; go: (r: Route) => void }) => (
  <div class="helpers" role="group" aria-label="Helpers at work">
    {helpers.map((b) => (
      <button key={b.id} onClick={() => go({ kind: "chat", botId: b.id })}>
        <Avatar bot={b} size={2.2} live={b.busy} />
        <span><strong>{b.name}</strong><small>{b.busy ? b.helper!.job : `Waiting · ${b.helper!.job}`}</small></span>
        <IconArrow />
      </button>
    ))}
  </div>
);

const closeOnLeave = (e: preact.JSX.TargetedFocusEvent<HTMLDetailsElement>) => {
  if (!e.currentTarget.contains(e.relatedTarget as Node)) e.currentTarget.open = false;
};
const closeOnEscape = (e: preact.JSX.TargetedKeyboardEvent<HTMLDetailsElement>) => {
  if (e.key !== "Escape") return;
  e.currentTarget.open = false;
  e.currentTarget.querySelector("summary")?.focus();
};

export function Chat({ bot, messages, tasks = [], cards, onBack, onEdit, refresh, busy, voiceOk, remote, initial, openSettings, onCall, openBot, onNewChat, tabs, go, helpers, talking = false, endTalk }: {
  bot: Bot; messages: Msg[]; tasks?: Task[]; cards: Card[]; busy: boolean; onBack: () => void; onEdit: () => void; refresh: () => void; voiceOk: boolean;
  remote: boolean; initial?: { text?: string; attachments?: Attachment[] }; openSettings?: (tab: string) => void; onCall?: () => void; openBot?: (botId: string, text: string) => void;
  /** Main only: start a fresh chat (the current one goes into Earlier chats). */
  onNewChat?: () => void;
  /** Main's chat is the Chat tab: it gets the tab header and the day card. */
  tabs?: TabLinks; go: (r: Route) => void;
  /** Short-lived bots Main started: shown in its chat while they work. */
  helpers?: Bot[];
  /** A spoken conversation is going on in this chat (call.tsx). */
  talking?: boolean; endTalk?: () => void;
}) {
  const [text, setText] = useState(initial?.text ?? "");
  const [pending, setPending] = useState<Attachment[]>(initial?.attachments ?? []);
  const [uploading, setUploading] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [voice, setVoice] = useState<VoiceControl | null>(null);
  useEffect(() => {
    if (initial?.attachments?.length) setPending(initial.attachments);
    if (initial?.text) setText(initial.text);
  }, [initial]);
  const addFiles = async (list: FileList | File[] | null) => {
    if (!list) return;
    for (const f of Array.from(list)) {
      setUploading((n) => n + 1);
      try {
        const a = await uploadFile(f, remote);
        setPending((p) => [...p, a]);
      } catch (e) {
        alert((e as Error).message);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  const [listening, setListening] = useState(false);
  // Only the call bot (Maus) shows the Call button.
  const [canCall, setCanCall] = useState(false);
  useEffect(() => {
    if (!voiceOk) return;
    // Every bot can be called from its chat.
    void api("calls").then((c) => setCanCall(Boolean(c.settings.enabled))).catch(() => {});
  }, [bot.id, voiceOk]);
  const [skills, setSkills] = useState<{ name: string; description: string }[]>([]);
  useEffect(() => {
    void api("skills").then(setSkills).catch(() => {});
  }, []);
  // Typing "/" lists the skills this bot can use.
  const slash = text.startsWith("/") && !text.includes(" ") ? text.slice(1).toLowerCase() : null;
  const usable = skills.filter((s) => !bot.skills?.length || bot.skills.includes(s.name));
  const matches = slash !== null ? usable.filter((s) => s.name.toLowerCase().includes(slash)).slice(0, 8) : [];
  const box = useRef<HTMLTextAreaElement>(null);
  /** The message as it was dictated, to notice a name you fixed before sending. */
  const [spoken, setSpoken] = useState<string | null>(null);
  const [remember, setRemember] = useState<{ word: string; heardAs?: string } | null>(null);
  const answerRemember = async (yes: boolean) => {
    const w = remember;
    setRemember(null);
    if (!w) return;
    try {
      await api(yes ? "dictation/words" : "dictation/decline", { body: yes ? { word: w.word, heardAs: w.heardAs ? [w.heardAs] : [] } : { word: w.word } });
      if (yes) toast(`Remembered “${w.word}”`);
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
  };
  // The box is as tall as its words, however they got there or went (typed, sent, dictated, a skill picked), and one
  // line when it's empty. The most it can be is in the stylesheet.
  const roomy = text.length > (document.documentElement.hasAttribute("data-tight") ? 8 : 18) || text.includes("\n");
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "";
    if (text) el.style.height = `${el.scrollHeight}px`;
  }, [text, roomy, listening]);
  /** Swiping the chat puts the keyboard away and the message box back to its small size, as in other chat apps. */
  const swipe = useRef<number | null>(null);
  const swiped = (e: TouchEvent) => {
    const y = e.touches[0]?.clientY;
    if (y === undefined || swipe.current === null || Math.abs(y - swipe.current) < 12) return;
    swipe.current = null;
    if (document.activeElement === box.current) box.current?.blur();
  };
  /** Puts words in the message box, ready to read, fix and send. */
  const fill = (next: string) => {
    setText(next);
    setTimeout(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
    });
  };
  /** What happens to the words when dictation ends: Done keeps them to read, Send sends them, Cancel drops them. */
  const after = useRef<{ then: "keep" | "send" | "drop" }>({ then: "keep" });
  const talk = async () => {
    const mine = (after.current = { then: "keep" as "keep" | "send" | "drop" });
    setListening(true);
    try {
      const said = (await dictate(() => mine.then === "drop")).trim();
      if (!said || mine.then === "drop") return;
      const next = [text.trimEnd(), said].filter(Boolean).join(" ");
      if (mine.then === "send") return void send(next, next);
      fill(next);
      setSpoken(next);
    } catch (e) {
      if (mine.then !== "drop") alert(`🎤 ${(e as Error).message}`);
    } finally {
      if (after.current === mine) setListening(false); // a cancelled one can finish after you've started again
    }
  };
  const stopTalking = (then: "keep" | "send" | "drop") => {
    after.current.then = then;
    finishDictation();
    if (then === "drop") setListening(false);
  };
  const [sending, setSending] = useState(false);
  // Keeps the newest reply and the live activity in view unless the person has scrolled up to read (follow.ts).
  const { scroller, content, away, far, toEnd } = useFollow(bot.id, messages[0]?.id);
  /** The message whose time and buttons are showing. */
  const [shown, setShown] = useState("");
  // Reading back in Main's chat: Chat, Tasks and Yours fold into one button beside the message box (app.css).
  const [bar, setBar] = useState(false);
  useEffect(() => { if (!far) setBar(false); }, [far]);
  useEffect(() => {
    const folded = Boolean(tabs) && far && !bar;
    document.documentElement.toggleAttribute("data-reading", folded);
    return () => document.documentElement.removeAttribute("data-reading");
  }, [Boolean(tabs), far, bar]);
  // Talking: the words arrive as messages, so show the newest.
  useEffect(() => void (talking && toEnd(false)), [talking]);
  useEffect(() => {
    void api(`bots/${bot.id}/read`, { body: {} }).catch(() => {});
  }, [bot.id, messages.length]);

  // Pressing a button while typing must not close the keyboard first: that brings the bottom bar back, the button
  // moves under the finger and the tap is lost.
  const keepTyping = (e: MouseEvent) => {
    if (document.activeElement?.matches(".composer textarea") && (e.target as Element).closest("button, summary")) e.preventDefault();
  };

  const send = async (words = text, said = spoken) => {
    const t = words.trim();
    if (!t && !pending.length) return;
    // In a conversation, typed words are part of it: the answer is spoken.
    if (voice?.active && t && !pending.length) {
      setText("");
      return voice.send(t);
    }
    setSending(true);
    setText("");
    // Sending means "show me the answer": jump to the end and follow it, holding a long reply at its start.
    toEnd(false, true);
    const files = pending;
    setPending([]);
    setSpoken(null);
    try {
      // A spoken message without files gets a spoken answer, as before.
      if (said && !files.length) await api(`bots/${bot.id}/voice`, { body: { text: t } });
      else await api(`bots/${bot.id}/messages`, { body: { text: t, attachments: files.map((a) => a.id) } });
      if (said && said !== t) void api<{ offer: typeof remember }>("dictation/compare", { body: { before: said, after: t } }).then((r) => setRemember(r.offer), () => {});
    } catch (e) {
      alert((e as Error).message);
      setText(t);
      setSpoken(said);
      setPending(files);
    } finally {
      setSending(false);
    }
  };

  const send2 = (t: string) => {
    setText(t);
  };
  // The task being worked on now, and finished tasks by the reply they produced.
  // Requests worked on next to it show their own progress under your message.
  const beside = new Set(messages.filter((m) => m.run === "working").map((m) => m.id));
  const live = [...tasks].reverse().find((t) => !DONE.includes(t.status) && !beside.has(t.requestId ?? ""));
  const lastAsked = [...messages].reverse().find((m) => m.role === "user")?.id;
  const doneTasks = new Map(tasks.filter((t) => t.replyId && DONE.includes(t.status)).map((t) => [t.replyId!, t] as const));
  const spans = tasks.filter((t) => t.steps.length).map((t) => [t.at, t.endedAt ?? "\uffff"] as const);
  const covered = (at: string) => spans.some(([a, b]) => at >= a && at <= b);
  let lastShown = "";
  /** Messages this far apart get the day and time between them. */
  const PAUSE = 30 * 60_000;
  const hidden = (m: Msg) => (m.role === "tool" ? covered(m.at) : m.role === "assistant" && !m.text);
  const lastReply = [...messages].reverse().find((m) => m.role === "assistant" && m.text)?.id;
  const lastPage = [...messages].reverse().find((m) => m.browser)?.id;
  const callable = Boolean(!talking && (canCall || (tabs && !remote)) && onCall);
  const options = (
    <details class="chat-actions" onFocusOut={closeOnLeave} onKeyDown={closeOnEscape}>
      <summary aria-label="Chat options"><IconMore /></summary>
      <div onClick={(e) => { e.currentTarget.closest("details")!.open = false; }}>
        {onNewChat && <button disabled={busy} onClick={onNewChat}>New chat</button>}
        <button onClick={onEdit}>Edit bot</button>
        {bot.model ? <p class="help">{bot.providerId ?? "Default AI"} · {bot.model}</p> : null}
      </div>
    </details>
  );
  // The day card goes where today starts: before today's first message, or at the end when there's none yet.
  const firstToday = messages.find((m) => !hidden(m) && new Date(m.at).toDateString() === new Date().toDateString())?.id;
  const dayCard = tabs ? <DayCard go={go} key="day-card" /> : null;
  return (
    <>
      {tabs ? (
        <TabHeader title={bot.name} middle={<Presence words={cards.length ? "Needs your OK" : busy ? doing(live).split(" · ")[0] : bot.name} busy={busy} open={onEdit} />} {...tabs} />
      ) : (
        <div class="topbar chat-top">
          <button class="icon-btn" onClick={onBack} aria-label="Back">
            <IconBack />
          </button>
          <Avatar bot={bot} size={2.3} live={busy} />
          <h1>
            <span>
              {bot.name}
              <span class="sub">{busy ? doing(live) : bot.persona ? aboutBot(bot.persona, 60) : "Bot"}</span>
            </span>
          </h1>
          {options}
        </div>
      )}
      <div class="messages" ref={scroller} onMouseDown={keepTyping} onTouchStart={(e) => (swipe.current = e.touches[0]?.clientY ?? null)} onTouchMove={swiped}>
        <div class="msg-list" ref={content}>
        {messages.length === 0 && dayCard ? (
          <>
            {dayCard}
            <div class="chips">
              {SUGGESTIONS.map((q) => (
                <button class="chip" onClick={() => send2(q)}>
                  {q}
                </button>
              ))}
            </div>
          </>
        ) : messages.length === 0 ? (
          <div class="empty">
            <div class="big avatar" style={{ width: "5rem", height: "5rem", margin: "0 auto" }}>
              <BotPicto name={bot.name} />
            </div>
            <p>
              Say hello to <strong>{bot.name}</strong>.
            </p>
            <div class="chips">
              {SUGGESTIONS.map((q) => (
                <button class="chip" onClick={() => send2(q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {messages.map((m) => {
          // Tool work inside a request with live activity is shown there (with its source), not twice.
          if (hidden(m)) return null;
          const line = !lastShown || dayLabel(m.at) !== dayLabel(lastShown) || Date.parse(m.at) - Date.parse(lastShown) > PAUSE ? <div class="day">{dayLabel(m.at)} {time(m.at)}</div> : null;
          const sep = m.id === firstToday ? [line, dayCard] : line;
          lastShown = m.at;
          if (m.role === "tool") return [sep, <ToolLine m={m} key={m.id} />];
          if (m.role === "note" && m.card?.kind === "reply") return [sep, <ReplyCard id={m.card.id} key={m.id} openBot={openBot} />];
          if (m.role === "note" && m.offer) return [sep, <ChatOffer id={m.offer.id} key={m.id} />];
          if (m.role === "note" && m.browser) return [sep, <BrowserCard id={m.browser.id} latest={m.id === lastPage} key={m.id} />];
          if (m.role === "note" && m.design) return [sep, <DesignCard id={m.design.id} key={m.id} />];
          if (m.role === "note" && m.remembered) return [sep, <RememberedRow m={m} key={m.id} />];
          if (m.role === "note")
            return [
              sep,
              <div class="note" key={m.id}>
                {m.text}
              </div>,
            ];
          // Copy, Play and Share sit under the newest reply. Under an earlier one they come up when it's tapped.
          const opened = m.id === lastReply || shown === m.id;
          const more = m.role === "assistant" && !opened && m.status !== "error";
          return [
            sep,
            <div class={`msg ${m.role === "user" ? "mine" : ""}`} key={m.id}>
              <div class={`bubble ${m.status === "error" ? "error" : ""}`} onClick={(e) => { if (!(e.target as HTMLElement).closest("a, button, summary, audio, video") && !getSelection()?.toString()) setShown(shown === m.id ? "" : m.id); }}>
                {m.replyTo ? <div class="source reply-to">About: {m.replyTo.text}</div> : null}
                {m.source && m.source !== "you" ? <div class="source">⏰ {m.source}</div> : null}
                {m.attachments?.length ? (
                  <div class="files">
                    {m.attachments.map((a) => (
                      <FileChip a={a} />
                    ))}
                  </div>
                ) : null}
                {m.role === "user" ? m.text : <Markdown text={m.text} />}
                {m.status === "error" && /Settings → AI/.test(m.text) && openSettings ? (
                  <div style={{ marginTop: ".5rem" }}>
                    <button class="btn small" onClick={() => openSettings("AI")}>
                      Open sign-in
                    </button>
                  </div>
                ) : null}
              </div>
              {m.role === "user" && m.run ? <RunRow botId={bot.id} m={m} task={tasks.find((t) => t.requestId === m.id && !DONE.includes(t.status))} /> : null}
              {m.role === "user" && m.noted && m.noted.status !== "dismissed" ? <NotedRow botId={bot.id} m={m} /> : null}
              {more ? <button class="visually-hidden" onClick={() => setShown(m.id)}>Copy, play or share this reply</button> : null}
              {opened && m.role === "assistant" && m.recipe && <details class="muted" style={{ fontSize: ".9rem", overflowWrap: "anywhere" }}>
                <summary style={{ minHeight: 48 }}>Answered without AI</summary>
                <p>Used a saved answer: {m.recipe.title}.</p>
                <p>Ask again within 2 minutes to have the AI answer instead.</p>
                {openSettings && <button class="btn secondary" style={{ minHeight: 48, whiteSpace: "normal" }} onClick={() => openSettings("Things I've learned")}>See saved answers</button>}
              </details>}
              {opened && m.role === "assistant" && m.route && m.status !== "streaming" && <details class="muted" style={{ fontSize: ".9rem", overflowWrap: "anywhere" }}>
                <summary>Why this model?</summary>
                {m.route.free ? `${m.route.free}, free · ${m.route.model} · ${m.route.reason}` : `${m.route.tier[0].toUpperCase() + m.route.tier.slice(1)} · ${m.route.effort || "automatic"} effort · ${m.route.reason}`}
                {m.route.escalatedFrom && <div>Checked again with a stronger model{m.route.why && ": " + m.route.why}</div>}
              </details>}
              {opened && m.role === "assistant" && m.status !== "streaming" && m.status !== "error" ? <ResponseActions id={m.id} text={m.text} title={bot.name} openBot={openBot} /> : null}
              {m.role === "assistant" && m.status !== "streaming" && doneTasks.get(m.id) ? <TaskDetails task={doneTasks.get(m.id)!} /> : null}
              {shown === m.id ? <div class="stamp">{time(m.at)}</div> : null}
            </div>,
          ];
        })}
        {messages.length && !firstToday ? dayCard : null}
        {busy && !(messages[messages.length - 1]?.status === "streaming" && messages[messages.length - 1]?.text) ? (
          live?.steps.length ? (
            <>
              {/* You've asked something else since: say which request this is. */}
              {live.requestId && beside.size && live.requestId !== lastAsked ? <div class="help reply-to">About: {live.title}</div> : null}
              <LiveActivity task={live} />
            </>
          ) : beside.size ? null : (
            <div class="typing" role="status" aria-label="Working">
              <i />
              <i />
              <i />
            </div>
          )
        ) : null}
        {cards.map((c) => (
          <CardView card={c} key={c.id} onDone={refresh} about={beside.size > 0} />
        ))}
        </div>
        {away ? (
          <button class="to-live" onClick={() => toEnd(true)}>
            <IconDown />
            <span class="visually-hidden">{busy ? "Back to live activity" : "Back to latest"}</span>
          </button>
        ) : null}
      </div>
      {helpers?.length ? <HelperStrip helpers={helpers} go={go} /> : null}
      {matches.length ? (
        <div class="slash">
          {matches.map((s) => (
            <button class="slash-item" onClick={() => setText(`Use the ${s.name} skill: `)}>
              <strong>/{s.name}</strong>
              <span class="muted">{s.description.slice(0, 90)}</span>
            </button>
          ))}
        </div>
      ) : slash !== null && !usable.length ? (
        <div class="slash">
          <div class="slash-item muted">No skills yet. Tap + and choose Skills to add some.</div>
        </div>
      ) : null}
      {pending.length || uploading ? (
        <div class="pending">
          {pending.map((a) => (
            <span class="file-chip">
              <span>{fileIcon(a)}</span>
              <span class="fname">{a.name}</span>
              <button class="x" aria-label={`Remove ${a.name}`} onClick={() => setPending((p) => p.filter((x) => x.id !== a.id))}>
                <IconX />
              </button>
            </span>
          ))}
          {uploading ? <span class="muted" style={{ fontSize: ".8rem" }}>Uploading {uploading}…</span> : null}
        </div>
      ) : null}
      {remember ? (
        <div class="inline" role="status" onMouseDown={keepTyping} style={{ gap: ".5rem", flexWrap: "wrap", padding: ".5rem .8rem" }}>
          <span style={{ flex: "1 1 10rem", overflowWrap: "anywhere" }}>Remember “{remember.word}” for next time?</span>
          <button class="btn small" onClick={() => void answerRemember(true)}>Yes</button>
          <button class="btn secondary small" onClick={() => void answerRemember(false)}>No</button>
        </div>
      ) : null}
      {talking ? <CallScreen botId={bot.id} onEnd={() => endTalk?.()} control={setVoice} /> : null}
      {adding ? (
        <AddSheet skills={usable} onClose={() => setAdding(false)} onCamera={() => camera.current?.click()} onPhotos={() => photos.current?.click()} onFiles={() => picker.current?.click()}
          insert={fill} openHub={() => go({ kind: "hub" })} onNewChat={busy ? undefined : onNewChat} />
      ) : null}
      <div
        class={`composer ${listening ? "is-dictating" : roomy ? "roomy" : ""}`}
        onMouseDown={keepTyping}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void addFiles(e.dataTransfer?.files ?? null);
        }}
      >
        <input ref={picker} type="file" multiple hidden onChange={(e) => (void addFiles((e.target as HTMLInputElement).files), ((e.target as HTMLInputElement).value = ""))} />
        <input ref={photos} type="file" accept="image/*" multiple hidden onChange={(e) => (void addFiles((e.target as HTMLInputElement).files), ((e.target as HTMLInputElement).value = ""))} />
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => (void addFiles((e.target as HTMLInputElement).files), ((e.target as HTMLInputElement).value = ""))} />
        {listening ? <DictationBar onCancel={() => stopTalking("drop")} onDone={() => stopTalking("keep")} onSend={() => stopTalking("send")} /> : null}
        {tabs && far && !listening ? (
          <button class="send mic bar-back" aria-label="Show Chat, Tasks and Yours" aria-expanded={bar} onClick={() => setBar(!bar)}>
            <IconChat />
          </button>
        ) : null}
        <button class="send mic" aria-label="Add photos, files, apps or skills" onClick={() => setAdding(true)}>
          <IconPlus />
        </button>
        <textarea
          ref={box}
          rows={1}
          value={text}
          placeholder={document.documentElement.hasAttribute("data-tight") ? "Message" : `Message ${bot.name}`}
          onPaste={(e) => {
            const f = e.clipboardData?.files;
            if (f?.length) {
              e.preventDefault();
              void addFiles(f);
            }
          }}
          onInput={(e) => {
            const el = e.target as HTMLTextAreaElement;
            setText(el.value);
            if (!el.value.trim()) setSpoken(null); // cleared: typing from here is not dictation
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(min-width: 800px)").matches) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {talking && voice ? (
          <button class={`send mic ${voice.muted ? "muted" : ""}`} aria-label={voice.muted ? "Unmute" : "Mute"} aria-pressed={voice.muted} onClick={voice.mute}>
            {voice.muted ? <IconMicOff /> : <IconMic />}
          </button>
        ) : voiceOk && !talking ? (
          <button class="send mic" aria-label="Dictate" onClick={() => void talk()}>
            <IconMic />
          </button>
        ) : null}
        {/* One round button: Send when there's something to send, End while you're talking, Stop while it works, otherwise Speak. */}
        {text.trim() || pending.length || uploading || !(busy || callable || talking) ? (
          <button class="send" aria-label="Send" disabled={sending || uploading > 0 || (!text.trim() && !pending.length)} onClick={() => void send()}>
            <IconSend />
          </button>
        ) : talking ? (
          <button class="send" aria-label="End the conversation" onClick={() => (voice ? voice.close() : endTalk?.())}>
            <IconX />
          </button>
        ) : busy ? (
          <button class="send" aria-label={beside.size ? "Stop everything" : "Stop"} onClick={() => api(`bots/${bot.id}/stop`, { body: {} })}>
            <IconStop />
          </button>
        ) : (
          <button class="send speak" aria-label="Speak" onClick={onCall}>
            <span class="orb" aria-hidden="true" />
            <IconVoice />
          </button>
        )}
      </div>
    </>
  );
}
