import vm from "node:vm";
import { writeDraft } from "./agent.ts";
import { getRoutine, changeScript, type Routine, type Run } from "./routines.ts";
import { nodeFetch } from "./net-fetch.ts";
import { notifyUser } from "./notify.ts";
import * as calendar from "./calendar.ts";
import { describe as describeFile, getFile, readText } from "./files.ts";
import { fmtLong, localParts } from "./time.ts";
import { clip, errorText, now } from "./util.ts";

/**
 * Script routines: a repeating job that the AI has done well twice is turned
 * into a short saved JavaScript script, so later runs need no AI at all.
 *
 * The script runs in a locked-down Node `vm` context: no require, process,
 * fs or network of its own, no eval, a 20-second limit, and only the helpers
 * below. None of them sends, posts, pays, deletes or changes anything, so a
 * script can never get around the person's approvals.
 */
export const SCRIPT_TIME_LIMIT_MS = 20_000;
export const SCRIPT_RESULT_MAX = 2000;
const MAX_SCRIPT_CHARS = 6000;
const MAX_FETCHES = 10;
const MAX_FETCH_CHARS = 200_000;
const MAX_NOTIFIES = 3;

// ---------------- Safety checks ----------------

const SECRET_LIKE: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bAKIA[0-9A-Z]{12,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{20,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /(api[_-]?key|secret|passw(or)?d|passwd|token|auth)["']?\s*[:=]\s*["'`][^"'`\s]{6,}["'`]/i,
  /[?&](api[_-]?key|key|token|access_token|password|secret|auth)=[A-Za-z0-9._~%-]{8,}/i,
  /:\/\/[^/\s:@]+:[^/\s@]+@/,
  /["'`][A-Za-z0-9+/_=-]{32,}["'`]/,
];

/** A short reason if the script shouldn't be saved, otherwise null. */
export function scriptProblem(code: string): string | null {
  if (!code.trim()) return "The script is empty.";
  if (code.length > MAX_SCRIPT_CHARS) return "The script is too long.";
  if (SECRET_LIKE.some((re) => re.test(code))) return "The script contains something that looks like a key or password.";
  return null;
}

// ---------------- The sandbox ----------------

type Helper = (...args: any[]) => unknown;

/** Runs `code` (the body of an async function) with only `helpers`. Resolves to its result text; throws a short, plain reason. */
export async function runSandboxed(code: string, helpers: Record<string, Helper>, limitMs = SCRIPT_TIME_LIMIT_MS): Promise<string> {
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
      });
    }
  } catch (e: any) {
    if (e?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT" || /timed out/i.test(String(e?.message))) throw new Error(timeoutMsg);
    throw new Error(clip(String(e?.message ?? e).replace(/^Error:\s*/, ""), 200));
  } finally {
    wake = null;
  }
}

/** The helpers a routine script gets. Read-only, plus telling the person. */
export function makeHelpers(r: Pick<Routine, "id" | "botId" | "title">): Record<string, Helper> {
  let fetches = 0;
  let notifies = 0;
  const get = async (url: unknown) => {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) throw new Error("fetch needs an http(s) address");
    if (++fetches > MAX_FETCHES) throw new Error(`a script may fetch at most ${MAX_FETCHES} pages`);
    const res = await nodeFetch(url, { method: "GET", signal: AbortSignal.timeout(15_000) });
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
    notify: async (title, body) => {
      if (++notifies > MAX_NOTIFIES) throw new Error(`a script may send at most ${MAX_NOTIFIES} notifications`);
      await notifyUser({ title: clip(String(title ?? r.title), 120), body: clip(String(body ?? ""), 400), botId: r.botId, priority: "normal", type: "routine-result", source: r.title, routineId: r.id });
      return true;
    },
  };
}

export const runScript = (r: Routine, limitMs = SCRIPT_TIME_LIMIT_MS) => runSandboxed(r.script ?? "", makeHelpers(r), limitMs);

// ---------------- Choosing and learning ----------------

/** Jobs about new text: summarising, drafting, deciding replies. These always stay on AI. */
const JUDGEMENT = /\b(summari[sz]e|summary|summaries|draft|compose|write|rewrite|reply|replies|respond|decide|review|analy[sz]e|suggest|recommend|translate|explain|brainstorm|prioriti[sz]e|triage|proofread)\b/i;

/** Whether a routine runs by script right now. */
export function usesScript(r: Routine, trigger: Run["trigger"]): boolean {
  return r.mode === "script" && !!r.script && !r.forceAi && !r.scriptInfo?.locked && trigger !== "retry" && trigger !== "decision" && trigger !== "context" && r.schedule.kind !== "alert";
}

const HELPER_DOCS = `Helpers (all async except where noted; use await):
- fetchText(url) -> page text (GET only)
- fetchJson(url) -> parsed JSON (GET only)
- calendarList() -> { calendars, problems }
- calendarBusy(fromISO, toISO) -> { busy, event? }
- readFile(fileId) -> text of a file DanDroid already holds
- now() -> current time as an ISO string; localParts(iso?) -> { hm, wd, ymd }; fmtLong(iso?) -> readable date and time
- notify(title, body) -> sends the person a DanDroid notification`;

const RULES = `Rules: write the BODY of an async function in plain JavaScript (no function wrapper, no imports). Use only the helpers above: there is no require, process, fs, fetch, setTimeout or eval. Be deterministic, read-only plus notify: never send messages or emails, post, pay, delete or change anything. Never put keys, passwords or tokens in the code. Keep it short. End with: return "<one or two plain sentences saying what you did>". Reply with ONLY the code (a code block is fine), no explanation.`;

const isNotScriptable = (text: string) => /not\s+scriptable/i.test(text.slice(0, 200));

/** Pulls the code out of an AI reply. */
export function extractCode(text: string): string {
  const m = text.match(/```(?:javascript|js|node)?\s*\n([\s\S]*?)```/i);
  return (m ? m[1] : text).trim();
}

/** Saves a script the AI wrote after checking it. Returns a short reason if it was refused. */
function save(rid: string, code: string): string | null {
  const problem = scriptProblem(code);
  if (problem) return problem;
  try {
    new vm.Script(`(async () => {\n${code}\n})`);
  } catch (e) {
    return `The script isn't valid JavaScript (${clip(errorText(e), 80)}).`;
  }
  changeScript(rid, (r) => {
    const keepAi = r.forceAi || r.scriptInfo?.locked;
    r.script = code;
    if (!keepAi) r.mode = "script";
    r.scriptInfo = { ...r.scriptInfo!, needsRewrite: undefined, note: keepAi ? r.scriptInfo?.note : "Now runs by script (no AI)." };
  });
  return null;
}

/** Why this routine is never turned into a script (no AI call needed), or null. */
export function neverScripted(r: Routine): string | null {
  if (r.system) return "built-in routine";
  if (r.schedule.kind === "alert") return "it reacts to new alerts";
  if (r.schedule.conditions) return "it has a condition that needs judgement";
  if (JUDGEMENT.test(`${r.title} ${r.prompt}`)) return "it needs judgement on new text";
  return null;
}

const inFlight = new Set<string>();

async function learn(r: Routine) {
  const result = r.lastResult?.summary ? `\nWhat the last AI run reported: ${clip(r.lastResult.summary, 400)}` : "";
  const prompt = `A repeating routine called "${r.title}" has worked twice with AI. Write a small JavaScript script that does the same job without AI.\n\nThe routine's instructions:\n${clip(r.prompt, 2000)}${result}\n\nIf the job needs judgement about new or changing text (summarising, drafting, deciding replies, working out what something means), reply with exactly: NOT SCRIPTABLE\n\n${HELPER_DOCS}\n\n${RULES}`;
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
  const prompt = `The saved script for the routine "${r.title}" stopped working (${why}), but the AI just did the job fine.\n\nThe routine's instructions:\n${clip(r.prompt, 2000)}\n\nThe old script:\n${clip(r.script ?? "", 3000)}\n\nWhat the AI did this time: ${clip(r.lastResult?.summary ?? "", 400)}\n\nWrite a fixed script. If this job can't be done reliably as a script, reply with exactly: NOT SCRIPTABLE\n\n${HELPER_DOCS}\n\n${RULES}`;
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

/** Called when an AI run ends. After two good AI runs DanDroid asks for a script; after a good run that followed a failed script, for a better one. */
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
  const learning = r.mode !== "script" && !r.script && !i.asked && i.aiWins >= 2 && !neverScripted(r);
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
