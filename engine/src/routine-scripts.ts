import { enforce } from "./never.ts";
import { JUDGEMENT } from "./task-code/judgement.ts";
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
import { collection } from "./store.ts";
import { pickExamples, exampleSource } from "./task-code/examples.ts";
import { listItems, searchEmail } from "./reply-desk.ts";
import { recent as recentNotifications } from "./phone-notifications.ts";
import { prepareSuggestion, suggestTodo } from "./todos.ts";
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
/** What a script sees in place of text that looks like a one-time code, key or password. */
const HIDDEN = "[hidden: looks like a code, key or password]";
const shown = (t: unknown, max: number) => {
  const s = clip(String(t ?? ""), max);
  return looksSecret(s) || looksLikeCode(s) ? HIDDEN : s;
};

// ---------------- The sandbox ----------------

type Helper = (...args: any[]) => unknown;

/** Runs `code` (the body of an async function) with only `helpers`. Resolves to its result text; throws a short, plain reason. */
export async function runSandboxed(code: string, helpers: Record<string, Helper>, limitMs = SCRIPT_TIME_LIMIT_MS, signal?: AbortSignal): Promise<string> {
  enforce("script", code);
  const deadline = Date.now() + limitMs;
  const timeoutMsg = `ran longer than ${Math.round(limitMs / 1000)} seconds`;
  let pending = 0;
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
        if (!st.ok) throw new Error(clip(st.text || "it threw an error", 200));
        const text = (st.text ?? "").trim();
        if (!text) throw new Error("it returned nothing");
        return text.length > SCRIPT_RESULT_MAX ? `${text.slice(0, SCRIPT_RESULT_MAX - 1)}…` : text;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(timeoutMsg);
      if (!pending) throw new Error("it never finished");
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left);
        wake = () => (clearTimeout(t), resolve());
        signal?.addEventListener("abort", ping, { once: true });
      });
      signal?.removeEventListener("abort", ping);
    }
  } catch (e: any) {
    if (e?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT" || /timed out/i.test(String(e?.message))) throw new Error(timeoutMsg);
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
  const get = async (url: unknown) => {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) throw new Error("fetch needs an http(s) address");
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
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    return clip(await res.text(), MAX_FETCH_CHARS);
  };
  return {
    fetchText: (url) => get(url),
    fetchJson: async (url) => JSON.parse(await get(url)),
    calendarList: async () => {
      const d = await calendar.discoverCalendars();
      return { calendars: d.calendars.map((c: any) => ({ account: c.accountAlias ?? c.accountId, name: c.name ?? c.summary, id: c.calendarId, access: c.accessRole })), problems: d.problems };
    },
    calendarBusy: async (from, to) => {
      const a = new Date(String(from));
      const b = new Date(String(to));
      if (isNaN(a.getTime()) || isNaN(b.getTime())) throw new Error("calendarBusy needs two dates");
      return calendar.busyBetween(a, b);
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
      return searchEmail(String(query ?? ""), Number(max) || 10);
    },
    calendarEvents: async (from, to, calendarName) => {
      const a = new Date(String(from));
      const b = new Date(String(to));
      if (isNaN(a.getTime()) || isNaN(b.getTime()) || b <= a) throw new Error("calendarEvents needs two dates, the second later");
      if (b.getTime() - a.getTime() > MAX_CALENDAR_DAYS * 86_400_000) throw new Error(`calendarEvents covers at most ${MAX_CALENDAR_DAYS} days`);
      const want = calendarName ? String(calendarName).toLowerCase() : "";
      const d = await calendar.discoverCalendars();
      const cals = d.calendars.filter((c: any) => !want || String(c.name).toLowerCase().includes(want)).slice(0, 8);
      const events: { calendar: string; title: string; start: string; end: string; allDay: boolean; location: string }[] = [];
      const problems: string[] = d.problems.map((p: any) => String(p.error ?? p));
      for (const c of cals) {
        try {
          for (const e of await calendar.listEvents(c.accountId, c.calendarId, a, b)) {
            const allDay = !e?.start?.dateTime && !!e?.start?.date;
            events.push({ calendar: String(c.name), title: shown(e?.summary ?? "", 200), start: String(e?.start?.dateTime ?? e?.start?.date ?? ""), end: String(e?.end?.dateTime ?? e?.end?.date ?? ""), allDay, location: clip(String(e?.location ?? ""), 200) });
          }
        } catch (e) {
          problems.push(`${c.name}: ${errorText(e)}`);
        }
      }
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
    // The alert that started this run (alert routines), as text; codes and keys hidden. null for scheduled runs.
    alert: async () => (alertText?.trim() ? shown(alertText.trim(), 2000) : null),
  };
}

/** Runs a routine's saved script. `alertText`: the alert that started it, for routines that react to alerts. */
export const runScript = async (r: Routine, limitMs = SCRIPT_TIME_LIMIT_MS, alertText?: string) => runSandboxed(asBody(toJavaScript(r.script ?? "")), makeHelpers(r, alertText), limitMs);

// ---------------- Choosing and learning ----------------

/** "Watch for a reply", "hasn't replied", "no response yet": checking whether one arrived is plain code, not judgement. */
const withoutWatchPhrases = (text: string) =>
  text.replace(/\b(?:watch|wait|look|check|listen)(?:ing)?\s+(?:out\s+)?for\s+(?:a\s+|any\s+|their\s+|the\s+)?(?:reply|replies|response|answer)\b|\b(?:no|any|a)\s+(?:reply|replies|response)\s+(?:yet|from|by|arrives?|comes?)\b|\b(?:hasn't|has not|haven't|have not|not)\s+(?:replied|responded|answered)\b|\bsuggest(?:s|ed)?\s+a\s+task\b/gi, " ");

/** Whether a routine runs by script right now. */
export function usesScript(r: Routine, trigger: Run["trigger"]): boolean {
  return r.mode === "script" && !!r.script && !r.forceAi && !r.scriptInfo?.locked && trigger !== "retry" && trigger !== "decision" && trigger !== "context";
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

/** Pulls the code out of an AI reply. */
export function extractCode(text: string): string {
  const m = text.match(/```(?:typescript|ts|javascript|js|node)?\s*\n([\s\S]*?)```/i);
  return (m ? m[1] : text).trim();
}

/** Saves a script the AI wrote after checking it. Returns a short reason if it was refused. */
function save(rid: string, code: string): string | null {
  const problem = scriptProblem(code);
  if (problem) return problem;
  try {
    // Saved as TypeScript (what the AI wrote); checked as the JavaScript that will run.
    new vm.Script(`(async () => {\n${asBody(toJavaScript(code))}\n})`);
  } catch (e) {
    return `The script isn't valid TypeScript (${clip(errorText(e), 80)}).`;
  }
  changeScript(rid, (r) => {
    const keepAi = r.forceAi || r.scriptInfo?.locked;
    r.script = code;
    if (!keepAi) r.mode = "script";
    r.scriptInfo = { ...r.scriptInfo!, needsRewrite: undefined, note: keepAi ? r.scriptInfo?.note : "Now runs by script (no AI)." };
  });
  const r = getRoutine(rid);
  if (r) logAction({ who: "dandroid", by: "DanDroid", what: `Saved task code for "${r.title}"`, why: "A repeating job the AI has done well, so later runs need no AI", tools: ["Task code"], outcome: "done" });
  return null;
}

/** Why this routine is never turned into a script (no AI call needed), or null. */
export function neverScripted(r: Routine): string | null {
  if (r.system) return "built-in routine";
  if (r.schedule.conditions) return "it has a condition that needs judgement";
  if (JUDGEMENT.test(withoutWatchPhrases(`${r.title} ${r.prompt}`))) return "it needs judgement on new text";
  return null;
}

const inFlight = new Set<string>();

async function learn(r: Routine) {
  const result = r.lastResult?.summary ? `\nWhat the last AI run reported: ${clip(r.lastResult.summary, 400)}` : "";
  const onAlert = r.schedule.kind === "alert" ? "\n\nThis routine runs each time a matching alert arrives: read it with await alert() and decide with plain code." : "";
  const prompt = `A repeating routine called "${r.title}" has worked with AI. Write a small TypeScript script that does the same job without AI.\n\nThe routine's instructions:\n${clip(r.prompt, 2000)}${result}${onAlert}\n\nIf the job needs judgement about new or changing text (summarising, drafting, deciding replies, working out what something means), reply with exactly: NOT SCRIPTABLE\n\n${HELPER_DOCS}\n\n${RULES}\n\n${examplesFor(r)}`;
  const reply = await writeDraft(r.botId, prompt);
  if (isNotScriptable(reply)) {
    changeScript(r.id, (x) => void (x.scriptInfo = { ...x.scriptInfo!, notScriptable: true, note: "Stays on AI: this job needs judgement." }));
    return;
  }
  const refused = save(r.id, extractCode(reply));
  if (refused) changeScript(r.id, (x) => void (x.scriptInfo = { ...x.scriptInfo!, note: `No script saved: ${refused}` }));
}

async function rewrite(r: Routine) {
  const why = r.scriptInfo?.needsRewrite ?? "it failed";
  const prompt = `The saved script for the routine "${r.title}" stopped working (${why}), but the AI just did the job fine.\n\nThe routine's instructions:\n${clip(r.prompt, 2000)}\n\nThe old script:\n${clip(r.script ?? "", 3000)}\n\nWhat the AI did this time: ${clip(r.lastResult?.summary ?? "", 400)}\n\nWrite a fixed script in TypeScript. If this job can't be done reliably as a script, reply with exactly: NOT SCRIPTABLE\n\n${HELPER_DOCS}\n\n${RULES}\n\n${examplesFor(r)}`;
  const reply = await writeDraft(r.botId, prompt);
  if (isNotScriptable(reply)) {
    changeScript(r.id, (x) => {
      x.mode = "ai";
      x.scriptInfo = { ...x.scriptInfo!, notScriptable: true, needsRewrite: undefined, note: "Back on AI: this job can't be done reliably by script." };
    });
    return;
  }
  const refused = save(r.id, extractCode(reply));
  if (refused) changeScript(r.id, (x) => void (x.scriptInfo = { ...x.scriptInfo!, note: `Script not rewritten: ${refused}` }));
}

/** Called when an AI run ends. After the first good AI run DanDroid asks for a script (a routine repeats by nature); after a good run that followed a failed script, for a better one. */
export async function afterAiRun(routineId: string, ok: boolean) {
  const r0 = getRoutine(routineId);
  if (!r0 || inFlight.has(routineId)) return;
  const info = r0.scriptInfo ?? { aiWins: 0, fails: 0 };
  if (!ok) {
    if (info.aiWins) changeScript(routineId, (r) => void (r.scriptInfo!.aiWins = 0));
    return;
  }
  const r = changeScript(routineId, (x) => void (x.scriptInfo!.aiWins += 1))!;
  const i = r.scriptInfo!;
  if (r.forceAi || i.locked || i.notScriptable) return;
  const rewriting = r.mode === "script" && !!r.script && !!i.needsRewrite;
  const learning = r.mode !== "script" && !r.script && !i.asked && i.aiWins >= 1 && !neverScripted(r);
  if (!rewriting && !learning) return;
  inFlight.add(routineId);
  try {
    if (learning) {
      changeScript(routineId, (x) => void (x.scriptInfo!.asked = true));
      await learn(r);
    } else await rewrite(r);
  } catch (e) {
    changeScript(routineId, (x) => void (x.scriptInfo!.note = `Script not written: ${clip(errorText(e), 120)}`));
  } finally {
    inFlight.delete(routineId);
  }
}

/** A script run worked: clear the failure count. */
export function scriptSucceeded(routineId: string) {
  changeScript(routineId, (r) => void (r.scriptInfo = { ...r.scriptInfo!, fails: 0 }));
}

/** A script run failed (threw, timed out or returned nothing). Returns the note for the run. After 3 in a row the routine goes back to AI for good. */
export function scriptFailed(routineId: string, reason: string): string {
  let note = `Script failed: ${clip(reason, 160)}; used AI`;
  changeScript(routineId, (r) => {
    const fails = (r.scriptInfo!.fails ?? 0) + 1;
    if (fails >= 3) {
      r.mode = "ai";
      r.scriptInfo = { ...r.scriptInfo!, fails, locked: true, needsRewrite: undefined, note: "Back on AI for good: the script failed 3 times in a row." };
      note += ". The script failed 3 times in a row, so this routine is back on AI for good";
    } else r.scriptInfo = { ...r.scriptInfo!, fails, needsRewrite: clip(reason, 160), note: `The script failed (${fails} of 3); AI did the job and will rewrite it.` };
  });
  return note;
}

/** One-time catch-up record: routines already looked at after this update. */
const catchUp = collection<{ done?: boolean; checked: string[] }>("script-catch-up", { checked: [] });

/** Routines the AI has already done well at least twice that could be saved code now (no judgement needed). */
export function catchUpCandidates(): Routine[] {
  return listRoutines().filter((r) => {
    const i = r.scriptInfo;
    if (r.script || r.forceAi || i?.asked || i?.notScriptable || i?.locked || neverScripted(r)) return false;
    const wins = listRuns(r.id, 200).filter((x) => x.status === "succeeded" && x.via !== "script").length;
    return wins >= 1;
  });
}

/**
 * After this update, turn the repeating jobs DanDroid has ALREADY done well into saved code, one at a time (a pause
 * between each), instead of waiting for more AI runs. Runs once; every result goes in the "What I did" log.
 */
export async function catchUpScripts(gapMs = 90_000) {
  if (catchUp.get().done) return [];
  const results: { title: string; outcome: string }[] = [];
  for (const r0 of catchUpCandidates()) {
    if (catchUp.get().checked.includes(r0.id) || inFlight.has(r0.id)) continue;
    catchUp.update((c) => void c.checked.push(r0.id));
    inFlight.add(r0.id);
    try {
      changeScript(r0.id, (x) => void (x.scriptInfo = { aiWins: 0, fails: 0, ...x.scriptInfo, asked: true }));
      await learn(getRoutine(r0.id)!);
    } catch (e) {
      changeScript(r0.id, (x) => void (x.scriptInfo!.note = `Script not written: ${clip(errorText(e), 120)}`));
    } finally {
      inFlight.delete(r0.id);
    }
    const r = getRoutine(r0.id);
    const outcome = r?.script ? "now runs by saved code (no AI)" : r?.scriptInfo?.notScriptable ? "stays on AI (needs judgement)" : r?.scriptInfo?.note ?? "no script saved";
    results.push({ title: r0.title, outcome });
    if (!r?.script) logAction({ who: "dandroid", by: "DanDroid", what: `Looked at turning "${r0.title}" into task code`, why: "A repeating job the AI had already done well", tools: ["Task code"], outcome: "skipped", detail: outcome });
    if (gapMs) await new Promise((res) => setTimeout(res, gapMs));
  }
  catchUp.update((c) => void (c.done = true));
  return results;
}
