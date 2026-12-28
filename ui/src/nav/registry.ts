/**
 * The navigation registry: the single source of truth for every screen in DanDroid.
 *
 * Every feature registers here once: its ID, name, plain description, category, pictogram, route, search words,
 * parent (where it lives), deep link, visibility rule and whether it can be a shortcut. The bottom bar, the Yours
 * page, the Settings page, universal search, deep links (notification taps, `settings:phone`, `feature:<id>`) and the "which tab
 * is lit" rule all read from this list, so a new screen added here appears everywhere automatically.
 *
 * Rules (NAVIGATION_RULES.md): three primary destinations, one Settings page, every listed feature within three taps,
 * one canonical destination per feature, plain names. engine/test/navigation.test.mjs enforces them.
 *
 * This file is plain data and pure functions (no Preact), so tests can load it directly. Everything is
 * deterministic: no AI decides categories, routes or visibility.
 */

/** Every screen the app can show. `kind` is the screen; the other fields are what it opens on. */
export type Route =
  | { kind: "list" }
  | { kind: "chats" }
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
  | { kind: "details" }
  | { kind: "usage" }
  | { kind: "hub" }
  | { kind: "library" };
export type RouteKind = Route["kind"];

/** Drawn pictograms (ui/src/icons.tsx). The component map lives in nav/components.tsx. */
export type IconKey =
  | "inbox" | "calendar" | "mic" | "link" | "more" | "bell" | "check" | "news" | "doc" | "arrow" | "ring" | "cloud"
  | "bot" | "plus" | "spark" | "clock" | "wrench" | "memory" | "chart" | "gear" | "globe" | "chat" | "search" | "droid" | "car" | "tasks" | "cards" | "coin" | "mail" | "grid";

/** The groups on Yours, in display order. Settings aren't here: they have one page of their own (SETTINGS_GROUPS). */
export const CATEGORIES = [
  { id: "day", name: "Your day" },
  { id: "money", name: "Money" },
  { id: "saved", name: "Saved and memory" },
  { id: "automations", name: "Goals and routines" },
] as const;
export type CategoryId = (typeof CATEGORIES)[number]["id"] | "bots" | "needs-you" | "settings";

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
  /** Position in the bottom bar (1–3) for primary destinations. */
  primary?: number;
  /** Short label for the bottom bar. */
  tabLabel?: string;
  /** Deep-link prefixes this feature answers (besides feature:<id>), e.g. "payday:" or "approvals". */
  links?: string[];
  /** Phone permissions or setup it needs, shown as a hint (it still opens without them). */
  needs?: string[];
  /** When it's offered. Absent: always. */
  visible?: (c: NavContext) => boolean;
  /** Shown in its parent and search (false for screens that need a target, like one journey). */
  listed?: boolean;
  /** Can be a shortcut at the top of Yours. */
  pinnable?: boolean;
  /** Bots it belongs to (bot names), for the bot's own shortcuts. */
  bots?: string[];
}

/** Settings pages, in the order the Settings screen shows them (must match SETTINGS_TABS in settings.tsx). */
export const SETTINGS_PAGES: { tab: string; id: string; description: string; icon: IconKey; keywords: string[]; needs?: string[]; category?: CategoryId }[] = [
  { tab: "Overview", id: "settings-overview", description: "Everything you can change, on one page", icon: "gear", keywords: ["What DanDroid looks after for you", "settings", "overview", "preferences", "options", "change a setting"] },
  { tab: "AI", id: "settings-ai", description: "Sign-in and options", icon: "spark", keywords: ["ChatGPT sign-in, backups, decisions and workflow review", "sign in", "login", "chatgpt", "model", "brain", "workflow review", "review", "decision", "decisions", "optional features", "switches", "options", "check-ins", "swipe", "save ai use"] },
  { tab: "AI brain", id: "settings-ai-brain", description: "Thinking and models", icon: "spark", keywords: ["Choose models and thinking effort for Smart bots", "model", "brain", "smart", "quick", "hard", "effort", "thinking"] },
  { tab: "Things I've learned", id: "settings-learned", category: "saved", description: "Review or turn off saved answers", icon: "spark", keywords: ["saved answers", "learned", "without AI", "AI calls saved"] },
  { tab: "Voice & assistant", id: "settings-voice", description: "Speech and calls", icon: "mic", keywords: ["Voices, speech, calls and the phone's assistant button", "voice", "speech", "speak", "listen", "assistant", "calls", "hands-free", "dictation", "words I use", "microphone"] },
  { tab: "Appearance", id: "settings-appearance", description: "Text size and theme", icon: "doc", keywords: ["Text size and light or dark", "text size", "bigger", "font", "zoom", "dark", "light", "theme", "look"] },
  { tab: "Connected apps", id: "settings-apps", description: "Calendar and mail", icon: "link", keywords: ["Google Calendar, Gmail and other apps your bots can use", "calendar", "gmail", "google", "composio", "apps", "connect", "integrations"] },
  { tab: "Tools", id: "settings-tools", description: "Bot permissions", icon: "wrench", keywords: ["What each bot is allowed to do", "tools", "permissions", "allowed", "web", "browser"] },
  { tab: "Skills", id: "settings-skills", description: "Add bot skills", icon: "plus", keywords: ["Add skills to your bots", "skills", "marketplace", "install", "add"] },
  { tab: "Routines & alerts", id: "settings-routines", description: "Reminders and routines on a schedule, quiet hours and recent alerts", icon: "clock", keywords: ["reminder", "remind me", "routine", "schedule", "every day", "weekday", "repeat", "alarm", "quiet hours", "alerts", "new routine"], category: "automations" },
  { tab: "Phone", id: "settings-phone", description: "Phone permissions", icon: "droid", keywords: ["Notifications, battery, autostart and notification reading", "phone", "battery", "notifications", "autostart", "permissions", "background"], needs: ["Android app"] },
  { tab: "Website & devices", id: "settings-website", description: "Link a computer", icon: "globe", keywords: ["Use DanDroid from a computer, QR pairing and linked devices", "website", "computer", "pc", "qr", "pair", "devices", "remote", "tailscale"] },
  { tab: "Memory", id: "settings-memory", description: "Playbook and access", icon: "memory", keywords: ["Playbook, what your bots know about you, and GitHub access", "memory", "playbook", "about me", "notes", "github"] },
];

/** Settings pages opened from Apps and skills. */
const HUB_TABS = ["Connected apps", "Skills", "Tools"];

export const FEATURES: Feature[] = [
  { id: "home", name: "Chat", tabLabel: "Chat", primary: 1, description: "Main, earlier chats and your bots", category: "bots", icon: "chat", route: { kind: "list" }, owns: ["list", "chats", "chat", "edit"], keywords: ["start", "bots", "chats", "main"], listed: false },
  { id: "tasks", name: "Tasks", tabLabel: "Tasks", primary: 2, description: "What needs you, what's under way and your to-do list", category: "needs-you", icon: "tasks", route: { kind: "tasks" }, owns: ["tasks"], links: ["tasks"], keywords: ["for you", "waiting", "needs you", "to do", "todo", "to-do", "list", "remind", "chores", "jobs to do", "suggested", "heads-up"] },
  { id: "more", name: "Yours", tabLabel: "Yours", primary: 3, description: "Your day, money, saved things and routines", category: "day", icon: "cards", route: { kind: "more" }, owns: ["more"], keywords: ["menu", "all", "everything", "search", "find"], listed: false },

  { id: "talk", name: "Talk", description: "A hands-free call with your main bot", category: "bots", parent: "home", icon: "mic", route: { kind: "call" }, owns: ["call"], links: ["call:"], keywords: ["call", "voice", "hands-free", "speak", "phone call"] },
  { id: "new-bot", name: "New bot", description: "Make a new bot with its own job", category: "bots", parent: "home", icon: "plus", route: { kind: "edit", botId: null }, owns: [], keywords: ["create bot", "add bot", "new assistant"] },

  { id: "hub", name: "Apps and skills", description: "What DanDroid can reach and what it knows how to do", category: "settings", parent: "home", icon: "grid", route: { kind: "hub" }, owns: ["hub"], keywords: ["plugins", "plugin", "extensions", "add-ons", "marketplace", "catalogue"], pinnable: true },

  { id: "notifications", name: "Notifications", description: "Alerts from your bots and routines", category: "needs-you", parent: "tasks", icon: "bell", route: { kind: "alerts" }, owns: ["alerts"], keywords: ["alerts", "notifications", "unread", "bell"], pinnable: true },
  { id: "reply-desk", name: "Reply Desk", description: "Messages that may need a reply, with drafts", category: "needs-you", parent: "tasks", icon: "mail", route: { kind: "replydesk" }, owns: ["replydesk"], links: ["replydesk:"], keywords: ["reply", "messages", "email", "whatsapp", "drafts", "respond", "inbox"], pinnable: true, bots: ["Inbox"] },
  { id: "approvals", name: "Approvals", description: "Everything waiting for your OK", category: "needs-you", parent: "tasks", icon: "check", route: { kind: "approvals" }, owns: ["approvals"], links: ["approvals"], keywords: ["approve", "ok", "waiting", "consent", "permission"], pinnable: true, visible: (c) => c.flag("ui.nebula") },

  { id: "today", name: "Today", description: "Your day: plans, bills, journeys and weather", category: "day", parent: "more", icon: "calendar", route: { kind: "today" }, owns: ["today"], keywords: ["day", "schedule", "plans", "agenda", "calendar"], pinnable: true },
  { id: "briefing", name: "Morning Brief", description: "Today's briefing, to read or listen to", category: "day", parent: "more", icon: "news", route: { kind: "briefing" }, owns: ["briefing"], links: ["briefing:", "audio:"], keywords: ["brief", "briefing", "morning", "summary", "podcast", "audio", "listen"], pinnable: true },

  { id: "goals", name: "Goals", description: "What you want to achieve, your plans and progress", category: "automations", parent: "more", icon: "spark", route: { kind: "goals" }, owns: ["goals"], links: ["goals:"], keywords: ["goals", "plans", "progress", "habits", "workflows", "when this happens", "trigger"], pinnable: true },
  { id: "automations", name: "Automations", description: "What DanDroid does by itself, and suggestions", category: "automations", parent: "more", icon: "spark", route: { kind: "automations" }, owns: ["automations"], links: ["automations"], keywords: ["automatic", "check-ins", "guard rails", "suggested"], pinnable: true },
  { id: "jobs", name: "Ongoing jobs", description: "Jobs your bots are working on, and repeating tasks", category: "automations", parent: "more", icon: "check", route: { kind: "jobs" }, owns: ["jobs"], links: ["jobs:"], keywords: ["jobs", "work list", "assign", "bot jobs", "repeating"], pinnable: true },
  { id: "activity", name: "What I did", description: "Everything DanDroid did, who started it, and how it went", category: "automations", parent: "more", icon: "clock", route: { kind: "activity" }, owns: ["activity"], keywords: ["activity", "log", "history", "runs", "what did you do", "process log", "failures"] },

  { id: "saved", name: "Saved", description: "Links and documents you've saved", category: "saved", parent: "more", icon: "link", route: { kind: "resources" }, owns: ["resources"], links: ["resources:"], keywords: ["saved", "links", "documents", "files", "bookmarks", "resources"], pinnable: true },
  { id: "memory", name: "Memory", description: "What your bots remember, and where it came from", category: "saved", parent: "more", icon: "memory", route: { kind: "memory" }, owns: ["memory"], keywords: ["memory", "remember", "notes", "facts", "loose ends"], pinnable: true },

  { id: "library", name: "Things to ask", description: "A big list of jobs DanDroid can do, ready to run", category: "saved", parent: "more", icon: "search", route: { kind: "library" }, owns: ["library"], keywords: ["ideas", "jobs", "examples", "calculator", "what can you do", "help"], pinnable: true },

  { id: "details", name: "My details", description: "Your name, address and car, for filling in forms", category: "settings", parent: "settings-overview", icon: "memory", route: { kind: "details" }, owns: ["details"], links: ["details:"], keywords: ["details", "form", "forms", "fill in", "autofill", "name", "address", "phone number", "number plate", "date of birth"], pinnable: true },

  { id: "tracker", name: "Tracker", description: "Bills, payday and savings", category: "money", parent: "more", icon: "coin", route: { kind: "payday" }, owns: ["payday"], links: ["payday:"], keywords: ["money", "bills", "payday", "pay", "savings", "budget", "expenses", "spending", "frollo", "transactions"], pinnable: true },
  { id: "journeys", name: "Journeys", description: "Leave-by times, tolls and public transport", category: "day", parent: "more", icon: "car", route: { kind: "journeys" }, owns: ["journeys"], links: ["journey:"], keywords: ["drive", "traffic", "leave", "travel", "trip", "transport", "train", "bus", "toll", "commute"], pinnable: true },
  { id: "journey", name: "Journey", description: "One trip: when to leave and how", category: "day", parent: "journeys", icon: "car", route: null, owns: ["journey"], keywords: [], listed: false },
  { id: "weather", name: "Weather", description: "Warnings for places in your plans", category: "day", parent: "more", icon: "cloud", route: { kind: "weather" }, owns: ["weather"], links: ["weather:"], keywords: ["weather", "rain", "storm", "warning", "forecast"], pinnable: true },
  { id: "places", name: "Places", description: "Where your calendar says you'll be", category: "day", parent: "more", icon: "ring", route: { kind: "places" }, owns: ["places"], links: ["places:"], keywords: ["places", "locations", "where", "venue", "address"], pinnable: true },
  { id: "arrange", name: "Arrange a time", description: "Check calendars and suggest a time", category: "day", parent: "more", icon: "calendar", route: { kind: "arrange" }, owns: ["arrange"], keywords: ["meeting", "appointment", "book", "time", "clash", "calendar", "schedule"], pinnable: true },

  { id: "usage", name: "Usage", description: "AI use and limits", category: "settings", parent: "settings-overview", icon: "chart", route: { kind: "usage" }, owns: ["usage"], keywords: ["AI use and limits", "usage", "tokens", "limits", "cost", "credits"], pinnable: true, visible: (c) => c.flag("ui.nebula") },
  { id: "indexers", name: "Indexers", description: "Search sources", category: "settings", parent: "settings-overview", icon: "globe", route: { kind: "indexers" }, owns: ["indexers"], links: ["indexers:"], keywords: ["Torznab feeds and Prowlarr", "indexers", "indexer", "torznab", "prowlarr", "torrent", "trackers", "feeds"], pinnable: true },
  { id: "improvements", name: "Improvements", description: "Request changes", category: "settings", parent: "settings-overview", icon: "wrench", route: { kind: "improve" }, owns: ["improve"], links: ["improve:"], keywords: ["Ask for changes to DanDroid and follow them", "improve", "feature request", "fix", "update", "change dandroid"], pinnable: true, bots: ["Improver"] },
  // ---- Settings (one entry per settings page) ----
  ...SETTINGS_PAGES.map((p): Feature => ({ id: p.id, name: p.tab === "Memory" ? "Memory settings" : p.tab === "Overview" ? "Settings" : p.tab, description: p.description, category: p.category ?? "settings", icon: p.icon, route: { kind: "settings", tab: p.tab }, owns: [], tab: p.tab, parent: p.tab === "Overview" ? "home" : p.category ? "more" : HUB_TABS.includes(p.tab) ? "hub" : "settings-overview", keywords: ["settings", ...p.keywords], needs: p.needs, pinnable: Boolean(p.category) })),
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

/** Screens opened on the way from Chat: a tab, then its row (Settings: the gear, then its row). */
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
  if (link === "feature:for-you") return { kind: "tasks" }; // its old name, in links saved before engine 0.18.15
  if (link.startsWith("feature:")) return feature(link.slice(8))?.route ?? null;
  if (link.startsWith("settings:")) {
    const want = link.slice(9);
    return { kind: "settings", tab: SETTINGS_PAGES.find((p) => settingsSlug(p.tab) === want || p.id === want)?.tab ?? "Overview" };
  }
  if (link.startsWith("briefing:")) return { kind: "briefing", id: arg("briefing:") };
  if (link.startsWith("audio:")) return { kind: "briefing", audioId: arg("audio:") };
  if (link.startsWith("call:")) return { kind: "call", callId: arg("call:") };
  if (link.startsWith("improve:")) return { kind: "improve" };
  if (link.startsWith("offers:")) return { kind: "tasks" };
  if (link.startsWith("jobs:")) return { kind: "jobs" };
  if (link.startsWith("replydesk:")) return { kind: "replydesk", id: arg("replydesk:") };
  if (link.startsWith("payday:")) return { kind: "payday", expenseId: arg("payday:") };
  if (link.startsWith("weather:")) return { kind: "weather" };
  if (link.startsWith("places:")) return { kind: "places" };
  if (link.startsWith("indexers:")) return { kind: "indexers" };
  if (link.startsWith("journey:")) return link.length > 8 ? { kind: "journey", key: link.slice(8) } : { kind: "journeys" };
  if (link.startsWith("resources:")) return { kind: "resources" };
  if (link.startsWith("details:")) return { kind: "details" };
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

/** Screens that belong to Tasks. */
export const taskItems = (c: NavContext) => offered(c).filter((f) => f.parent === "tasks");

/** Yours: every group with its features, in registry order. */
export function directory(c: NavContext) {
  const list = offered(c).filter((f) => f.parent === "more" && f.listed !== false && f.route);
  return CATEGORIES.map((cat) => ({ ...cat, items: list.filter((f) => f.category === cat.id) })).filter((g) => g.items.length);
}

/** The one Settings page: every settings screen in exactly one group. */
export const SETTINGS_GROUPS: { name: string; ids: string[] }[] = [
  { name: "Set up", ids: ["settings-ai", "hub", "settings-phone", "details"] },
  { name: "Look and voice", ids: ["settings-appearance", "settings-voice"] },
  { name: "Your bots", ids: ["settings-ai-brain", "settings-memory"] },
  { name: "DanDroid itself", ids: ["settings-website", "usage", "improvements", "indexers"] },
];
export function settingsDirectory(c: NavContext) {
  const on = new Set(offered(c).map((f) => f.id));
  return SETTINGS_GROUPS.map((g) => ({ name: g.name, items: g.ids.filter((id) => on.has(id)).map((id) => feature(id)!) }));
}

/** The cards at the top of Yours until some are chosen. */
export const SHORTCUTS = ["today", "briefing", "tracker", "journeys"];

export function waitingCount(cards: number, pendingReplies: number, tasksNeedYou: number) {
  return cards + pendingReplies + tasksNeedYou;
}
