/**
 * The navigation registry: the single source of truth for every screen in DanDroid.
 *
 * Every feature registers here once: its ID, name, plain description, category, pictogram, route, search words,
 * parent (where it lives), deep link, visibility rule and whether it can be pinned. The bottom bar, the More
 * directory, universal search, deep links (notification taps, `settings:phone`, `feature:<id>`) and the "which tab
 * is lit" rule all read from this list, so a new screen added here appears everywhere automatically.
 *
 * Rules (NAVIGATION_RULES.md): at most five primary destinations, every listed feature within three taps of Home,
 * one canonical destination per feature, plain names. engine/test/navigation.test.mjs enforces them.
 *
 * This file is plain data and pure functions (no Preact), so tests can load it directly. Everything is
 * deterministic: no AI decides categories, routes or visibility.
 */

/** Every screen the app can show. `kind` is the screen; the other fields are what it opens on. */
export type Route =
  | { kind: "list" }
  | { kind: "more"; search?: boolean }
  | { kind: "chat"; botId: string }
  | { kind: "edit"; botId: string | null }
  | { kind: "settings"; tab: string }
  | { kind: "briefing"; id?: string; audioId?: string }
  | { kind: "improve"; focus?: string }
  | { kind: "jobs"; focus?: string }
  | { kind: "tasks" }
  | { kind: "call"; callId?: string; botId?: string }
  | { kind: "replydesk"; id?: string }
  | { kind: "resources" }
  | { kind: "alerts" }
  | { kind: "today" }
  | { kind: "payday"; expenseId?: string }
  | { kind: "arrange" }
  | { kind: "places" }
  | { kind: "indexers" }
  | { kind: "weather" }
  | { kind: "journeys" }
  | { kind: "journey"; key: string }
  | { kind: "goals" }
  | { kind: "activity" }
  | { kind: "automations" }
  | { kind: "approvals" }
  | { kind: "memory" }
  | { kind: "usage" };
export type RouteKind = Route["kind"];

/** Drawn pictograms (ui/src/icons.tsx). The component map lives in nav/components.tsx. */
export type IconKey =
  | "inbox" | "calendar" | "mic" | "link" | "more" | "bell" | "check" | "news" | "doc" | "arrow" | "ring" | "cloud"
  | "bot" | "plus" | "spark" | "clock" | "wrench" | "memory" | "chart" | "gear" | "globe" | "chat" | "search" | "droid" | "car";

/** Categories in the More directory, in this order. Plain names Dan would use. */
export const CATEGORIES = [
  { id: "needs-you", name: "Needs you" },
  { id: "day", name: "Your day" },
  { id: "money", name: "Money" },
  { id: "bots", name: "Bots and talking" },
  { id: "automations", name: "Automations" },
  { id: "saved", name: "Saved and memory" },
  { id: "settings", name: "Settings" },
] as const;
export type CategoryId = (typeof CATEGORIES)[number]["id"];

/** What a visibility rule can look at. Only facts, never an AI guess. */
export interface NavContext {
  flag: (name: string) => boolean;
  /** Opened from another device through the website link (no phone-only features). */
  remote: boolean;
}

export interface Feature {
  /** Unique, stable ID. Also the deep link `feature:<id>`. */
  id: string;
  name: string;
  description: string;
  category: CategoryId;
  subcategory?: string;
  icon: IconKey;
  /** The canonical screen. Null for screens that need something to open (a bot, a journey): reached from a parent. */
  route: Route | null;
  /** The screen kinds this feature owns (lights the right tab, finds the feature for the current screen). */
  owns: RouteKind[];
  /** Settings tab this feature is, when it's a settings page (route kind "settings"). */
  tab?: string;
  keywords: string[];
  /** Where it lives: a primary destination's ID, or another feature's. Primary destinations have none. */
  parent?: string;
  /** Position in the bottom bar (1–5) for primary destinations. */
  primary?: number;
  /** Short label for the bottom bar. */
  tabLabel?: string;
  /** Deep-link prefixes this feature answers (besides feature:<id>), e.g. "payday:" or "approvals". */
  links?: string[];
  /** Phone permissions or setup it needs, shown as a hint (it still opens without them). */
  needs?: string[];
  /** When it's offered. Absent: always. */
  visible?: (c: NavContext) => boolean;
  /** Shown in the More directory and search (false for screens that need a target, like one journey). */
  listed?: boolean;
  /** Can be pinned to the top of More. */
  pinnable?: boolean;
  /** Bots it belongs to (bot names), for the bot's own shortcuts. */
  bots?: string[];
}

/** Settings pages, in the order the Settings screen shows them (must match SETTINGS_TABS in settings.tsx). */
export const SETTINGS_PAGES: { tab: string; id: string; description: string; icon: IconKey; keywords: string[]; needs?: string[]; category?: CategoryId }[] = [
  { tab: "Overview", id: "settings-overview", description: "What DanDroid looks after for you, and the few things that need you", icon: "gear", keywords: ["settings", "overview", "preferences", "options", "change a setting"] },
  { tab: "AI", id: "settings-ai", description: "ChatGPT sign-in, backups, decisions and workflow review", icon: "spark", keywords: ["sign in", "login", "chatgpt", "model", "brain", "workflow review", "review", "decision", "decisions", "optional features", "switches", "options", "check-ins", "swipe", "save ai use"] },
  { tab: "AI brain", id: "settings-ai-brain", description: "Choose models and thinking effort for Smart bots", icon: "spark", keywords: ["model", "brain", "smart", "quick", "hard", "effort", "thinking"] },
  { tab: "Things I've learned", id: "settings-learned", description: "Review or turn off saved answers", icon: "spark", keywords: ["saved answers", "learned", "without AI", "AI calls saved"] },
  { tab: "Voice & assistant", id: "settings-voice", description: "Voices, speech, calls and the phone's assistant button", icon: "mic", keywords: ["voice", "speech", "speak", "listen", "assistant", "calls", "hands-free", "dictation", "words I use", "microphone"] },
  { tab: "Appearance", id: "settings-appearance", description: "Text size and light or dark", icon: "doc", keywords: ["text size", "bigger", "font", "zoom", "dark", "light", "theme", "look"] },
  { tab: "Connected apps", id: "settings-apps", description: "Google Calendar, Gmail and other apps your bots can use", icon: "link", keywords: ["calendar", "gmail", "google", "composio", "apps", "connect", "integrations"] },
  { tab: "Tools", id: "settings-tools", description: "What each bot is allowed to do", icon: "wrench", keywords: ["tools", "permissions", "allowed", "web", "browser"] },
  { tab: "Skills", id: "settings-skills", description: "Add skills to your bots", icon: "plus", keywords: ["skills", "marketplace", "install", "add"] },
  { tab: "Routines & alerts", id: "settings-routines", description: "Reminders and routines on a schedule, quiet hours and recent alerts", icon: "clock", keywords: ["reminder", "remind me", "routine", "schedule", "every day", "weekday", "repeat", "alarm", "quiet hours", "alerts", "new routine"], category: "automations" },
  { tab: "Phone", id: "settings-phone", description: "Notifications, battery, autostart and notification reading", icon: "droid", keywords: ["phone", "battery", "notifications", "autostart", "permissions", "background"], needs: ["Android app"] },
  { tab: "Website & devices", id: "settings-website", description: "Use DanDroid from a computer, QR pairing and linked devices", icon: "globe", keywords: ["website", "computer", "pc", "qr", "pair", "devices", "remote", "tailscale"] },
  { tab: "Memory", id: "settings-memory", description: "Playbook, what your bots know about you, and GitHub access", icon: "memory", keywords: ["memory", "playbook", "about me", "notes", "github"] },
];

export const FEATURES: Feature[] = [
  // ---- Primary destinations (the bottom bar). Never more than five; their order never changes. ----
  { id: "home", name: "Home", tabLabel: "Home", primary: 1, description: "What needs you, and your bots", category: "bots", icon: "inbox", route: { kind: "list" }, owns: ["list", "chat", "edit"], keywords: ["start", "bots", "chats", "main"], listed: false },
  { id: "today", name: "Today", tabLabel: "Today", primary: 2, description: "Your day: plans, bills, journeys and weather", category: "day", icon: "calendar", route: { kind: "today" }, owns: ["today"], keywords: ["day", "schedule", "plans", "agenda", "calendar"], listed: false },
  { id: "talk", name: "Talk", tabLabel: "Talk", primary: 3, description: "A hands-free call with your main bot", category: "bots", icon: "mic", route: { kind: "call" }, owns: ["call"], links: ["call:"], keywords: ["call", "voice", "hands-free", "speak", "phone call"], listed: false },
  { id: "saved", name: "Saved", tabLabel: "Saved", primary: 4, description: "Links and documents you've saved", category: "saved", icon: "link", route: { kind: "resources" }, owns: ["resources"], links: ["resources:"], keywords: ["saved", "links", "documents", "files", "bookmarks", "resources"], listed: false },
  { id: "more", name: "More", tabLabel: "More", primary: 5, description: "Search and every feature, by category", category: "settings", icon: "more", route: { kind: "more" }, owns: ["more"], keywords: ["menu", "all", "everything", "search", "find"], listed: false },

  // ---- Needs you ----
  { id: "notifications", name: "Notifications", description: "Alerts from your bots and routines", category: "needs-you", icon: "bell", route: { kind: "alerts" }, owns: ["alerts"], parent: "home", keywords: ["alerts", "notifications", "unread", "bell"], pinnable: true },
  { id: "tasks", name: "Tasks", description: "Your to-do list, with suggestions you can start", category: "needs-you", icon: "check", route: { kind: "tasks" }, owns: ["tasks"], parent: "home", links: ["tasks"], keywords: ["tasks", "to do", "todo", "to-do", "list", "remind", "chores", "jobs to do", "suggested"], pinnable: true },
  { id: "reply-desk", name: "Reply Desk", description: "Messages that may need a reply, with drafts", category: "needs-you", icon: "chat", route: { kind: "replydesk" }, owns: ["replydesk"], parent: "home", links: ["replydesk:"], keywords: ["reply", "messages", "email", "whatsapp", "drafts", "respond", "inbox"], pinnable: true, bots: ["Inbox"] },
  { id: "approvals", name: "Approvals", description: "Everything waiting for your OK", category: "needs-you", icon: "check", route: { kind: "approvals" }, owns: ["approvals"], parent: "home", links: ["approvals"], keywords: ["approve", "ok", "waiting", "consent", "permission"], pinnable: true, visible: (c) => c.flag("ui.nebula") },

  // ---- Your day ----
  { id: "briefing", name: "Morning Brief", description: "Today's briefing, to read or listen to", category: "day", icon: "news", route: { kind: "briefing" }, owns: ["briefing"], parent: "today", links: ["briefing:", "audio:"], keywords: ["brief", "briefing", "morning", "summary", "podcast", "audio", "listen"], pinnable: true },
  { id: "arrange", name: "Arrange a time", description: "Check calendars and suggest a time", category: "day", icon: "calendar", route: { kind: "arrange" }, owns: ["arrange"], parent: "today", keywords: ["meeting", "appointment", "book", "time", "clash", "calendar", "schedule"], pinnable: true },
  { id: "journeys", name: "Journeys", description: "Leave-by times, tolls and public transport", category: "day", icon: "car", route: { kind: "journeys" }, owns: ["journeys"], parent: "today", links: ["journey:"], keywords: ["drive", "traffic", "leave", "travel", "trip", "transport", "train", "bus", "toll", "commute"], pinnable: true },
  { id: "journey", name: "Journey", description: "One trip: when to leave and how", category: "day", icon: "car", route: null, owns: ["journey"], parent: "journeys", keywords: [], listed: false },
  { id: "places", name: "Places", description: "Where your calendar says you'll be", category: "day", icon: "ring", route: { kind: "places" }, owns: ["places"], parent: "today", links: ["places:"], keywords: ["places", "locations", "where", "venue", "address"], pinnable: true },
  { id: "weather", name: "Weather", description: "Warnings for places in your plans", category: "day", icon: "cloud", route: { kind: "weather" }, owns: ["weather"], parent: "today", links: ["weather:"], keywords: ["weather", "rain", "storm", "warning", "forecast"], pinnable: true },

  // ---- Money ----
  { id: "tracker", name: "Tracker", description: "Bills, payday and savings", category: "money", icon: "doc", route: { kind: "payday" }, owns: ["payday"], parent: "today", links: ["payday:"], keywords: ["money", "bills", "payday", "pay", "savings", "budget", "expenses", "spending", "frollo", "transactions"], pinnable: true },

  // ---- Bots and talking ----
  { id: "new-bot", name: "New bot", description: "Make a new bot with its own job", category: "bots", icon: "plus", route: { kind: "edit", botId: null }, owns: [], parent: "home", keywords: ["create bot", "add bot", "new assistant"], pinnable: true },

  // ---- Automations ----
  { id: "automations", name: "Automations", description: "What DanDroid does by itself, and suggestions", category: "automations", icon: "spark", route: { kind: "automations" }, owns: ["automations"], parent: "more", links: ["automations"], keywords: ["automatic", "check-ins", "guard rails", "suggested"], pinnable: true },
  { id: "goals", name: "Goals", description: "Describe a goal once; it becomes a workflow that runs by itself", category: "automations", icon: "spark", route: { kind: "goals" }, owns: ["goals"], parent: "more", links: ["goals:"], keywords: ["goals", "workflows", "when this happens", "trigger"], pinnable: true },
  { id: "activity", name: "What I did", description: "Everything DanDroid did, who started it, and how it went", category: "automations", icon: "clock", route: { kind: "activity" }, owns: ["activity"], parent: "goals", keywords: ["activity", "log", "history", "runs", "what did you do", "process log", "failures"] },
  { id: "jobs", name: "Work list", description: "Jobs your bots are working on, and repeating tasks", category: "automations", icon: "check", route: { kind: "jobs" }, owns: ["jobs"], parent: "more", links: ["jobs:"], keywords: ["jobs", "work list", "assign", "bot jobs", "repeating"], pinnable: true },
  { id: "improvements", name: "Improvements", description: "Ask for changes to DanDroid and follow them", category: "automations", icon: "wrench", route: { kind: "improve" }, owns: ["improve"], parent: "more", links: ["improve:"], keywords: ["improve", "feature request", "fix", "update", "change dandroid"], pinnable: true, bots: ["Improver"] },

  // ---- Saved and memory ----
  { id: "memory", name: "Memory", description: "What your bots remember, and how it's used", category: "saved", icon: "memory", route: { kind: "memory" }, owns: ["memory"], parent: "more", keywords: ["memory", "remember", "notes", "facts", "loose ends"], pinnable: true, visible: (c) => c.flag("ui.nebula") },
  { id: "indexers", name: "Indexers", description: "Torznab feeds and Prowlarr", category: "saved", icon: "globe", route: { kind: "indexers" }, owns: ["indexers"], parent: "more", links: ["indexers:"], keywords: ["indexers", "indexer", "torznab", "prowlarr", "torrent", "trackers", "feeds"], pinnable: true },
  { id: "usage", name: "Usage", description: "AI use and limits", category: "saved", icon: "chart", route: { kind: "usage" }, owns: ["usage"], parent: "more", keywords: ["usage", "tokens", "limits", "cost", "credits"], pinnable: true, visible: (c) => c.flag("ui.nebula") },

  // ---- Settings (one entry per settings page) ----
  ...SETTINGS_PAGES.map((p): Feature => ({ id: p.id, name: p.tab === "Memory" ? "Memory settings" : p.tab === "Overview" ? "Settings" : p.tab, description: p.description, category: p.category ?? "settings", icon: p.icon, route: { kind: "settings", tab: p.tab }, owns: [], tab: p.tab, parent: "more", keywords: ["settings", ...p.keywords], needs: p.needs, pinnable: true })),
];

const byId = new Map(FEATURES.map((f) => [f.id, f]));
export const feature = (id: string) => byId.get(id);

/** The bottom bar, in its fixed order. */
export const PRIMARY = FEATURES.filter((f) => f.primary).sort((a, b) => a.primary! - b.primary!);

/** The feature a screen belongs to (settings pages by tab). */
export function featureFor(r: Route): Feature | undefined {
  if (r.kind === "settings") return FEATURES.find((f) => f.tab === r.tab) ?? feature("settings-ai");
  return FEATURES.find((f) => f.owns.includes(r.kind));
}

/** The bottom-bar destination that stays lit for a screen: follow parents up to a primary destination. */
export function primaryFor(r: Route): Feature {
  let f = featureFor(r);
  for (let i = 0; f && !f.primary && i < 10; i++) f = f.parent ? feature(f.parent) : undefined;
  return f ?? PRIMARY[0];
}

/** Taps from Home to reach a feature: a primary destination is 1, each level below adds 1. */
export function taps(f: Feature): number {
  let n = 1;
  for (let cur = f, i = 0; !cur.primary && cur.parent && i < 10; i++) (cur = feature(cur.parent)!), n++;
  return n;
}

export const settingsSlug = (tab: string) => tab.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Deep links → screens. Handles every link the engine and Android app send (notification taps), plus
 * `feature:<id>` for any registered feature and `settings:<page>` (e.g. settings:phone). Unknown: null.
 */
export function parseLink(link: string): Route | null {
  const arg = (p: string) => link.slice(p.length) || undefined;
  if (link.startsWith("feature:")) return feature(link.slice(8))?.route ?? null;
  if (link.startsWith("settings:")) {
    const want = link.slice(9);
    return { kind: "settings", tab: SETTINGS_PAGES.find((p) => settingsSlug(p.tab) === want || p.id === want)?.tab ?? "Overview" };
  }
  if (link.startsWith("briefing:")) return { kind: "briefing", id: arg("briefing:") };
  if (link.startsWith("audio:")) return { kind: "briefing", audioId: arg("audio:") };
  if (link.startsWith("call:")) return { kind: "call", callId: arg("call:") };
  if (link.startsWith("improve:")) return { kind: "improve" };
  if (link.startsWith("jobs:")) return { kind: "jobs" };
  if (link.startsWith("replydesk:")) return { kind: "replydesk", id: arg("replydesk:") };
  if (link.startsWith("payday:")) return { kind: "payday", expenseId: arg("payday:") };
  if (link.startsWith("weather:")) return { kind: "weather" };
  if (link.startsWith("places:")) return { kind: "places" };
  if (link.startsWith("indexers:")) return { kind: "indexers" };
  if (link.startsWith("journey:")) return link.length > 8 ? { kind: "journey", key: link.slice(8) } : { kind: "journeys" };
  if (link.startsWith("resources:")) return { kind: "resources" };
  if (link.startsWith("goals:")) return { kind: "goals" };
  if (link.startsWith("automations")) return { kind: "automations" };
  if (link.startsWith("approvals")) return { kind: "approvals" };
  if (link === "tasks" || link.startsWith("tasks:")) return { kind: "tasks" };
  return null;
}

/** Features offered right now (visibility rules), in directory order. */
export const offered = (c: NavContext) => FEATURES.filter((f) => !f.visible || f.visible(c));

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Search registered features by name, description and keywords. Deterministic scoring: name start > name word >
 * keyword > description. Every word typed must match somewhere.
 */
export function searchFeatures(q: string, c: NavContext): Feature[] {
  const words = norm(q).split(" ").filter(Boolean);
  if (!words.length) return [];
  const scored: [number, Feature][] = [];
  for (const f of offered(c)) {
    if (f.listed === false || !f.route) continue;
    const name = norm(f.name), keys = f.keywords.map(norm), desc = norm(f.description);
    let score = 0;
    for (const w of words) {
      const s = name.startsWith(w) ? 8 : name.split(" ").some((x) => x.startsWith(w)) ? 6 : keys.some((k) => k.startsWith(w) || k.split(" ").some((x) => x.startsWith(w))) ? 4 : desc.includes(w) ? 2 : 0;
      if (!s) {
        score = 0;
        break;
      }
      score += s;
    }
    if (score) scored.push([score, f]);
  }
  return scored.sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name)).map(([, f]) => f);
}

/** The More directory: listed, offered features grouped by category, in category then registry order. */
export function directory(c: NavContext): { id: CategoryId; name: string; items: Feature[] }[] {
  const list = offered(c).filter((f) => f.listed !== false && f.route);
  return CATEGORIES.map((cat) => ({ id: cat.id, name: cat.name, items: list.filter((f) => f.category === cat.id) })).filter((g) => g.items.length);
}
