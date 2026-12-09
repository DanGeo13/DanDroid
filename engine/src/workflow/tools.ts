import { collection } from "../store.ts";
import { notifyUser as sendAlert } from "../notify.ts";
import { clip, id, now } from "../util.ts";
import { addFact, listFacts, search } from "./facts.ts";
import { checkLoginUrl, checkSignedIn, readSignedInPage, showSignIn } from "./browserLogin.ts";
import { PERMISSIONS } from "./permissions.ts";

/**
 * THE ALLOW-LIST. Workflows (and the AI that authors them) can use these tools and nothing else:
 * no fetch, no files, no eval, no arbitrary code. Each tool is a plain function; most need no AI.
 * A tool that doesn't exist goes to the "Proposed tools" queue for the person to approve; it is never
 * created automatically.
 */

export interface ToolCtx {
  workflowId: string;
  runId: string;
  trigger: Record<string, unknown>;
}

/** A tool can pause its step to wait for the person (e.g. "Tap Signed in when you've finished"). */
export interface Pause {
  __pause: { title: string; detail: string; options: string[] };
}
export const isPause = (v: unknown): v is Pause => Boolean(v && typeof v === "object" && "__pause" in (v as any));

type InputType = "string" | "number" | "boolean" | "object" | "array";
export interface ToolDef {
  name: string;
  description: string;
  inputs: Record<string, { type: InputType; required?: boolean; description: string }>;
  /** The output fields later steps can use as {{stepId.output.field}}. */
  output: Record<string, string>;
  run: (input: any, ctx: ToolCtx) => Promise<unknown>;
  /** Called with the person's answer when run() paused. */
  afterConfirm?: (input: any, answer: string, ctx: ToolCtx) => Promise<unknown>;
}

// ---------------- Local extraction (no AI) ----------------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const localIso = (y: number, mo: number, d: number, h: number, mi: number) => `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}`;
const to24 = (h: number, ap?: string) => (ap ? (ap.toLowerCase() === "pm" ? (h % 12) + 12 : h % 12) : h);

/** Every date-with-time in the text, in the order they appear, as local "YYYY-MM-DDTHH:MM". */
export function findDateTimes(text: string): string[] {
  const hits: { at: number; v: string }[] = [];
  const M = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
  const T = "[^0-9\\n]{0,14}?(\\d{1,2})[:.](\\d{2})\\s*(am|pm)?";
  for (const m of text.matchAll(/(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/g)) hits.push({ at: m.index!, v: localIso(+m[1], +m[2], +m[3], +m[4], +m[5]) });
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${M},?\\s+(\\d{4})${T}`, "gi")))
    hits.push({ at: m.index!, v: localIso(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1], to24(+m[4], m[6]), +m[5]) });
  for (const m of text.matchAll(new RegExp(`\\b${M}\\s+(\\d{1,2}),?\\s+(\\d{4})${T}`, "gi")))
    hits.push({ at: m.index!, v: localIso(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2], to24(+m[4], m[6]), +m[5]) });
  return hits.sort((a, b) => a.at - b.at).map((h) => h.v).filter((v, i, all) => all.indexOf(v) === i);
}

const AIRLINES: Record<string, string> = { QF: "Qantas", VA: "Virgin Australia", JQ: "Jetstar", ZL: "Rex", NZ: "Air New Zealand", SQ: "Singapore Airlines", EK: "Emirates", QR: "Qatar Airways", CX: "Cathay Pacific", UA: "United", DL: "Delta", AA: "American Airlines", BA: "British Airways", NH: "ANA", JL: "Japan Airlines", EY: "Etihad", MH: "Malaysia Airlines", TR: "Scoot", AK: "AirAsia", D7: "AirAsia X", "3K": "Jetstar Asia", FJ: "Fiji Airways", AC: "Air Canada", LH: "Lufthansa", AF: "Air France", KL: "KLM", TG: "Thai Airways", GA: "Garuda Indonesia", PR: "Philippine Airlines", VN: "Vietnam Airlines", CI: "China Airlines", BR: "EVA Air", KE: "Korean Air" };
const NOT_AIRPORTS = new Set(["THE", "AND", "FOR", "PNR", "REF", "YOU", "NOT", "ETA", "AEST", "AEDT", "UTC", "GMT", "PDF", "USD", "AUD", "NZD"]);

export function extractFlightInfo(text: string) {
  const t = String(text ?? "");
  const known = new RegExp(`\\b(${Object.keys(AIRLINES).join("|")})\\s?(\\d{1,4})\\b`);
  const generic = /\bflight\s*(?:no\.?|number)?\s*:?\s*([A-Z]{2}|[A-Z]\d|\d[A-Z])\s?(\d{1,4})\b/i;
  const fm = known.exec(t) ?? generic.exec(t);
  const code = fm?.[1]?.toUpperCase();
  const paren = [...t.matchAll(/\(([A-Z]{3})\)/g)].map((m) => m[1]).filter((c) => !NOT_AIRPORTS.has(c));
  const arrow = /\b([A-Z]{3})\s*(?:→|->|–|-|to)\s*([A-Z]{3})\b/.exec(t);
  const [from, to] = paren.length >= 2 ? [paren[0], paren[1]] : arrow && !NOT_AIRPORTS.has(arrow[1]) && !NOT_AIRPORTS.has(arrow[2]) ? [arrow[1], arrow[2]] : [undefined, undefined];
  const times = findDateTimes(t);
  const ref = /\b(?:booking|reference|ref|pnr|confirmation)(?:\s*(?:code|number|no\.?))?\s*[:#]?\s*([A-Z0-9]{6})\b/i.exec(t)?.[1]?.toUpperCase();
  const flightNumber = fm ? `${code}${fm[2]}` : undefined;
  const found = Boolean(flightNumber && times.length);
  return {
    found,
    flightNumber,
    airline: code ? AIRLINES[code] : undefined,
    from,
    to,
    departAt: times[0],
    arriveAt: times[1],
    bookingRef: ref,
    summary: found ? `${flightNumber}${from && to ? ` ${from}→${to}` : ""} departing ${times[0]?.replace("T", " ")}` : "No flight details found",
  };
}

// ---------------- Templates (no AI) ----------------

const fill = (s: string, vars: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_m, k) => (vars[k] === undefined || vars[k] === null || vars[k] === "" ? "\u0000" : String(vars[k])));

const CHECKLISTS: Record<string, string[]> = {
  trip: [
    "Check in online for {flightNumber} (usually opens 24 hours before {departAt})",
    "Booking reference: {bookingRef}",
    "Passport or photo ID",
    "Phone charger and power bank",
    "Book a ride or parking at {from} airport",
    "Arrive at the airport 2 hours before {departAt}",
    "Sort out the calendar clash: {conflictEvent}",
    "Tell someone your arrival time ({arriveAt} at {to})",
  ],
  party: ["Confirm the guest list ({guests} people)", "Shopping list for the menu", "Send invites", "Check dietary needs: {dietary}"],
  shopping: [],
};

export function checklistFrom(template: string, vars: Record<string, unknown>) {
  const base = CHECKLISTS[template];
  if (!base) throw new Error(`No checklist template called "${template}". Templates: ${Object.keys(CHECKLISTS).join(", ")}.`);
  const extra = Array.isArray(vars.items) ? vars.items.map(String) : [];
  const items = [...base.map((s) => fill(s, vars)).filter((s) => !s.includes("\u0000")), ...extra].map((s) => s.replace(/T(\d\d:\d\d)/g, " $1"));
  return { title: String(vars.title ?? `${template[0].toUpperCase()}${template.slice(1)} checklist`), items };
}

// ---------------- Stores for lists and drafts ----------------

const lists = collection<{ id: string; title: string; items: string[]; workflowId: string; createdAt: string }[]>("wf-lists", []);
const drafts = collection<{ id: string; to: string; subject: string; body: string; workflowId: string; createdAt: string; sent?: string }[]>("wf-drafts", []);
export const listLists = () => lists.get().slice().reverse();

// ---------------- The allow-list ----------------

const str = (description: string, required = true) => ({ type: "string" as const, required, description });

export const TOOLS: Record<string, ToolDef> = {
  extractFlight: {
    name: "extractFlight",
    description: "Pull flight details out of email text with fixed rules (no AI): flight number, airline, airports, departure/arrival times, booking reference.",
    inputs: { text: str("The email subject and body") },
    output: { found: "true when a flight number and a time were found", flightNumber: "e.g. QF1", airline: "", from: "airport code", to: "airport code", departAt: "local YYYY-MM-DDTHH:MM", arriveAt: "local YYYY-MM-DDTHH:MM", bookingRef: "", summary: "" },
    run: async (i) => extractFlightInfo(String(i.text ?? "")),
  },
  checkCalendarConflict: {
    name: "checkCalendarConflict",
    description: "Check the person's Google calendars for a timed event overlapping a period.",
    inputs: { start: str("Local YYYY-MM-DDTHH:MM"), end: str("Local YYYY-MM-DDTHH:MM (default: 2 hours after start)", false) },
    output: { conflict: "true/false", conflictEvent: "title of the clashing event", summary: "" },
    run: async (i) => {
      const start = new Date(String(i.start));
      if (isNaN(start.getTime())) return { conflict: false, summary: "No time to check" };
      const end = i.end && !isNaN(new Date(String(i.end)).getTime()) ? new Date(String(i.end)) : new Date(start.getTime() + 2 * 3600_000);
      try {
        const { busyBetween } = await import("../calendar.ts");
        const r = await busyBetween(start, end);
        return { conflict: r.busy, conflictEvent: r.event, checked: true, summary: r.busy ? `Clashes with ${r.event}` : "No calendar clash" };
      } catch {
        // A calendar that can't be read shouldn't stop the rest of the workflow.
        return { conflict: false, checked: false, summary: "Couldn't read your calendar" };
      }
    },
  },
  getFacts: {
    name: "getFacts",
    description: "Facts the person told DanDroid (diet, friends, preferred stores…), by category or matching words.",
    inputs: { category: str("e.g. diet, friends, stores", false), about: str("Words to match", false) },
    output: { facts: "list of short fact strings" },
    run: async (i) => ({ facts: i.about ? search(String(i.about), 10).filter((x) => x.kind === "fact").map((x) => x.text) : listFacts(i.category ? String(i.category) : undefined).map((f) => `${f.category}: ${f.text}`) }),
  },
  buildChecklist: {
    name: "buildChecklist",
    description: `Make a checklist from a fixed template (no AI). Templates: ${Object.keys(CHECKLISTS).join(", ")}. Items whose details are missing are left out.`,
    inputs: { template: str("trip | party | shopping"), vars: { type: "object", required: false, description: "Values for the template, e.g. { flightNumber, departAt, from, to, bookingRef, conflictEvent, arriveAt } or { items: [...] }" } },
    output: { title: "", items: "list of strings" },
    run: async (i) => checklistFrom(String(i.template), (i.vars && typeof i.vars === "object" ? i.vars : {}) as Record<string, unknown>),
  },
  saveList: {
    name: "saveList",
    description: "Save a list (checklist, shopping list) in DanDroid.",
    inputs: { title: str("List title"), items: { type: "array", required: true, description: "List items" } },
    output: { listId: "", count: "" },
    run: async (i, c) => {
      const items = (Array.isArray(i.items) ? i.items : []).map((x: unknown) => clip(String(x), 200)).slice(0, 100);
      const l = { id: id("list"), title: clip(String(i.title ?? "List"), 100), items, workflowId: c.workflowId, createdAt: now() };
      lists.update((all) => {
        all.push(l);
        if (all.length > 200) all.splice(0, all.length - 200);
      });
      return { listId: l.id, count: items.length, summary: `Saved "${l.title}" (${items.length} items)` };
    },
  },
  notifyUser: {
    name: "notifyUser",
    description: "Send the person a DanDroid notification (normal priority, respects quiet hours).",
    inputs: { title: str("Short title"), body: str("One or two sentences, or a list") },
    output: { sent: "true" },
    run: async (i, c) => {
      await sendAlert({ title: clip(String(i.title), 100), body: clip(Array.isArray(i.body) ? i.body.map((x: unknown) => `• ${x}`).join("\n") : String(i.body ?? ""), 1500), type: "workflow", source: "Workflows", priority: "normal", eventId: `wf:${c.runId}:${clip(String(i.title), 40)}` });
      return { sent: true };
    },
  },
  draftEmail: {
    name: "draftEmail",
    description: "Write an email draft from a template with {placeholders} (no AI). Nothing is sent.",
    inputs: { to: str("Recipient address"), subject: str("Subject (may use {placeholders})"), template: str("Body with {placeholders}"), vars: { type: "object", required: false, description: "Placeholder values" } },
    output: { draftId: "", to: "", subject: "", body: "" },
    run: async (i, c) => {
      const vars = (i.vars && typeof i.vars === "object" ? i.vars : {}) as Record<string, unknown>;
      const f = (s: string) => fill(String(s ?? ""), vars).replace(/\u0000/g, "");
      const d = { id: id("draft"), to: clip(String(i.to ?? ""), 200), subject: clip(f(i.subject), 200), body: clip(f(i.template), 5000), workflowId: c.workflowId, createdAt: now() };
      drafts.update((all) => {
        all.push(d);
        if (all.length > 200) all.splice(0, all.length - 200);
      });
      return { draftId: d.id, to: d.to, subject: d.subject, body: d.body, summary: `Drafted "${d.subject}" to ${d.to}` };
    },
  },
  sendEmail: {
    name: "sendEmail",
    description: "Send a draft made by draftEmail, from the person's Gmail. Always asks the person first.",
    inputs: { draftId: str("From draftEmail") },
    output: { sent: "true/false" },
    run: async (i) => {
      const d = drafts.get().find((x) => x.id === i.draftId);
      if (!d) throw new Error("That draft doesn't exist.");
      if (d.sent) return { sent: true, summary: "Already sent" };
      const { argsFor, executeTool, listConnections } = await import("../composio.ts");
      const acct = (await listConnections()).find((a: any) => a.toolkit === "gmail" && a.status === "ACTIVE");
      if (!acct) throw new Error("Gmail isn't connected.");
      const args = await argsFor("GMAIL_SEND_EMAIL", { to: { names: ["recipient_email", "to"], value: d.to }, s: { names: ["subject"], value: d.subject }, b: { names: ["body"], value: d.body } });
      await executeTool("GMAIL_SEND_EMAIL", args, acct.id);
      drafts.update((all) => void (all.find((x) => x.id === d.id)!.sent = now()));
      return { sent: true, summary: `Sent "${d.subject}" to ${d.to}` };
    },
  },
  addCalendarEvent: {
    name: "addCalendarEvent",
    description: "Add an event to the person's calendar (asks first; never duplicates).",
    inputs: { title: str("Event title"), start: str("Local YYYY-MM-DDTHH:MM"), durationMinutes: { type: "number", required: false, description: "Default 60" }, location: str("Place", false) },
    output: { added: "true/false", summary: "" },
    run: async (i) => {
      const { createEvent } = await import("../calendar.ts");
      const r = await createEvent({ summary: String(i.title), start: String(i.start), durationMinutes: Number(i.durationMinutes) || 60, location: i.location ? String(i.location) : undefined, description: "Added by a DanDroid workflow." });
      return { added: r.status === "created" || r.status === "duplicate", verified: r.verified, summary: r.detail };
    },
  },
  openLoggedInSite: {
    name: "openLoggedInSite",
    description: "Sign in to a website with the person's saved login (Google Password Manager, the same logins Chrome uses). Opens the site on screen; the person taps their saved login and confirms. DanDroid never sees, stores or sends the password. Always its own step, always asks first.",
    inputs: { url: str("The site's sign-in page (https)"), purpose: str("Why, in a few words") },
    output: { site: "", loginSucceeded: "true/false" },
    run: async (i) => {
      const start = checkLoginUrl(String(i.url));
      await showSignIn(start, String(i.purpose ?? ""));
      return {
        __pause: {
          title: `Signed in to ${start.site}?`,
          detail: `The ${start.site} sign-in page is open. Tap your saved login (Google Password Manager) and confirm with your fingerprint or screen lock, then tap Done on that screen and "Signed in" here. DanDroid never sees your password.`,
          options: ["Signed in", "Cancel"],
        },
      } satisfies Pause;
    },
    afterConfirm: async (i, answer) => {
      const start = checkLoginUrl(String(i.url));
      if (answer !== "Signed in") return { site: start.site, loginSucceeded: false, summary: `Sign-in to ${start.site} cancelled` };
      const ok = await checkSignedIn(start);
      return { site: start.site, loginSucceeded: ok, summary: ok ? `Signed in to ${start.site}` : `${start.site} still shows a sign-in page` };
    },
  },
  readOrderPage: {
    name: "readOrderPage",
    description: "Read the order or delivery status from a page on a site the person is signed in to (after openLoggedInSite). Reads only the visible page text; never form fields.",
    inputs: { url: str("The orders page (https)") },
    output: { signedIn: "true/false", orders: "list of order/status lines", summary: "" },
    run: async (i) => {
      const page = await readSignedInPage(String(i.url));
      if (!page.signedIn) return { signedIn: false, orders: [], summary: "Not signed in, so the orders couldn't be read" };
      const lines = page.text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
      const orders = lines.filter((s) => /\b(order|delivery|delivered|out for delivery|preparing|packed|picked|arriving|on its way|ready for pick ?up|cancelled|refund)\b|\$\d/i.test(s) && s.length < 160).slice(0, 12);
      return { signedIn: true, orders, summary: orders.length ? orders.slice(0, 2).join("; ") : "Signed in, but no orders were found on that page" };
    },
  },
  purchase: {
    name: "purchase",
    description: "Buying things. Blocked: the purchase limit is $0.",
    inputs: { item: str("What"), amount: { type: "number", required: true, description: "Dollars" } },
    output: {},
    run: async () => {
      throw new Error("Purchases are blocked (limit $0).");
    },
  },
};

// Every tool has exactly one permission entry (checked at start-up and in tests).
for (const n of Object.keys(TOOLS)) if (!PERMISSIONS[n]) throw new Error(`Tool ${n} has no permission entry`);

/** Tests only (a throwaway test data folder): swap a tool's function, e.g. a fake calendar. */
export function overrideToolForTests(name: string, run: ToolDef["run"]) {
  if (!process.env.MAUSDROID_DATA_DIR?.includes("md-wf-") || !TOOLS[name]) throw new Error("Not available.");
  TOOLS[name].run = run;
}

/** Remember a fact (used by the bot tool, not by workflows). */
export const rememberFact = addFact;

/** For approve-with-edits: read a draft, and change its recipient / subject / body before it's sent. */
export const getDraft = (draftId: string) => drafts.get().find((d) => d.id === draftId);
export function editDraft(draftId: string, edits: Record<string, string>) {
  drafts.update((all) => {
    const d = all.find((x) => x.id === draftId);
    if (!d || d.sent) return;
    if (edits.to !== undefined) d.to = clip(edits.to, 200);
    if (edits.subject !== undefined) d.subject = clip(edits.subject, 200);
    if (edits.body !== undefined) d.body = clip(edits.body, 5000);
  });
}
