import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, listen, type EngineEvent } from "./api.ts";
import { Avatar, CardView, Chat } from "./chat.tsx";
import { applyActivity, type Task } from "./activity.tsx";
import { BotEditor, Settings, toast } from "./settings.tsx";
import type { Bot, Card, Msg } from "./types.ts";
import { BotPicto, IconArrow, IconBack, IconBell, IconBot, IconInbox, IconLink, IconPlus, IconRing, IconSearch, IconSpark } from "./icons.tsx";
import { lazyScreen } from "./lazy.tsx";
import { useFlag } from "./flags.ts";
// Loaded the first time they're opened (their own small files), so the app starts no slower.
const Automations = lazyScreen(() => import("./automations.tsx").then((m) => m.Automations));
const Approvals = lazyScreen(() => import("./approvals.tsx").then((m) => m.Approvals));
const MemoryScreen = lazyScreen(() => import("./memory-screen.tsx").then((m) => m.MemoryScreen));
const Indexers = lazyScreen(() => import("./indexers.tsx").then((m) => m.Indexers));
const Usage = lazyScreen(() => import("./usage.tsx").then((m) => m.Usage));
const Goals = lazyScreen(() => import("./goals.tsx").then((m) => m.Goals));
const ActivityLog = lazyScreen(() => import("./goals.tsx").then((m) => m.ActivityLog));
import { applyAppearance, loadAppearance } from "./appearance.ts";
import { fileIcon, type Attachment } from "./files.ts";
import { Briefing } from "./briefing.tsx";
import { Improve } from "./improve.tsx";
const Jobs = lazyScreen(() => import("./jobs.tsx").then((m) => m.Jobs));
const Tasks = lazyScreen(() => import("./tasks.tsx").then((m) => m.Tasks));
import { CallScreen } from "./call.tsx";
import { ReplyDesk } from "./reply.tsx";
import { ArrangeTime } from "./arrange.tsx";
import { PaydayTracker, Today } from "./payday.tsx";
import { Resources } from "./resources.tsx";
import { Places, WeatherScreen } from "./places.tsx";
import { Journey, Journeys } from "./journeys.tsx";
import { Alerts } from "./alerts.tsx";
import { aboutBot } from "./bot-about.ts";
import { PrimaryNav, noteVisit } from "./nav/components.tsx";
import { MoreScreen } from "./nav/more.tsx";
import { featureFor, parseLink, type Feature, type NavContext, type Route } from "./nav/registry.ts";

applyAppearance(loadAppearance());

/** A one-line preview without Markdown marks (links keep their words). */
const plainPreview = (t: string) => t.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`#>~]+/g, "").replace(/\s+/g, " ").trim().slice(0, 80);

function when(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (Date.now() - d.getTime() < 6 * 86400_000) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

/** The everyday assistant: the bot named Main (old name Maus), else the pinned one, else the first. */
export function mainOf(bots: Bot[]): Bot | undefined {
  const own = bots.filter((b) => !b.helper && !b.hidden);
  const named = (n: string) => own.find((b) => b.name.trim().toLowerCase() === n);
  return named("main") ?? named("maus") ?? own.find((b) => b.pinned) ?? own[0];
}

/** When a helper closes, in a few words. */
function closesText(h: NonNullable<Bot["helper"]>) {
  if (h.closeWhen === "done") return "closes when done";
  if (h.closeWhen === "chat") return "closes with this chat";
  return `closes ${new Date(h.closeAt).toLocaleDateString([], { day: "numeric", month: "short" })}`;
}

/** Every screen, from the navigation registry (nav/registry.ts). */
type View = Route;

/** Bottom-bar destinations other than Home: they show the bottom bar too, and swap in place. */
const TAB_HOMES = new Set<string>(["today", "resources", "more"]);
const viewKey = (v: View) => JSON.stringify(v);
/** The scrolling area of a screen: the home column on Home, the page on other screens (chats scroll themselves). */
const scroller = (v: View): HTMLElement | null =>
  v.kind === "list" ? document.querySelector(".sidebar .home-scroll") : v.kind === "chat" || v.kind === "call" ? null : document.querySelector(".main .page");

/**
 * The next-decision band: like an airport sign, it says how many things need Dan and shows the single
 * next one (a bot's question or approval first, then a message to reply to, then notifications).
 * The count flips like a split-flap board when it changes.
 */
function NextBand({ cards, bots, pendingReplies, unreadAlerts, openChat, openReply, openAlerts }: { cards: Card[]; bots: Bot[]; pendingReplies: number; unreadAlerts: number; openChat: (botId: string) => void; openReply: (id: string) => void; openAlerts: () => void }) {
  const [reply, setReply] = useState<any | null>(null);
  useEffect(() => {
    if (!pendingReplies) return setReply(null);
    void api("replies?status=pending")
      .then((r) => {
        const it = r.items.find((x: any) => x.likely) ?? r.items[0] ?? null;
        setReply(it ? { ...it, serviceLabel: r.services?.find((v: any) => v.id === it.service)?.label ?? it.service } : null);
      })
      .catch(() => {});
  }, [pendingReplies]);
  const n = cards.length + pendingReplies;
  if (!n && !unreadAlerts)
    return (
      <div class="nextband clear" role="status">
        <IconBell /> Nothing needs you
      </div>
    );
  const card = cards[0];
  const bot = card ? bots.find((b) => b.id === card.botId) : undefined;
  const next = card
    ? { sq: <BotPicto name={bot?.name} />, who: `${bot?.name ?? "A bot"} ${card.kind === "approval" ? "needs your OK" : "has a question"}`, what: card.title, go: () => openChat(card.botId) }
    : reply
      ? { sq: <IconInbox />, who: `${reply.sender} · ${reply.serviceLabel}`, what: reply.text, go: () => openReply(reply.id), action: "reply" }
      : { sq: <IconBell />, who: "Notifications", what: `${unreadAlerts} need${unreadAlerts === 1 ? "s" : ""} you`, go: openAlerts };
  const shown = n || unreadAlerts;
  return (
    <section class="nextband" aria-label="What needs you">
      <div class="count">
        <span class="num flap" key={shown}>
          {shown}
        </span>
        <span class="lbl">
          {shown === 1 ? "thing needs you" : "things need you"}
          <small>{card ? "Next: answer a bot" : reply ? "Next: a message to reply to" : "Next: your notifications"}</small>
        </span>
      </div>
      <button class="next" onClick={next.go}>
        <span class="sq">{next.sq}</span>
        <span class="what">
          <b>{next.what}</b>
          <span>{next.who}</span>
        </span>
        <span class="go">
          <IconArrow />
        </span>
      </button>
      {/* Notifications have their own count on the top-bar button, so the band doesn't repeat it. */}
    </section>
  );
}

/**
 * Approvals and questions from ANY bot, on every screen: a tray just above the bottom bar with Approve / Deny,
 * so a waiting bot never needs you to find its chat. Hidden only inside the chat that already shows the card.
 */
function ApprovalTray({ cards, bots, hideBotId, onDone }: { cards: Card[]; bots: Bot[]; hideBotId?: string; onDone: () => void }) {
  const shown = cards.filter((c) => c.botId !== hideBotId);
  if (!shown.length) return null;
  const c = shown[0];
  const bot = bots.find((b) => b.id === c.botId);
  return (
    <div class="approval-tray" role="region" aria-label="Needs your OK">
      <div class="tray-head">
        <strong>{bot?.name ?? "A bot"} needs your OK</strong>
        {shown.length > 1 ? <small>1 of {shown.length}</small> : null}
      </div>
      <CardView card={c} key={c.id} onDone={onDone} showIcon={false} />
    </div>
  );
}

function Home({ poll }: { poll: boolean }) {
  const [bots, setBots] = useState<Bot[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const newScreens = useFlag("ui.nebula");
  const [view, setViewState] = useState<View>({ kind: "list" });
  const depth = useRef(0);
  /** The screens behind the current one (stack[depth] is the current screen), mirroring the browser history. */
  const stack = useRef<View[]>([{ kind: "list" }]);
  /** Where each screen was scrolled to, so Back and tab switches return to the same place (NAVIGATION_RULES.md 9). */
  const scrolls = useRef(new Map<string, number>());
  const restoreFor = useRef<string | null>(null);
  const remember = () => {
    const el = scroller(viewRef.current);
    if (el) scrolls.current.set(viewKey(viewRef.current), el.scrollTop);
  };
  /** Opens a screen and records it, so Back returns to the previous one. */
  const setView = (v: View) => {
    remember();
    if (v.kind === "list") {
      // Going home: unwind instead of stacking more screens.
      restoreFor.current = viewKey(v);
      if (depth.current > 0) history.go(-depth.current);
      else setViewState(v);
      return;
    }
    restoreFor.current = null;
    depth.current += 1;
    stack.current = [...stack.current.slice(0, depth.current), v];
    history.pushState({ v, depth: depth.current }, "");
    setViewState(v);
    const f = featureFor(v);
    if (f) noteVisit(f.id);
  };
  /** Changes the current screen without adding a Back step (switching settings tabs, or between bottom-bar tabs). */
  const replaceView = (v: View, restore = false) => {
    remember();
    restoreFor.current = restore ? viewKey(v) : null;
    stack.current[depth.current] = v;
    history.replaceState({ v, depth: depth.current }, "");
    setViewState(v);
  };
  /** Back always means the previous screen; with nothing behind, Home. Never a hard-coded screen. */
  const goBack = () => {
    if (depth.current > 0) history.back();
    else setView({ kind: "list" });
  };
  const [msgs, setMsgs] = useState<Msg[]>([]);
  // Live activity for the open chat (activity.tsx): the latest tasks, kept up to date from engine events.
  const [tasks, setTasks] = useState<Task[]>([]);
  const [onboarding, setOnboarding] = useState(false);
  const [unreadAlerts, setUnreadAlerts] = useState(0);
  const [pendingReplies, setPendingReplies] = useState(0);
  const [tasksNeedYou, setTasksNeedYou] = useState(0);
  /** Carries text (e.g. a shared response) into a bot's chat, ready to review before sending. */
  const openBot = (botId: string, text: string) => {
    setInitial({ botId, text });
    setView({ kind: "chat", botId });
  };
  /** Earlier chats with Main, newest first (bots/:id/archives). */
  const [chats, setChats] = useState<{ id: string; title: string; lastAt: string; count: number }[]>([]);
  const [allChats, setAllChats] = useState(false);
  const [voiceOk, setVoiceOk] = useState(false);
  // Location indicator: who is using location right now (or just did).
  const [loc, setLoc] = useState<{ state: "active" | "done"; requester: string; outcome?: string } | null>(null);
  // Files/text shared to DanDroid from another app, waiting for "which bot?".
  const [shared, setShared] = useState<{ attachments: Attachment[]; text?: string } | null>(null);
  const [initial, setInitial] = useState<{ botId: string; text?: string; attachments?: Attachment[] } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const refreshTimer = useRef<number | null>(null);

  const loadState = async () => {
    const s = await api("state");
    // The engine updated while this screen was open: load the new screens.
    const shown = document.querySelector('meta[name="md-version"]')?.getAttribute("content");
    if (shown && s.version?.engine && decodeURIComponent(shown) !== s.version.engine) {
      location.reload();
      return s;
    }
    setBots(s.bots);
    setCards(s.cards);
    setUnreadAlerts(s.unreadAlerts);
    setPendingReplies(s.pendingReplies ?? 0);
    setTasksNeedYou(s.tasksNeedYou ?? 0);
    setVoiceOk(Boolean(s.nativeBridge) && !poll);
    if (!s.onboardingDone && !poll) setOnboarding(true);
    return s;
  };
  const softRefresh = () => {
    if (refreshTimer.current) return;
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      void loadState();
    }, 400);
  };
  const loadMsgs = (botId: string) => api<Msg[]>(`bots/${botId}/messages`).then(setMsgs);

  useEffect(() => {
    let off = () => {};
    void loadState().then((s) => {
      off = listen((e: EngineEvent) => {
        const v = viewRef.current;
        const here = v.kind === "chat" && e.botId === v.botId;
        if (e.type === "message" && here) setMsgs((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, e.message]));
        else if (e.type === "message.delta" && here) setMsgs((m) => m.map((x) => (x.id === e.messageId ? { ...x, text: x.text + e.delta } : x)));
        else if (e.type === "message.updated" && here) void loadMsgs(e.botId);
        if (e.type === "activity" && here) setTasks((t) => applyActivity(t, e as any));
        if (e.type === "location") {
          setLoc({ state: e.state, requester: e.requester, outcome: e.outcome });
          if (e.state === "done") setTimeout(() => setLoc((cur) => (cur?.state === "done" ? null : cur)), 8000);
        }
        if (e.type === "card") setCards((c) => [...c.filter((x) => x.id !== e.card.id), e.card]);
        if (e.type === "card.settled") setCards((c) => c.filter((x) => x.id !== e.cardId));
        if (e.type === "expert.activity") setBots((b) => b.map((x) => x.id === e.botId ? { ...x, expertActivity: e.text } : x));
        if (e.type === "bot.busy") setBots((b) => b.map((x) => (x.id === e.botId ? { ...x, busy: e.busy } : x)));
        if (e.type === "alert" && e.alert.tier === "act") {
          setUnreadAlerts((n) => n + 1);
          if (document.visibilityState === "visible" && !e.alert.cardId) toast(`${e.alert.title}: ${e.alert.body}`.slice(0, 140));
        }
        if (e.type === "voice.notice" && document.visibilityState === "visible") toast(String(e.message ?? "").slice(0, 140));
        if (e.type === "alerts.read") setUnreadAlerts(e.unread ?? 0);
        if (["message", "message.updated", "settings.changed"].includes(e.type)) softRefresh();
        if (e.type === "reply-desk") setPendingReplies(e.pending ?? 0);
        if (e.type === "learned.changed") window.dispatchEvent(new Event("dandroid-learned"));
        if (e.type === "todos") (setTasksNeedYou(e.count ?? 0), window.dispatchEvent(new Event("dandroid-todos")));
      }, s.seq, poll);
    });
    // Notification taps open the right chat: the shell calls window.mausdroidOpen(botId).
    (window as any).mausdroidOpen = (botId: string) => setView({ kind: "chat", botId });
    // Notification links, e.g. "briefing:<id>" opens that Morning Brief.
    // Notification and in-app links ("briefing:<id>", "settings:phone", "feature:<id>"…), resolved by the registry.
    (window as any).mausdroidLink = (link: string) => {
      const route = parseLink(link);
      if (route) setView(route);
    };
    // The Android app hands over shared files (already saved) and text.
    (window as any).mausdroidShare = (payload: { attachments: Attachment[]; text?: string }) => setShared(payload);
    const hash = new URLSearchParams(location.hash.slice(1));
    if (hash.get("bot")) setView({ kind: "chat", botId: hash.get("bot")! });
    if (hash.get("link")) (window as any).mausdroidLink(hash.get("link"));
    // Check now and then (the engine may have updated itself in the background).
    const timer = setInterval(() => void loadState().catch(() => {}), 60_000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (view.kind === "chat") {
      void loadMsgs(view.botId);
      setTasks([]);
      void api<Task[]>(`live-activity?botId=${encodeURIComponent(view.botId)}`).then(setTasks).catch(() => {});
    }
  }, [view.kind === "chat" ? view.botId : null]);

  // Coming back to a screen: put it where it was scrolled to, once its content has loaded (up to 2 seconds).
  useEffect(() => {
    const k = viewKey(view);
    if (restoreFor.current !== k) return;
    restoreFor.current = null;
    const y = scrolls.current.get(k);
    if (!y) return;
    let tries = 0;
    let timer = 0;
    const tick = () => {
      const el = scroller(view);
      if (el && (el.scrollHeight - el.clientHeight >= y || ++tries >= 40)) el.scrollTop = y;
      else if (tries < 40) timer = window.setTimeout(tick, 50);
    };
    tick();
    return () => clearTimeout(timer);
  }, [view]);

  // Back (phone navigation bar / gesture, or the browser's Back) moves one screen back.
  useEffect(() => {
    if (!history.state) history.replaceState({ v: { kind: "list" }, depth: 0 }, "");
    const onPop = (e: PopStateEvent) => {
      remember();
      const v: View = e.state?.v ?? { kind: "list" };
      depth.current = e.state?.depth ?? 0;
      stack.current = [...stack.current.slice(0, depth.current), v];
      restoreFor.current = viewKey(v);
      setViewState(v);
    };
    window.addEventListener("popstate", onPop);
    // Called by the Android app; returns false when already on the home screen.
    (window as any).mausdroidBack = () => {
      if (depth.current > 0) {
        history.back();
        return true;
      }
      return false;
    };
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const sorted = useMemo(
    () => bots.filter((b) => !b.hidden).sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.lastMessageAt ?? b.id).localeCompare(a.lastMessageAt ?? a.id)),
    [bots],
  );
  const current = view.kind === "chat" ? bots.find((b) => b.id === view.botId) : undefined;
  // Main (the one everyday assistant), its helpers (short-lived, close by themselves) and any other bots, tucked away.
  const main = useMemo(() => mainOf(bots), [bots]);
  const helperBots = sorted.filter((b) => b.helper);
  const otherBots = sorted.filter((b) => !b.helper && b.id !== main?.id);
  const loadChats = () => (main ? api(`bots/${main.id}/archives`).then(setChats).catch(() => {}) : Promise.resolve());
  useEffect(() => void loadChats(), [main?.id, main?.lastMessageAt]);
  /** Starts a fresh chat with Main; the current one goes into Earlier chats. */
  const newChat = async () => {
    if (!main) return;
    try {
      await api(`bots/${main.id}/archive`, { body: {} });
      await loadChats();
      if (view.kind === "chat" && view.botId === main.id) void loadMsgs(main.id);
      else setView({ kind: "chat", botId: main.id });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  /** Carries on an earlier chat (the current one is kept in the list). */
  const reopen = async (chatId: string) => {
    if (!main) return;
    try {
      await api(`bots/${main.id}/archives/${chatId}/reopen`, { body: {} });
      await loadChats();
      if (view.kind === "chat" && view.botId === main.id) void loadMsgs(main.id);
      else setView({ kind: "chat", botId: main.id });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const botRow = (b: Bot, preview?: string) => (
    <button class={`row ${current?.id === b.id ? "active" : ""}`} onClick={() => setView({ kind: "chat", botId: b.id })}>
      <Avatar bot={b} live={b.busy} />
      <div class="meta">
        <div class="top">
          <span class="name">{b.name}</span>
          <span class="time">{when(b.last?.at ?? b.lastMessageAt)}</span>
        </div>
        <div class="top">
          <span class={`preview ${b.busy ? "working" : ""}`} style={{ flex: 1 }}>
            {b.busy ? "working…" : preview ?? (b.last ? `${b.last.role === "user" ? "You: " : ""}${plainPreview(b.last.text)}` : aboutBot(b.persona))}
          </span>
          {cards.some((c) => c.botId === b.id) ? <span class="badge">!</span> : b.unread ? <span class="badge">{b.unread}</span> : null}
        </div>
      </div>
      <span class="chev"><IconArrow /></span>
    </button>
  );

  const navCtx: NavContext = { flag: (name) => (name === "ui.nebula" ? newScreens : false), remote: poll };
  /** Opens a registered feature at its canonical screen. */
  const openFeature = (f: Feature) => {
    if (f.route) setView(f.route);
  };
  /** After a call: back to the bot's chat (to read what was said); back where you were when there's no bot. */
  const endCall = (botId?: string) => {
    const prev = stack.current[depth.current - 1];
    if (!botId) return goBack();
    if (prev?.kind === "chat" && prev.botId === botId) return goBack();
    replaceView({ kind: "chat", botId });
  };
  /** The bottom bar: tapping the tab you're on does nothing; Talk calls your pinned bot. */
  const goPrimary = (f: Feature) => {
    if (f.id === "talk") return setView({ kind: "call", botId: (mainOf(bots) ?? bots[0])?.id });
    if (!f.route || f.route.kind === view.kind) return;
    // Between Today, Saved and More the tab swaps in place, so Back from any of them goes Home (like Android apps).
    if (f.route.kind !== "list" && TAB_HOMES.has(view.kind)) replaceView(f.route, true);
    else setView(f.route);
  };

  if (onboarding)
    return (
      <Onboarding
        onDone={(chooseAi) => {
          setOnboarding(false);
          void api("settings/general", { method: "PUT", body: { onboardingDone: true } });
          if (chooseAi) setView({ kind: "settings", tab: "AI" });
        }}
      />
    );

  const shareSheet = shared ? (
    <div class="sheet-bg" onClick={() => setShared(null)}>
      <div class="sheet" onClick={(e) => e.stopPropagation()}>
        <h2>Send to which bot?</h2>
        <div class="pending" style={{ border: 0, padding: "0 .6rem .6rem" }}>
          {shared.attachments.map((a) => (
            <span class="file-chip">
              {fileIcon(a)} <span class="fname">{a.name}</span>
            </span>
          ))}
          {shared.text ? <span class="file-chip"><IconLink /> <span class="fname">{shared.text}</span></span> : null}
        </div>
        {sorted.filter((b) => !b.helper).map((b) => (
          <button
            class="row"
            onClick={() => {
              setInitial({ botId: b.id, text: shared.text, attachments: shared.attachments });
              setShared(null);
              setView({ kind: "chat", botId: b.id });
            }}
          >
            <Avatar bot={b} />
            <div class="meta">
              <div class="name">{b.name}</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  ) : null;

  const locBanner = loc ? (
    <div class={`loc-banner ${loc.state}`} role="status">
      <IconRing /> {loc.state === "active" ? `Using your location — asked by ${loc.requester}` : `Location ${loc.outcome === "ok" ? "used" : `request ended (${loc.outcome})`} by ${loc.requester}`}
    </div>
  ) : null;

  return (
    <div class={`layout ${view.kind !== "list" ? "in-chat" : ""}`}>
      {locBanner}
      {shareSheet}
      <div class="sidebar">
        <div class="topbar">
          <h1 class="brand">
            <img src="icon.svg" alt="" /> <span>DanDroid</span>
          </h1>
          <button class="top-action" onClick={() => setView({ kind: "more", search: true })}>
            <IconSearch />
            <span>Search</span>
          </button>
          <button class="top-action" aria-label={`Notifications${unreadAlerts ? `, ${unreadAlerts} need you` : ""}`} onClick={() => setView({ kind: "alerts" })}>
            <span class="nav-ico">
              <IconBell />
              {unreadAlerts ? <span class="badge">{unreadAlerts > 99 ? "99+" : unreadAlerts}</span> : null}
            </span>
            <span>Notifications</span>
          </button>
        </div>
        {/* Home scrolls as one: the band and search move up out of the way, "Your bots" stays pinned at the top. */}
        <div class="home-scroll">
        <NextBand
          cards={cards}
          bots={bots}
          pendingReplies={pendingReplies}
          unreadAlerts={unreadAlerts}
          openChat={(botId) => setView({ kind: "chat", botId })}
          openReply={(id) => setView({ kind: "replydesk", id })}
          openAlerts={() => setView({ kind: "alerts" })}
        />
        <div class="list">
          <div class="list-head">
            <span>Chats</span>
            {main ? (
              <button class="btn small" onClick={() => void newChat()}>
                <IconPlus /> New chat
              </button>
            ) : null}
          </div>
          {main ? botRow(main) : null}
          {chats.length ? (
            <>
              <div class="list-label">Earlier chats</div>
              {chats.slice(0, allChats ? chats.length : 6).map((c) => (
                <button class="row chat-row" key={c.id} onClick={() => void reopen(c.id)}>
                  <div class="meta">
                    <div class="top">
                      <span class="name">{c.title}</span>
                      <span class="time">{when(c.lastAt)}</span>
                    </div>
                  </div>
                  <span class="chev"><IconArrow /></span>
                </button>
              ))}
              {chats.length > 6 && !allChats ? (
                <button class="list-more" onClick={() => setAllChats(true)}>
                  Show all {chats.length} chats
                </button>
              ) : null}
            </>
          ) : null}
          {helperBots.length ? (
            <>
              <div class="list-label">Helpers at work</div>
              {helperBots.map((b) => botRow(b, `${b.helper!.job} · ${closesText(b.helper!)}`))}
            </>
          ) : null}
          <details class="other-bots">
            <summary class="list-label">Other bots{otherBots.length ? ` (${otherBots.length})` : ""}</summary>
            {otherBots.map((b) => botRow(b))}
            <div class="other-bots-foot">
              <button class="btn secondary small" onClick={() => setView({ kind: "edit", botId: null })}>
                <IconPlus /> New bot
              </button>
            </div>
          </details>
        </div>
        </div>
        <PrimaryNav route={view} go={goPrimary} badges={{ more: pendingReplies }} />
      </div>
      <div class="main">
        {view.kind === "chat" && current ? (
          <Chat
            bot={current}
            busy={Boolean(current.busy)}
            messages={msgs}
            tasks={tasks.filter((t) => t.botId === current.id)}
            cards={cards.filter((c) => c.botId === current.id)}
            onBack={goBack}
            onEdit={() => setView({ kind: "edit", botId: current.id })}
            refresh={() => void loadState()}
            voiceOk={voiceOk}
            remote={poll}
            openSettings={(tab) => setView({ kind: "settings", tab })}
            onCall={() => setView({ kind: "call", botId: current.id })}
            initial={initial?.botId === current.id ? initial : undefined}
            openBot={openBot}
            onNewChat={current.id === main?.id ? () => void newChat() : undefined}
          />
        ) : view.kind === "edit" ? (
          <BotEditor
            bot={view.botId ? bots.find((b) => b.id === view.botId) ?? null : null}
            onClose={(deleted) => {
              void loadState();
              if (deleted) setView({ kind: "list" });
              else goBack();
            }}
          />
        ) : view.kind === "call" ? (
          <CallScreen callId={view.callId} botId={view.botId} onEnd={() => endCall(view.botId)} />
        ) : view.kind === "replydesk" ? (
          <ReplyDesk focusId={view.id} onBack={goBack} openBot={openBot} />
        ) : view.kind === "alerts" ? (
          <Alerts onBack={goBack} openLink={(link) => (window as any).mausdroidLink(link)} openBot={(id) => setView({ kind: "chat", botId: id })} openSettings={() => setView({ kind: "settings", tab: "Routines & alerts" })} />
        ) : view.kind === "today" ? (
          <Today onBack={goBack} openTracker={() => setView({ kind: "payday" })} openArrange={() => setView({ kind: "arrange" })} openPlaces={() => setView({ kind: "places" })} openWeather={() => setView({ kind: "weather" })} openJourneys={() => setView({ kind: "journeys" })} openBriefing={() => setView({ kind: "briefing" })} openJourney={(key) => setView({ kind: "journey", key })} />
        ) : view.kind === "journeys" ? (
          <Journeys onBack={goBack} openJourney={(key) => setView({ kind: "journey", key })} openPlaces={() => setView({ kind: "places" })} />
        ) : view.kind === "journey" ? (
          <Journey journeyKey={view.key} onBack={goBack} />
        ) : view.kind === "places" ? (
          <Places onBack={goBack} openWeather={() => setView({ kind: "weather" })} />
        ) : view.kind === "indexers" ? (
          <Indexers onBack={goBack} />
        ) : view.kind === "weather" ? (
          <WeatherScreen onBack={goBack} openPlaces={() => setView({ kind: "places" })} />
        ) : view.kind === "arrange" ? (
          <ArrangeTime onBack={goBack} openSettings={() => setView({ kind: "settings", tab: "Connected apps" })} />
        ) : view.kind === "payday" ? (
          <PaydayTracker key={view.expenseId ?? "tracker"} onBack={goBack} expenseId={view.expenseId} />
        ) : view.kind === "resources" ? (
          <Resources onBack={goBack} />
        ) : view.kind === "improve" ? (
          <Improve onBack={goBack} openBot={(id) => setView({ kind: "chat", botId: id })} openJobs={(key) => setView({ kind: "jobs", focus: key })} focus={view.focus} />
        ) : view.kind === "goals" ? (
          <Goals onBack={goBack} openActivity={() => setView({ kind: "activity" })} openAutomations={() => setView({ kind: "automations" })} />
        ) : view.kind === "activity" ? (
          <ActivityLog onBack={goBack} />
        ) : view.kind === "automations" ? (
          <Automations onBack={goBack} openRoutines={() => setView({ kind: "settings", tab: "Routines & alerts" })} />
        ) : view.kind === "approvals" ? (
          <Approvals onBack={goBack} />
        ) : view.kind === "memory" ? (
          <MemoryScreen onBack={goBack} />
        ) : view.kind === "usage" ? (
          <Usage onBack={goBack} />
        ) : view.kind === "tasks" ? (
          <Tasks onBack={goBack} openChat={(id) => setView({ kind: "chat", botId: id })} openReply={(id) => setView({ kind: "replydesk", id })} />
        ) : view.kind === "jobs" ? (
          <Jobs onBack={goBack} openImprove={(id) => setView({ kind: "improve", focus: id })} focus={view.focus} />
        ) : view.kind === "briefing" ? (
          <Briefing initialId={view.id} audioId={view.audioId} onBack={goBack} openReply={(id) => setView({ kind: "replydesk", id })} openRoutines={() => setView({ kind: "settings", tab: "Routines & alerts" })} />
        ) : view.kind === "more" ? (
          <MoreScreen key={view.search ? "search" : "more"} ctx={navCtx} bots={bots} open={openFeature} openBot={(id) => setView({ kind: "chat", botId: id })} onBack={goBack} focusSearch={view.search} badges={{ tasks: tasksNeedYou, "reply-desk": pendingReplies, notifications: unreadAlerts, approvals: cards.length }} />
        ) : view.kind === "settings" ? (
          <Settings tab={view.tab} setTab={(tab) => replaceView({ kind: "settings", tab })} bots={bots} onBack={() => (goBack(), void loadState())} openMain={() => { const m = mainOf(bots); if (m) setView({ kind: "chat", botId: m.id }); }} />
        ) : (
          <div class="signpane">
            <div class="sign">
              <span class="sq">
                <IconBack />
              </span>
              <span>
                Choose a chat
                <small>Main, your earlier chats and what needs you are on the left.</small>
              </span>
            </div>
          </div>
        )}
        {TAB_HOMES.has(view.kind) ? <PrimaryNav route={view} go={goPrimary} badges={{ more: pendingReplies }} /> : null}
      </div>
      <ApprovalTray cards={cards} bots={bots} hideBotId={view.kind === "chat" ? view.botId : undefined} onDone={() => void loadState()} />
    </div>
  );
}

function Onboarding({ onDone }: { onDone: (chooseAi: boolean) => void }) {
  const [step, setStep] = useState(0);
  const steps = [
    {
      title: "Welcome to DanDroid",
      body: "Your own team of AI bots, running on this phone. They can research, use your apps, work in a background browser and alert you when something matters — and they ask before anything risky.",
    },
    {
      title: "1. Give your bots a brain",
      body: "Next you'll choose an AI. Free options: a Gemini key from aistudio.google.com, or OpenRouter's free models. You can also sign in with your ChatGPT subscription or connect to a model on your PC.",
    },
    {
      title: "2. Let them work in the background",
      body: "So tasks keep running while you use other apps or the screen is off, allow notifications, turn off battery restrictions and allow Autostart (HyperOS). You'll find these in Settings → Phone.",
    },
    { title: "Last step: choose an AI", body: "Your bots need an AI before they can answer. Settings → AI opens next: sign in with ChatGPT, or pick a free option. Extras like connected apps, the website and skills are in More." },
  ];
  const s = steps[step];
  return (
    <div class="center">
      <div class="box">
        <img class="hero-logo" src="icon.svg" alt="" />
        <div class="dots">
          {steps.map((_, i) => (
            <i class={i === step ? "on" : ""} />
          ))}
        </div>
        <h2>{s.title}</h2>
        <p class="muted">{s.body}</p>
        <div class="inline" style={{ justifyContent: "center" }}>
          {step === 2 ? (
            <>
              <button class="btn secondary" onClick={() => api("system/notifications", { body: {} }).catch(() => {})}>
                Notifications
              </button>
              <button class="btn secondary" onClick={() => api("system/battery", { body: {} }).catch(() => {})}>
                Battery
              </button>
              <button class="btn secondary" onClick={() => api("system/autostart", { body: {} }).catch(() => {})}>
                Autostart
              </button>
            </>
          ) : null}
          {step === steps.length - 1 ? (
            <button class="btn secondary" onClick={() => onDone(false)}>
              Later
            </button>
          ) : null}
          <button class="btn" onClick={() => (step < steps.length - 1 ? setStep(step + 1) : onDone(true))}>
            {step < steps.length - 1 ? "Next" : "Choose an AI"}
          </button>
        </div>
        {step === 1 ? <p class="muted" style={{ fontSize: 13 }}>Settings → AI opens after this tour.</p> : null}
      </div>
    </div>
  );
}

function RemoteGate() {
  const [stage, setStage] = useState<"loading" | "pair" | "password" | "in">("loading");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    (async () => {
      const hash = new URLSearchParams(location.hash.slice(1));
      const code = hash.get("pair");
      if (code) {
        try {
          await api("pair/redeem", { body: { code, name: deviceName() } });
          history.replaceState(null, "", location.pathname);
        } catch (e) {
          setErr((e as Error).message);
        }
      }
      const who = await api("whoami");
      setStage(who.auth === "owner" ? "in" : who.auth === "paired" ? "password" : "pair");
    })().catch((e) => (setErr(e.message), setStage("pair")));
  }, []);
  if (stage === "in") return <Home poll />;
  if (stage === "loading") return <div class="center">Connecting to your phone…</div>;
  return (
    <div class="center">
      <div class="box">
        <img class="hero-logo" src="icon.svg" alt="" />
        <h2>DanDroid</h2>
        {stage === "pair" ? (
          <p class="muted">Open DanDroid on your phone → Settings → Website &amp; devices → Show QR code, and scan it with this device.</p>
        ) : (
          <>
            <p class="muted">This device is linked. Enter your DanDroid password.</p>
            <input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} autofocus />
            <button
              class="btn"
              style={{ marginTop: 10, width: "100%" }}
              onClick={async () => {
                try {
                  await api("login", { body: { password: pw } });
                  setStage("in");
                } catch (e) {
                  setErr((e as Error).message);
                }
              }}
            >
              Sign in
            </button>
          </>
        )}
        {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
      </div>
    </div>
  );
}

function deviceName() {
  const ua = navigator.userAgent;
  const os = /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Linux/.test(ua) ? "Linux" : "Device";
  const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${br} on ${os}`;
}

function App() {
  const [mode, setMode] = useState<"local" | "remote" | null>(null);
  useEffect(() => {
    api("whoami")
      .then((w) => setMode(w.via === "local" && w.auth === "owner" ? "local" : "remote"))
      .catch(() => setMode("remote"));
  }, []);
  if (!mode) return <div class="center">Starting…</div>;
  return mode === "local" ? <Home poll={false} /> : <RemoteGate />;
}

render(<App />, document.getElementById("app")!);
