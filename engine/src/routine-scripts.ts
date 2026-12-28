import { enforce } from "./never.ts";
import { alwaysAi } from "./task-code/judgement.ts";
import { scriptState } from "./task-code/state.ts";
import vm from "node:vm";
import { SECRET_LIKE, scriptProblem } from "./task-code/safety.ts";
export { scriptProblem };
import { writeDraft } from "./agent.ts";
import { getRoutine, changeScript, listRoutines, listRuns, type Routine, type Run } from "./routines.ts";
import { logAction } from "./process-log.ts";
import { nodeFetch } from "./net-fetch.ts";
import { notifyUser } from "./notify.ts";
import * as calendar from "./calendar.ts";
import { describe as describeFile, getFile, readText } from "./files.ts";
import { fmtLong, localParts } from "./time.ts";
import { clip, errorText, now } from "./util.ts";
import { temporary, TemporaryFailure, day, nextRepair } from "./task-code/failure.ts";
import { pickExamples, exampleSource } from "./task-code/examples.ts";
import { listItems, searchEmail } from "./reply-desk.ts";
import { recent as recentNotifications } from "./phone-notifications.ts";
import { groups as todoGroups, prepareSuggestion, suggestTodo } from "./todos.ts";
import { overview as payday } from "./payday.ts";
import { forecast } from "./forecast.ts";
import { weatherView } from "./weather.ts";
import { looksLikeCode, looksSecret } from "./audit.ts";
import { toJavaScript } from "./task-code/typescript.ts";

/**
 * Script routines: a repeating job that the AI has done well once is turned
 * into a short saved TypeScript script, so later runs need no AI at all.
 * Before each run the types are removed (task-code/typescript.ts) and the
 * plain JavaScript runs; scripts saved as JavaScript by earlier versions run as they are.
 *
 * The script runs in a locked-down Node `vm` context: no require, process,
 * fs or network of its own, no eval, a 20-second limit, and only the helpers
 * below. None of them sends, posts, pays, deletes or changes anything, so a
 * script can never get around the person's approvals.
 */
export const SCRIPT_TIME_LIMIT_MS = 20_000;
export const SCRIPT_RESULT_MAX = 2000;
const MAX_FETCHES = 10;
const MAX_FETCH_CHARS = 200_000;
const MAX_NOTIFIES = 3;
const MAX_STATE_CHARS = 4000;
const MAX_EMAIL_SEARCHES = 5;
const MAX_SUGGESTIONS = 3;
const MAX_CALENDAR_DAYS = 31;
const MAX_FORECASTS = 7;
/** What a script sees in place of text that looks like a one-time code, key or password. */
const HIDDEN = "[hidden: looks like a code, key or password]";
const shown = (t: unknown, max: number) => {
  const s = clip(String(t ?? ""), max);
  return looksSecret(s) || looksLikeCode(s) ? HIDDEN : s;
};

// ---------------- The sandbox ----------------

type Helper = (...args: any[]) => unknown;

const NO_MIXING = "a script that reads bills or tasks can't open web pages";
/** Bills and to-dos never share a script with web addresses (the helpers refuse it at run time too). */
const mixing = (code: string) => (/\b(?:tasks|bills)\s*\(/.test(code) && /\bfetch(?:Text|Json)\s*[(<]/.test(code) ? NO_MIXING : null);

/** Runs `code` (the body of an async function) with only `helpers`. Resolves to its result text; throws a short, plain reason. */
export async function runSandboxed(code: string, helpers: Record<string, Helper>, limitMs = SCRIPT_TIME_LIMIT_MS, signal?: AbortSignal): Promise<string> {
  enforce("script", code);
  const deadline = Date.now() + limitMs;
  const timeoutMsg = `ran longer than ${Math.round(limitMs / 1000)} seconds`;
  let pending = 0;
  let outage = false, broken = false, late = false;
  let wake: (() => void) | null = null;
  const ping = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  let api!: { settle: (id: number, ok: boolean, json: string) => void; watch: (p: unknown) => void; state: () => string };

  // The only host function the sandbox ever sees. It takes and returns plain strings/numbers and never throws.
  const call = (name: string, argsJson: string, callId: number): void => {
    pending++;
    void (async () => {
      let ok = true;
      let out: string;
      try {
        const fn = Object.prototype.hasOwnProperty.call(helpers, name) ? helpers[name] : undefined;
        if (!fn) throw new Error(`There is no helper called ${name}.`);
        const v = await fn(...JSON.parse(argsJson));
        out = JSON.stringify(v === undefined ? null : v);
      } catch (e) {
        if (temporary(e)) outage = true;
        else broken = true;
        ok = false;
        out = JSON.stringify(clip(errorText(e), 300));
      }
      pending--;
      try {
        api.settle(callId, ok, out);
      } catch {
        /* the sandbox is gone (timed out) */
      }
      ping();
    })();
  };

  const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: "afterEvaluate" } as vm.CreateContextOptions);
  const names = Object.keys(helpers);
  // Set-up code runs inside the sandbox. The helpers are sandbox functions that
  // talk to `host` through strings only, so no host object (and no way to the
  // real `process` or `require`) is ever handed to the script.
  const boot = `(function (host, names) {
    const waiting = {};
    let n = 0;
    for (const name of names) {
      globalThis[name] = (...args) => new Promise((res, rej) => {
        const id = ++n;
        waiting[id] = [res, rej];
        host(name, JSON.stringify(args), id);
      });
    }
    let st = { done: false };
    return {
      settle(id, ok, json) {
        const w = waiting[id];
        delete waiting[id];
        if (!w) return;
        if (ok) w[0](JSON.parse(json)); else w[1](new Error(JSON.parse(json)));
      },
      watch(p) {
        p.then(
          (v) => {
            let text = "";
            if (typeof v === "string") text = v;
            else if (v !== undefined && v !== null) { try { text = typeof v === "object" ? JSON.stringify(v) : String(v); } catch (e) { text = ""; } }
            st = { done: true, ok: true, text };
          },
          (e) => { st = { done: true, ok: false, text: String(e && e.message ? e.message : e) }; },
        );
      },
      state() { return JSON.stringify(st); },
    };
  })`;
  const pump = () => new vm.Script("0").runInContext(ctx, { timeout: Math.max(1, deadline - Date.now()) });
  try {
    api = new vm.Script(boot).runInContext(ctx, { timeout: 2000 })(call, names);
    const main = new vm.Script(`(async () => {\n${code}\n})()`, { filename: "routine-script.js" }).runInContext(ctx, { timeout: Math.max(1, deadline - Date.now()) });
    api.watch(main);
    for (;;) {
      signal?.throwIfAborted();
      pump();
      const st = JSON.parse(api.state()) as { done: boolean; ok?: boolean; text?: string };
      if (st.done) {
        if (!st.ok && outage && !broken) throw new TemporaryFailure();
        if (!st.ok) throw new Error(clip(st.text || "it threw an error", 200));
        const text = (st.text ?? "").trim();
        if (!text) throw new Error("it returned nothing");
        if (/^(?:undefined|null|NaN|\[object Object\])$/i.test(text) ||
            /^(?:HTTP\s+)?[45]\d\d\s+(?:error|bad|not found|forbidden|internal|service|gateway)|^(?:<!doctype|<html|<title|<h1)[\s\S]{0,2000}(?:error|access denied|forbidden|not found|bad gateway|unavailable|[45]\d\d\b)/i.test(text))
          throw outage && !broken ? new TemporaryFailure() : new Error("The script returned an invalid answer.");
        const answer = text.length > SCRIPT_RESULT_MAX ? `${text.slice(0, SCRIPT_RESULT_MAX - 1)}…` : text;
        if (outage && !broken) throw new TemporaryFailure(answer);
        return answer;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw pending && !broken ? new TemporaryFailure() : new Error(timeoutMsg);
      if (!pending) throw new Error("it never finished");
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => { late = true; resolve(); }, left);
        wake = () => (clearTimeout(t), resolve());
        signal?.addEventListener("abort", ping, { once: true });
      });
      signal?.removeEventListener("abort", ping);
      signal?.throwIfAborted();
      // Out of time while a service was still answering: an outage. Decided here, because one more look inside the
      // sandbox would get about 1 ms, and missing that on a busy phone would blame the saved code.
      if (late && pending && !broken) throw new TemporaryFailure();
    }
  } catch (e: any) {
    if (e?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") throw new Error(timeoutMsg);
    if (e instanceof TemporaryFailure) throw e;
    if (outage && !broken) throw new TemporaryFailure();
    throw new Error(clip(String(e?.message ?? e).replace(/^Error:\s*/, ""), 200));
  } finally {
    wake = null;
  }
}

/** The helpers a routine script gets. Read-only, plus telling the person. */
export function makeHelpers(r: Pick<Routine, "id" | "botId" | "title">, alertText?: string, hosts?: readonly string[], pending?: Array<() => unknown>): Record<string, Helper> {
  let heldState: unknown;
  const heldTitles = new Set<string>();
  let fetches = 0;
  let notifies = 0;
  let searches = 0;
  let suggestions = 0;
  let forecasts = 0;
  // A run that has read bills or to-dos can't open web pages any more, so neither can end up in a web address.
  let readPrivate = false;
  const get = async (url: unknown) => {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) throw new Error("fetch needs an http(s) address");
    if (readPrivate) throw new Error(NO_MIXING);
    if (++fetches > MAX_FETCHES) throw new Error(`a script may fetch at most ${MAX_FETCHES} pages`);
    const signal = AbortSignal.timeout(15_000);
    const request = (address: string) => {
      if (hosts) {
        const u = new URL(address);
        if (u.protocol !== "https:" || u.username || u.password || !hosts.includes(u.host)) throw new Error("Host not allowed");
      }
      return nodeFetch(address, { method: "GET", signal, redirect: hosts ? "manual" : "follow" });
    };
    let res = await request(url);
    for (let i = 0; hosts && i < 9 && [301, 302, 303, 307, 308].includes(res.status); i++) {
      const location = res.headers.get("location");
      if (!location) break;
      await res.body?.cancel();
      res = await request(new URL(location, res.url).href);
    }
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return clip(await res.text(), MAX_FETCH_CHARS);
  };
  return {
    fetchText: (url) => get(url),
    fetchJson: async (url) => JSON.parse(await get(url)),
    calendarList: async () => {
      const d = await calendar.discoverCalendars(true);
      return { calendars: d.calendars.map((c: any) => ({ account: c.accountAlias ?? c.accountId, name: c.name ?? c.summary, id: c.calendarId, access: c.accessRole })), problems: d.problems };
    },
    calendarBusy: async (from, to) => {
      const a = new Date(String(from));
      const b = new Date(String(to));
      if (isNaN(a.getTime()) || isNaN(b.getTime())) throw new Error("calendarBusy needs two dates");
      return calendar.busyBetween(a, b, true);
    },
    readFile: async (fileId) => {
      const f = getFile(String(fileId));
      if (!f) throw new Error("No such file");
      return readText(f, 60_000);
    },
    describeFile: async (fileId) => {
      const f = getFile(String(fileId));
      return f ? describeFile(f) : null;
    },
    now: () => now(),
    localParts: (iso) => localParts(iso ? new Date(String(iso)) : new Date()),
    fmtLong: (iso) => fmtLong(iso ? new Date(String(iso)) : new Date()),
    loadState: async () => heldState !== undefined ? heldState : scriptState.get()[r.id] ?? null,
    saveState: async (value) => {
      const json = JSON.stringify(value ?? null);
      if (json.length > MAX_STATE_CHARS) throw new Error(`saved state must be under ${MAX_STATE_CHARS} characters`);
      if (SECRET_LIKE.some((re) => re.test(json))) throw new Error("saved state can't hold anything that looks like a key or password");
      const save = () => scriptState.update((all) => void (all[r.id] = JSON.parse(json)));
      if (pending) {
        heldState = JSON.parse(json);
        pending.push(save);
      } else save();
      return true;
    },
    notify: async (title, body) => {
      if (++notifies > MAX_NOTIFIES) throw new Error(`a script may send at most ${MAX_NOTIFIES} notifications`);
      const send = () => notifyUser({ title: clip(String(title ?? r.title), 120), body: clip(String(body ?? ""), 400), botId: r.botId, priority: "normal", type: "routine-result", source: r.title, routineId: r.id });
      if (pending) pending.push(send);
      else await send();
      return true;
    },
    // ---- Read-only views of what DanDroid already holds (from the process-log jobs: watches and follow-ups) ----
    messages: async (opts) => {
      const o = (opts ?? {}) as { needsReply?: boolean; sinceHours?: number };
      const needs = new Set(listItems({ attention: "needs" }).map((x) => x.id));
      const since = Number(o.sinceHours) > 0 ? Date.now() - Number(o.sinceHours) * 3600_000 : 0;
      return listItems({ status: "all" })
        .filter((x) => Date.parse(x.at) >= since && (!o.needsReply || needs.has(x.id)))
        .slice(0, 50)
        .map((x) => ({ id: x.id, service: x.service, sender: x.sender, conversation: x.conversation ?? "", subject: shown(x.subject, 200), text: shown(x.text, 600), at: x.at, needsReply: needs.has(x.id), status: x.status }));
    },
    phoneNotifications: async (sinceHours, app) => {
      const h = Number(sinceHours);
      if (!(h > 0 && h <= 72)) throw new Error("phoneNotifications needs a number of hours from 1 to 72");
      return recentNotifications({ sinceHours: h, app: app ? String(app) : undefined, limit: 100 })
        .filter((n) => !n.summary)
        .map((n) => ({ id: n.id, app: n.app, title: shown(n.title, 200), text: shown(n.text, 600), conversation: n.conversation ?? "", at: n.postedAt }));
    },
    emailSearch: async (query, max) => {
      if (++searches > MAX_EMAIL_SEARCHES) throw new Error(`a script may search email at most ${MAX_EMAIL_SEARCHES} times a run`);
      return searchEmail(String(query ?? ""), Number(max) || 10, true);
    },
    calendarEvents: async (from, to, calendarName) => {
      const a = new Date(String(from));
      const b = new Date(String(to));
      if (isNaN(a.getTime()) || isNaN(b.getTime()) || b <= a) throw new Error("calendarEvents needs two dates, the second later");
      if (b.getTime() - a.getTime() > MAX_CALENDAR_DAYS * 86_400_000) throw new Error(`calendarEvents covers at most ${MAX_CALENDAR_DAYS} days`);
      const want = calendarName ? String(calendarName).toLowerCase() : "";
      const d = await calendar.discoverCalendars(true);
      const cals = d.calendars.filter((c: any) => !want || String(c.name).toLowerCase().includes(want)).slice(0, 8);
      const events: { calendar: string; title: string; start: string; end: string; allDay: boolean; location: string }[] = [];
      const problems: string[] = d.problems.map((p: any) => String(p.error ?? p));
      if (!d.calendars.length && problems.length) throw new Error(problems[0]);
      let readable = 0;
      for (const c of cals) {
        try {
          for (const e of await calendar.listEvents(c.accountId, c.calendarId, a, b)) {
            const allDay = !e?.start?.dateTime && !!e?.start?.date;
            events.push({ calendar: String(c.name), title: shown(e?.summary ?? "", 200), start: String(e?.start?.dateTime ?? e?.start?.date ?? ""), end: String(e?.end?.dateTime ?? e?.end?.date ?? ""), allDay, location: clip(String(e?.location ?? ""), 200) });
          }
          readable++;
        } catch (e) {
          if (temporary(e)) throw e;
          problems.push(`${c.name}: ${errorText(e)}`);
        }
      }
      // One locked calendar is only a note; reading none at all must not look like an empty day.
      if (cals.length && !readable) throw new Error(problems.at(-1));
      if (want && !cals.length) problems.push(`No calendar called "${calendarName}".`);
      return { events: events.slice(0, 200), problems };
    },
    suggestTask: async (title, why) => {
      if (++suggestions > MAX_SUGGESTIONS) throw new Error(`a script may suggest at most ${MAX_SUGGESTIONS} tasks a run`);
      const input = { title: shown(title, 120), why: shown(why, 200), by: clip(r.title, 40) };
      if (!pending) return suggestTodo(input) ? "suggested" : "already on the list";
      const task = prepareSuggestion(input);
      if (!task || heldTitles.has(task.title.toLowerCase())) return "already on the list";
      heldTitles.add(task.title.toLowerCase());
      pending.push(() => suggestTodo(task));
      return "suggested";
    },
    tasks: async () => {
      readPrivate = true;
      const g = todoGroups();
      const row = (t: { title: string; due?: string }, group: string, important: boolean) => ({ title: shown(t.title, 140), due: t.due ?? null, important, group });
      return [
        ...g.important.map((t) => row(t, "important", t.important)),
        ...g.canWait.map((t) => row(t, "can wait", t.important)),
        ...g.suggested.filter((t) => t.kind === "task").map((t) => row(t, "suggested", false)),
      ].slice(0, 200);
    },
    bills: async (days) => {
      const n = days === undefined ? 14 : Number(days);
      if (!(n >= 0 && n <= 366)) throw new Error("bills needs a number of days from 0 to 366");
      readPrivate = true;
      const o = payday();
      // Counted in calendar days, so a change to daylight saving can't move the limit.
      const until = new Date(Date.parse(localParts(new Date()).ymd) + Math.floor(n) * 86_400_000).toISOString().slice(0, 10);
      return {
        nextPayDate: o.nextPayDate,
        bills: o.expenses
          .filter((e) => e.kind === "bill" && e.nextDueDate && e.nextDueDate <= until)
          .sort((a, b) => a.nextDueDate!.localeCompare(b.nextDueDate!))
          .slice(0, 100)
          .map((e) => ({ title: shown(e.title, 120), dueDate: e.nextDueDate!, amountCents: e.amountCents, frequency: e.frequency })),
      };
    },
    forecast: async (dayName, place) => {
      if (++forecasts > MAX_FORECASTS) throw new Error(`a script may ask for at most ${MAX_FORECASTS} forecasts a run`);
      const where = place === undefined || place === null ? "" : String(place).trim();
      // The place goes to the weather service, so it can only be a place name.
      if (where && !/^[a-z][a-z' -]{1,39}$/i.test(where)) throw new Error("forecast needs a plain place name");
      const { text: _credit, ...f } = await forecast({ day: dayName === undefined || dayName === null ? undefined : String(dayName), place: where || undefined });
      return f;
    },
    weatherWarnings: async () => {
      const w = weatherView();
      if (!w.enabled) throw new Error("weather warnings are turned off");
      if (w.stale) throw new TemporaryFailure(); // the next hourly check brings it back
      if (!w.placesWithDistrict) throw new Error("no saved place has a weather district");
      return { checkedAt: w.checkedAt, warnings: w.affecting.map((x) => clip(x.title, 200)) };
    },
    // The alert that started this run (alert routines), as text; codes and keys hidden. null for scheduled runs.
    alert: async () => (alertText?.trim() ? shown(alertText.trim(), 2000) : null),
  };
}

/**
 * Runs a routine's saved script. `alertText`: the alert that started it, for routines that react to alerts. `live`: still
 * wanted (not stopped)? `last`: no tries left, so accept what the code says about an outage it handled ("The site is down").
 */
export async function runScript(r: Routine, limitMs = SCRIPT_TIME_LIMIT_MS, alertText?: string, live = () => true, last = false) {
  const effects: Array<() => unknown> = [];
  const text = await runSandboxed(asBody(toJavaScript(r.script ?? "")), makeHelpers(r, alertText, undefined, effects), limitMs).catch((e) => {
    if (last && e instanceof TemporaryFailure && e.answer) return e.answer;
    throw e;
  });
  let applied = 0;
  for (const apply of effects) {
    if (!live()) break;
    try {
      await apply();
      applied++;
    } catch (e) {
      // Once something has happened, a fallback run would do it twice.
      if (!applied) throw e;
    }
  }
  return text;
}

export const safeAlert = (value: string) => shown(value, 2000);

/** Whether a routine runs by script right now. */
/** `again`: a retry of a run that was the saved code's to do (an outage, a restart, or held by quiet hours). */
export function usesScript(r: Routine, trigger: Run["trigger"], again = false): boolean {
  return r.mode === "script" && !!r.script && !r.forceAi && !r.scriptInfo?.locked && !neverScripted(r) && (trigger !== "retry" || again) && trigger !== "decision" && trigger !== "context";
}

export const RECIPE_RULES = [
  "Recipes only read data. Never take actions.",
  "Use slots() for anything that changes.",
  "Calculate money in whole cents with plain arithmetic. Never use floating point amounts.",
  "Never include codes, keys, passwords or tokens.",
  "Write an answer that works aloud and on screen.",
  "Throw an error if data is missing."
];

export const HELPER_DOCS = `Helpers (type: Helpers; every one returns a Promise: always await it):
- fetchText(url) -> page text (GET only, at most 10 a run; throws on a network error or a non-2xx answer)
- fetchJson(url) -> parsed JSON (GET only)
- calendarList() -> { calendars, problems }
- calendarBusy(fromISO, toISO) -> { busy, event?, error? }
- readFile(fileId) -> text of a file DanDroid already holds; describeFile(fileId) -> its name, type and size
- now() -> the time as an ISO string; localParts(iso?) -> { hm, wd (0 = Sunday), ymd }; fmtLong(iso?) -> readable date and time
- notify(title, body) -> sends the person a DanDroid notification (at most 3 a run)
- loadState() -> this routine's saved state from its last run (null the first time); saveState(value) -> save it (JSON, under 4,000 characters)
- messages({ needsReply?, sinceHours? }) -> recent messages and emails on the Reply Desk: [{ id, service, sender, conversation, subject, text, at, needsReply, status }]
- phoneNotifications(sinceHours, app?) -> the phone's recent notifications (1 to 72 hours): [{ id, app, title, text, conversation, at }]
- emailSearch(gmailQuery, max?) -> { messages: [{ id, threadId, from, subject, text, at, unread }], problems } (read only, at most 5 searches a run)
- calendarEvents(fromISO, toISO, calendarName?) -> { events: [{ calendar, title, start, end, allDay, location }], problems } (up to 31 days)
- suggestTask(title, why) -> puts a suggestion in Tasks (the person accepts or dismisses it; at most 3 a run)
- tasks() -> the person's to-do list: [{ title, due (ISO or null), important, group: "important" | "can wait" | "suggested" }]
- bills(days?) -> { nextPayDate, bills: [{ title, dueDate: "YYYY-MM-DD", amountCents, frequency }] } unpaid bills due up to that many days ahead (default 14), overdue ones included
- forecast(day?, place?) -> { place, date, min, max, rainChance, rainMm, windKmh, uv, summary } for today, tomorrow, a weekday or YYYY-MM-DD (home if no place; at most 7 a run; a number can be null)
- weatherWarnings() -> { checkedAt, warnings } the official warnings that affect the person's plans
A script that uses tasks() or bills() can't use fetchText or fetchJson.
- alert() -> for routines that run when an alert arrives: the alert's text (type, from, priority, title, body), or null
Text that looks like a one-time code, key or password arrives as "${HIDDEN}".`;

/**
 * The rules DanDroid follows when it writes task code. docs/TASK-CODE.md is the full guide for people and coding
 * agents; these lines are the same rules, word for word (engine/test/task-code.test.mjs checks they match).
 */
export const TASK_CODE_RULES = [
  "Write ONE async arrow function in TypeScript that takes the helpers it uses as its argument, e.g. async ({ fetchText, notify }: Helpers): Promise<string> => { ... } (no imports, no require; types are removed before it runs).",
  "Use only the helpers listed: there is no require, process, fs, fetch, setTimeout or eval.",
  "Read, then check the data looks right; if it doesn't, throw new Error with a plain reason (the run then falls back to the AI and the script gets fixed).",
  "Decide with plain code (numbers, dates, text matching), never by guessing; if the job needs judgement about new text, reply NOT SCRIPTABLE instead.",
  "Listing, counting, adding up or comparing facts (events, bills, tasks, forecasts, who sent what) is plain code, even when the job calls it a summary or a review.",
  "Never send messages or emails, post, pay, delete or change anything: read, notify, suggestTask and saveState only.",
  "Notify only when something is worth telling the person, and use saveState so the next run knows what already happened (no repeats).",
  "Never put keys, passwords, codes or tokens in the code or the saved state.",
  "End by returning one or two plain sentences saying what you did or found.",
  "Follow the shape of the worked examples: same order (read, check, decide, notify, save, return) and the same kind of error messages.",
];

function examplesFor(r: Pick<Routine, "title" | "prompt">) {
  return pickExamples(`${r.title} ${r.prompt}`)
    .map((e) => `Worked example "${e.title}":\n\`\`\`ts\n${exampleSource(e)}\n\`\`\``)
    .join("\n\n");
}

const RULES = `Rules:\n${TASK_CODE_RULES.map((l) => `- ${l}`).join("\n")}\nReply with ONLY the code (a code block is fine), no explanation.`;

/** Saved scripts are written as one arrow function; this runs it with the sandbox's helpers. Old-style bodies run as they are. */
export function asBody(code: string): string {
  const t = code.trim().replace(/;\s*$/, "");
  return /^async\s*(\(|[A-Za-z_$])/.test(t) && /=>/.test(t.slice(0, 200)) ? `return await (${t})(globalThis);` : code;
}

const isNotScriptable = (text: string) => /not\s+scriptable/i.test(text.slice(0, 200));
/** The AI's few words on why, for the routine's history. */
const whyNot = (text: string) => shown(text.match(/not\s+scriptable\s*[:.–-]+\s*([^\n]+)/i)?.[1]?.trim() ?? "", 120);

const conditionNote = (r: Routine) => r.schedule.conditions
  ? `\n\nOnly do the job when this holds: ${clip(r.schedule.conditions, 300)}. Check it first with plain code. If it doesn't hold, change nothing, tell nobody and return "Condition not met." If plain code can't check it, reply NOT SCRIPTABLE.`
  : "";
/** The answer when a job can't be code. */
const SAY_NO = "reply with only NOT SCRIPTABLE: and the reason in under 12 words";

/** Pulls the code out of an AI reply. */
export function extractCode(text: string): string {
  const m = text.match(/```(?:typescript|ts|javascript|js|node)?\s*\n([\s\S]*?)```/i);
  return (m ? m[1] : text).trim();
}

/** Why this routine is never turned into a script (no AI call needed), or null. */
export const neverScripted = (r: Routine): string | null => alwaysAi(r);

/**
 * Raise this when saved code can do more (new helpers, looser rules): each job the AI once called NOT SCRIPTABLE is then
 * offered again, once. 2 = to-dos, bills, forecasts, weather warnings and conditions.
 */
export const HELPER_SET = 2;
const refusedForGood = (i: Routine["scriptInfo"]) => !!i?.notScriptable && (i.helperSet ?? 1) >= HELPER_SET;

const inFlight = new Set<string>();

function learnPrompt(r: Routine) {
  const result = r.lastResult?.summary ? `\nWhat the last AI run reported: ${clip(r.lastResult.summary, 400)}` : "";
  const onAlert = r.schedule.kind === "alert" ? "\n\nThis routine runs each time a matching alert arrives: read it with await alert() and decide with plain code." : "";
  const prompt = `A repeating routine called "${r.title}" has worked with AI. Write a small TypeScript script that does the same job without AI.\n\nThe routine's instructions:\n${clip(r.prompt, 2000)}${result}${onAlert}${conditionNote(r)}\n\nIf the job needs judgement about new or changing text (saying what messages or pages mean, drafting, giving advice), or the helpers can't get all the facts it needs, ${SAY_NO}. Never write code that does only part of the job.\n\n${HELPER_DOCS}\n\n${RULES}\n\n${examplesFor(r)}`;
  return prompt;
}

function rewritePrompt(r: Routine) {
  const why = r.scriptInfo?.needsRewrite ?? "it failed";
  const prompt = `The saved script for the routine "${r.title}" stopped working (${why}), but the AI just did the job fine.\n\nThe routine's instructions:\n${clip(r.prompt, 2000)}\n\nThe old script:\n${clip(r.script ?? "", 3000)}\n\nWhat the AI did this time: ${clip(r.lastResult?.summary ?? "", 400)}\n\nWrite a fixed script in TypeScript. If this job can't be done reliably as a script, ${SAY_NO}.${conditionNote(r)}\n\n${HELPER_DOCS}\n\n${RULES}\n\n${examplesFor(r)}`;
  return prompt;
}

function record(r: Routine, note: string, saved = false) {
  logAction({ who: "dandroid", by: "DanDroid", what: `Task code for "${r.title}"`, why: note,
    tools: ["Task code"], outcome: saved ? "done" : "skipped" });
}

function eligible(r: Routine) {
  const i = r.scriptInfo;
  return !r.forceAi && !neverScripted(r) && !refusedForGood(i) &&
    (!r.script || i?.needsRewrite || i?.locked || i?.pending || i?.notScriptable) &&
    (i?.nextTry ?? 0) <= Date.now();
}

/** Called when an AI run ends. After a good one, DanDroid writes (or rewrites) the code, and tries it out before trusting it. */
export async function afterAiRun(id: string, ok: boolean) {
  if (!ok || inFlight.has(id)) return;
  const r = changeScript(id, x => { x.scriptInfo!.aiWins++; });
  if (!r || !eligible(r)) return;
  const i = r.scriptInfo!;
  if (i.locked && i.nextTry === undefined && !i.repairs) {
    changeScript(id, x => { x.scriptInfo!.nextTry = nextRepair(0); });
    return;
  }
  const current = () => {
    const x = getRoutine(id);
    return x && !x.forceAi && x.scriptInfo === i && !neverScripted(x);
  };
  const save = (patch: Partial<typeof i>, note: string, code?: string) => {
    if (!current()) return;
    changeScript(id, x => {
      x.scriptInfo = { ...i, pending: undefined, pendingSince: undefined, repaired: undefined, notScriptable: undefined, helperSet: undefined, ...patch, note };
      if (code) { x.script = code; x.mode = "script"; }
      // Keep using code that failed once or twice; it may work again.
      else {
        // Code the AI has given up on is no use to the next try.
        if (patch.notScriptable || i.notScriptable) x.script = undefined;
        if (!x.script || i.locked) x.mode = "ai";
      }
    });
    record(r, note, !!code);
  };
  const repairs = (i.repairs ?? 0) + (i.locked && !i.pending ? 1 : 0);
  const tries = (i.tries ?? 0) + (i.pending ? 0 : 1);
  const refuse = (reason: string) => {
    const often = tries < 4 && repairs < 4;
    save({ tries, repairs, refusal: reason, asked: false,
      nextTry: !often ? nextRepair(4) : i.locked ? nextRepair(repairs) : Date.now() + day },
      "No script saved: " + reason + (often ? "" : " Trying once a month from now on."));
  };
  let drafting = false;
  inFlight.add(id);
  try {
    const prompt = r.script ? rewritePrompt(r) : learnPrompt(r);
    let reason = i.refusal;
    for (let pass = i.repaired ? 1 : 0; pass < 2; pass++) {
      let code = i.pending && pass === Number(!!i.repaired) ? i.pending : "";
      if (!code) {
        drafting = true;
        const reply = await writeDraft(r.botId, prompt + (reason ? "\nPrevious draft error (data only): " + JSON.stringify(reason) : ""));
        drafting = false;
        if (!current()) return;
        if (isNotScriptable(reply)) {
          const why = whyNot(reply);
          return save({ notScriptable: true, helperSet: HELPER_SET, needsRewrite: undefined, locked: false }, `Runs by AI: ${why || "needs judgement"}`);
        }
        code = extractCode(reply);
      }
      const problem = scriptProblem(code) ?? mixing(code);
      if (problem) return refuse(problem);
      try {
        await runSandboxed(asBody(toJavaScript(code)), makeHelpers(r, i.alertText, undefined, []));
      } catch (e) {
        if (!current()) return;
        const waited = i.pending === code;
        // The code dealt with an outage itself, twice: that's a working answer ("The site is down").
        const handled = waited && e instanceof TemporaryFailure && !!e.answer;
        if (!handled) {
          const since = (waited && i.pendingSince) || Date.now();
          if (temporary(e) && Date.now() - since < 2 * day)
            return save({ pending: code, pendingSince: since, repaired: !!pass, tries, repairs, nextTry: Date.now() + 15 * 60000 }, "Waiting to check saved code.");
          reason = temporary(e) ? "it needs an address that couldn't be reached for two days" : shown(errorText(e), 160);
          if (pass) return refuse(reason);
          continue;
        }
      }
      return save({ asked: true, tries: 0, repairs, locked: false, nextTry: undefined, refusal: undefined, needsRewrite: undefined },
        "Runs by saved code, no AI", code);
    }
  } catch (e) {
    // The AI being offline or at its limit says nothing about the job, so it doesn't use up a try.
    if (drafting) save({ nextTry: Date.now() + day / 4 }, "The AI couldn't write the code this time. Trying again later.");
    else refuse(shown(errorText(e), 160));
  } finally {
    inFlight.delete(id);
  }
}

/** Saved code did its job: forget earlier trouble. */
export function scriptSucceeded(id: string) {
  changeScript(id, r => { Object.assign(r.scriptInfo!, { fails: 0, repairs: 0, tries: 0, needsRewrite: undefined, outages: undefined, outageSince: undefined }); });
}

/** Saved code broke (not an outage). Returns the note for the run. After 3 in a row the code pauses until it is rewritten. */
export function scriptFailed(id: string, reason: string) {
  const why = shown(reason, 160);
  let note = `Script failed: ${why}; used AI`;
  changeScript(id, r => {
    const i = r.scriptInfo!;
    i.needsRewrite = why;
    if (++i.fails >= 3) {
      r.mode = "ai";
      i.locked = true;
      const tries = i.repairs ?? 0;
      i.nextTry = nextRepair(tries);
      note += ". Saved code paused after failing 3 times in a row.";
      record(r, note);
    }
    i.note = note;
  });
  return note;
}

/**
 * An outage outlasted every retry of one run. True when it has gone on so long (3 runs over at least 2 days) that the
 * address itself has probably changed, so the job should be treated as broken and the code rewritten.
 */
export function outageLasted(id: string): boolean {
  let gone = false;
  changeScript(id, r => {
    const i = r.scriptInfo!;
    i.outages = (i.outages ?? 0) + 1;
    i.outageSince ??= Date.now();
    gone = i.outages >= 3 && Date.now() - i.outageSince >= 2 * day;
    if (gone) i.outages = i.outageSince = undefined;
  });
  return gone;
}

/** Drafts that couldn't be checked during an outage: check them now, without waiting for another AI run. */
export async function checkPending() {
  for (const r of listRoutines()) if (r.enabled && r.scriptInfo?.pending && eligible(r)) await afterAiRun(r.id, true);
}

/** "Try writing the code again": forget the waiting time, and start now if a good AI run is there to learn from. */
export function retryWriting(id: string) {
  const r = getRoutine(id);
  if (!r || r.forceAi || neverScripted(r) || refusedForGood(r.scriptInfo) || inFlight.has(id) ||
      !(r.scriptInfo?.locked || r.scriptInfo?.tries || r.scriptInfo?.pending)) return false;
  changeScript(id, x => { Object.assign(x.scriptInfo!, { nextTry: Date.now(), tries: 0, repairs: 0, pending: undefined, pendingSince: undefined, repaired: undefined }); });
  if (r.scriptInfo.aiWins) void afterAiRun(id, true);
  return true;
}

/** Routines the AI has already done well that have no code yet. */
export function catchUpCandidates() {
  return listRoutines().filter(r => eligible(r) && (!r.script || r.scriptInfo?.pending || r.scriptInfo?.notScriptable) &&
    (r.scriptInfo?.aiWins || listRuns(r.id, 200).some(x => x.status === "succeeded" && x.via !== "script" &&
      x.trigger !== "decision" && x.trigger !== "context" && x.revision === r.scriptInfo?.revision)));
}

export async function catchUpScripts(gapMs = 90_000) {
  const results = [];
  for (const r of catchUpCandidates()) {
    if (!catchUpCandidates().includes(r)) continue;
    await afterAiRun(r.id, true);
    results.push({ title: r.title, outcome: r.scriptInfo?.note });
    if (gapMs) await new Promise(resolve => setTimeout(resolve, gapMs));
  }
  return results;
}
