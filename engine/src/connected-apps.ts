import { usesThisWeek, type Use } from "./app-uses.ts";
import { getBot } from "./bots.ts";
import * as calendar from "./calendar.ts";
import { listConnections, removeConnection } from "./composio.ts";
import { emit } from "./events.ts";
import * as prowlarr from "./prowlarr.ts";
import { getSecret } from "./secrets.ts";
import { errorText } from "./util.ts";

/** One list of the apps DanDroid can reach: the accounts, what each was used for this week, and Disconnect. */
interface Account { id: string; label: string; status: "connected" | "needs sign-in" | "sign-in not finished"; stops: string[] }
export interface ConnectedApp {
  app: string;
  name: string;
  accounts: Account[];
  /** Plain words and a count, most used first. */
  used: { what: string; times: number }[];
  failed: number;
  by: string[];
  last?: string;
}

const NAMES: Record<string, string> = {
  gmail: "Gmail", googlecalendar: "Google Calendar", googledrive: "Google Drive", googledocs: "Google Docs", googlesheets: "Google Sheets",
  googleslides: "Google Slides", googletasks: "Google Tasks", googlephotos: "Google Photos", google_maps: "Google Maps", youtube: "YouTube",
  onedrive: "OneDrive", one_drive: "OneDrive", github: "GitHub", linkedin: "LinkedIn", ebay: "eBay", whatsapp: "WhatsApp", prowlarr: "Prowlarr",
  composio: "Composio workbench",
};
const nameOf = (app: string) => NAMES[app] ?? app.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
const THINGS: Record<string, string> = {
  gmail: "emails", outlook: "emails or events", googlecalendar: "events", googledrive: "files", one_drive: "files", onedrive: "files", dropbox: "files",
  googledocs: "documents", googlesheets: "spreadsheets", googleslides: "slides", googletasks: "tasks", prowlarr: "search sources", notion: "pages", slack: "messages",
};

/** An action's name in plain words ("GMAIL_FETCH_EMAILS" → "Read emails"). Only ever from the name, never the content. */
export function inWords(slug: string, app: string): string {
  if (app === "composio") return "Ran code in Composio's cloud (it can use any connected app)";
  const words = slug.slice(app.length + 1).split("_");
  const has = (...w: string[]) => w.some((x) => words.includes(x));
  const things = THINGS[app] ?? "things";
  if (has("LABEL", "LABELS", "MARK", "ARCHIVE", "STAR")) return `Changed ${things}`;
  if (has("DELETE", "REMOVE", "TRASH", "EMPTY")) return `Deleted ${things}`;
  if (has("SEND", "REPLY", "FORWARD", "POST", "PUBLISH")) return has("LIST", "GET", "FETCH") ? `Read ${things}` : `Sent ${things}`;
  if (has("DRAFT")) return `Drafted ${things}`;
  if (has("CREATE", "ADD", "INSERT", "UPLOAD")) return `Added ${things}`;
  if (has("UPDATE", "PATCH", "MODIFY", "EDIT", "MOVE", "RENAME", "PUT", "SET", "WRITE", "SHARE", "BATCHUPDATE", "APPEND", "CHANGE", "ACCEPT", "DECLINE", "CANCEL", "COMMENT", "INVITE", "EXECUTE", "RUN", "SUBMIT")) return `Changed ${things}`;
  return `Read ${things}`;
}

/** Which app an action belongs to: the longest connected app its name starts with, else the first word. */
function appOf(slug: string, known: string[]) {
  const s = slug.toLowerCase();
  return known.filter((k) => s.startsWith(`${k}_`)).sort((a, b) => b.length - a.length)[0] ?? Object.keys(NAMES).find((k) => k.includes("_") && s.startsWith(`${k}_`)) ?? s.split("_")[0];
}

/** What he loses, so the question before disconnecting is a real one. */
function stops(app: string, id: string): string[] {
  const dest = calendar.getDestination();
  return [
    `Your bots can't use this ${nameOf(app)} account until you sign in again.`,
    ...(app === "gmail" ? ["Reply Desk, check-ins and Payday stop getting its email."] : []),
    ...(app === "googlecalendar" ? ["Its events leave your brief, plans and reminders."] : []),
    ...(dest?.accountId === id ? [`DanDroid saves new events in “${dest.name}” on this account, so you'd need to choose another calendar.`] : []),
  ];
}

export async function connectedApps(): Promise<{ composio: boolean; problem?: string; apps: ConnectedApp[]; earlier: ConnectedApp[] }> {
  const composio = Boolean(getSecret("composio"));
  let problem: string | undefined;
  let conns: { id: string; toolkit?: string; status?: string; alias?: string | null }[] = [];
  try {
    conns = await listConnections();
  } catch (e) {
    problem = `Couldn't check your accounts just now: ${errorText(e)}`;
  }
  const byApp = new Map<string, Account[]>();
  for (const c of conns) {
    if (!c.toolkit || !c.id) continue;
    const list = byApp.get(c.toolkit) ?? [];
    const status = c.status === "ACTIVE" ? "connected" : /INITI|PENDING/.test(c.status ?? "") ? "sign-in not finished" : "needs sign-in";
    byApp.set(c.toolkit, [...list, { id: c.id, label: c.alias || `Account ${list.length + 1}`, status, stops: stops(c.toolkit, c.id) }]);
  }
  const p = prowlarr.connection();
  // The one DanDroid runs itself on the phone is a feature with its own switch, not an app he connected.
  if (p.mode === "remote" && p.hasKey) byApp.set("prowlarr", [{ id: "prowlarr", label: "On your own network", status: "connected", stops: ["DanDroid can't look up or change Prowlarr's search sources. Sources you saved to your own list stay."] }]);

  const known = [...byApp.keys()];
  const uses = new Map<string, [string, Use][]>();
  for (const [slug, u] of Object.entries(usesThisWeek())) {
    const app = appOf(slug, known);
    uses.set(app, [...(uses.get(app) ?? []), [slug, u]]);
  }
  const view = (app: string): ConnectedApp => {
    const times = new Map<string, number>();
    let failed = 0, last = "";
    const by = new Set<string>();
    for (const [slug, u] of uses.get(app) ?? []) {
      if (u.ok) times.set(inWords(slug, app), (times.get(inWords(slug, app)) ?? 0) + u.ok);
      failed += u.failed;
      if (u.last > last) last = u.last;
      for (const b of u.by) by.add(b ? getBot(b)?.name ?? "a bot you removed" : "DanDroid itself");
    }
    return { app, name: nameOf(app), accounts: byApp.get(app) ?? [], used: [...times].map(([what, n]) => ({ what, times: n })).sort((a, b) => b.times - a.times), failed, by: [...by], ...(last ? { last } : {}) };
  };
  const sort = (l: ConnectedApp[]) => l.sort((a, b) => a.name.localeCompare(b.name));
  return { composio, ...(problem ? { problem } : {}), apps: sort(known.map(view)), earlier: sort([...uses.keys()].filter((k) => !byApp.has(k)).map(view)) };
}

/** One account by its id, for the approval card. */
export async function accountById(id: string) {
  const list = await connectedApps();
  for (const app of list.apps) {
    const account = app.accounts.find((a) => a.id === id);
    if (account) return { app, account };
  }
  throw new Error(list.problem ?? "That account isn't connected.");
}

/** He said yes: signs DanDroid out of one account, and checks it's gone. */
export async function disconnectApp(id: string) {
  const { app, account } = await accountById(id);
  if (id === "prowlarr") await prowlarr.disconnect();
  else {
    await removeConnection(id);
    if ((await listConnections()).some((c: { id: string; status?: string }) => c.id === id && c.status === "ACTIVE")) throw new Error(`${app.name} still says it's connected. Try again.`);
    calendar.forgetAccount(id);
  }
  emit("apps.changed", {});
  return `${app.name} (${account.label}) is disconnected.`;
}
