import { getSecret } from "./secrets.ts";
import { CODE_REPO } from "./selfupdate.ts";

/**
 * Read-only progress for a cloud build, taken from GitHub Actions (the run,
 * its job, the job's steps and their timestamps). It only LOOKS: it never
 * starts, retries, approves or installs anything, and it never changes the
 * status of a build. GitHub "success" is shown as "Build succeeded" only.
 */
const GH = process.env.MAUSDROID_GITHUB_API ?? "https://api.github.com";
const WORKFLOW = "improver.yml";
const JOB_NAME = "build";
/** How many finished earlier runs are looked at for the time estimate. */
const MAX_COMPARABLE = 12;
const MIN_COMPARABLE = 3;

export const TOKEN_CANT_READ = "Steps unavailable: the saved GitHub token can't read Actions";

export interface GhReply {
  status: number;
  json: any;
}
/** Reads one GitHub address (GET only). */
export type GhGet = (path: string) => Promise<GhReply>;

export interface Telemetry {
  buildId: string;
  attempt: number;
  /** ok: the run was read. unmatched / unavailable: nothing more is shown. */
  state: "ok" | "unmatched" | "unavailable";
  /** The plain sentence to show when state is not ok. */
  message?: string;
  runUrl?: string;
  /** Plain run state: "Queued", "Building", "Build succeeded", "Build failed", "Build ended (<result>)". */
  runState?: string;
  stage?: string;
  steps?: { finished: number; total: number; percent: number; label: string; text: string };
  progressUnavailable?: string;
  queueSeconds?: number;
  queueText?: string;
  elapsedSeconds?: number;
  elapsedText?: string;
  eta?: { text: string; basis?: string; lowSeconds?: number; highSeconds?: number; pastEstimate?: boolean; comparable: number; missingStages?: string[] };
  failure?: { step: string; text: string };
}

const SETUP = /^(set up job|complete job|post .*)$/i;
const isSkipped = (s: any) => s.conclusion === "skipped";
/** Steps that count towards progress: all of the build job's steps except GitHub's own setup/teardown and skipped ones. */
export const applicableSteps = (steps: any[]) => steps.filter((s) => !SETUP.test(String(s.name ?? "").trim()) && !isSkipped(s));

const ts = (v: any): number | null => {
  const n = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** "4 min 5 s", "1 h 3 min", "12 s". */
export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`;
}
const fmtRange = (lo: number, hi: number) => {
  const a = fmtDuration(lo);
  const b = fmtDuration(hi);
  return a === b ? `about ${a}` : `${a} to ${b}`;
};

/** Percentile with straight-line steps between values (p from 0 to 1). */
export function percentile(values: number[], p: number): number {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return NaN;
  const i = (v.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return v[lo] + (v[hi] - v[lo]) * (i - lo);
}

/** Takes secrets out of a line of log text. */
export function redactSecrets(text: string, extra: string[] = []): string {
  let t = String(text);
  for (const s of extra) if (s && s.length >= 6) t = t.split(s).join("[removed]");
  return t
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}/g, "[removed]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{10,}/g, "[removed]")
    .replace(/\bsk-[A-Za-z0-9_-]{10,}/g, "[removed]")
    .replace(/\b(?:AKIA|AIza)[A-Za-z0-9_-]{12,}/g, "[removed]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [removed]")
    .replace(/\b([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|auth)[A-Za-z0-9_.-]*)\s*[=:]\s*\S+/gi, "$1=[removed]")
    .replace(/:\/\/[^\s/@:]+:[^\s/@]+@/g, "://[removed]@");
}

const firstLine = (s: string) => String(s ?? "").split(/\r?\n/).map((x) => x.trim()).find(Boolean) ?? "";

const cantRead = (r: GhReply) => r.status === 401 || r.status === 403 || r.status === 404;

/** The step to call "the current stage": the one in progress, else the last finished one. */
function currentStep(steps: any[]): any | undefined {
  const real = applicableSteps(steps);
  return real.find((s) => s.status === "in_progress") ?? real.filter((s) => s.status === "completed").at(-1);
}

/** A finished successful run's timings for each step: seconds from job start to the step starting, and from then to the job ending. */
function stageTimes(job: any): Map<string, { reach: number; remaining: number }> {
  const out = new Map<string, { reach: number; remaining: number }>();
  const js = ts(job?.started_at);
  const je = ts(job?.completed_at);
  if (js == null || je == null) return out;
  for (const s of applicableSteps(job.steps ?? [])) {
    const st = ts(s.started_at);
    if (st == null || out.has(s.name)) continue;
    out.set(s.name, { reach: (st - js) / 1000, remaining: Math.max(0, (je - st) / 1000) });
  }
  return out;
}

/**
 * Works out everything shown for one build from GitHub's replies. `get` only
 * reads. Never throws for GitHub problems: they become plain sentences.
 */
export async function collectTelemetry(buildId: string, attempt: number, get: GhGet, now = Date.now(), repo = CODE_REPO, secrets: string[] = []): Promise<Telemetry> {
  const base: Telemetry = { buildId, attempt, state: "ok" };
  const unavailable = (message: string): Telemetry => ({ ...base, state: "unavailable", message, progressUnavailable: message });
  let list: GhReply;
  try {
    list = await get(`/repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=100`);
  } catch (e) {
    return unavailable(`Progress unavailable: couldn't reach GitHub (${redactSecrets((e as Error).message, secrets)})`);
  }
  if (cantRead(list)) return unavailable(TOKEN_CANT_READ);
  if (list.status < 200 || list.status >= 300) return unavailable(`Progress unavailable: GitHub said HTTP ${list.status}`);
  const runs: any[] = Array.isArray(list.json?.workflow_runs) ? list.json.workflow_runs : [];
  const name = `Improve ${buildId}`;
  const matches = runs.filter((r) => String(r.display_title ?? r.name ?? "").trim() === name);
  if (matches.length !== 1) {
    const why = matches.length === 0 ? `no run is named "${name}"` : `${matches.length} runs are named "${name}" (more than one attempt), and I won't guess which is this one`;
    return { ...base, state: "unmatched", message: `Run not matched: ${why}`, progressUnavailable: `Progress unavailable: run not matched (${why})` };
  }
  const run = matches[0];
  base.runUrl = run.html_url;

  let jr: GhReply;
  try {
    jr = await get(`/repos/${repo}/actions/runs/${run.id}/jobs`);
  } catch (e) {
    return { ...base, ...unavailable(`Progress unavailable: couldn't reach GitHub (${redactSecrets((e as Error).message, secrets)})`) };
  }
  if (cantRead(jr)) return { ...base, ...unavailable(TOKEN_CANT_READ) };
  const jobs: any[] = Array.isArray(jr.json?.jobs) ? jr.json.jobs : [];
  const job = jobs.find((j) => j.name === JOB_NAME) ?? jobs[0];

  // Run state in plain words. GitHub's "success" is only ever "Build succeeded".
  const done = run.status === "completed";
  const failed = done && run.conclusion !== "success";
  base.runState = !done ? (job && ts(job.started_at) != null ? "Building" : "Queued") : run.conclusion === "success" ? "Build succeeded" : run.conclusion === "failure" ? "Build failed" : `Build ended (${run.conclusion ?? "no result"})`;

  // Timing: queue and execution are kept apart.
  const created = ts(run.created_at);
  const jobStart = ts(job?.started_at);
  const jobEnd = ts(job?.completed_at);
  if (jobStart != null) {
    if (created != null) {
      base.queueSeconds = Math.max(0, (jobStart - created) / 1000);
      base.queueText = `Queue time: ${fmtDuration(base.queueSeconds)}`;
    }
    const end = done && jobEnd != null ? jobEnd : now;
    base.elapsedSeconds = Math.max(0, (end - jobStart) / 1000);
    base.elapsedText = `${done ? "Build time" : "Elapsed time"}: ${fmtDuration(base.elapsedSeconds)}`;
  } else if (created != null) {
    base.queueSeconds = Math.max(0, (now - created) / 1000);
    base.queueText = `Queue time: ${fmtDuration(base.queueSeconds)}`;
    base.elapsedText = "Elapsed time unavailable";
  }

  // Steps and progress.
  const allSteps: any[] = Array.isArray(job?.steps) ? job.steps : [];
  const tracked = applicableSteps(allSteps);
  if (!job || !tracked.length) {
    base.progressUnavailable = "Progress unavailable: no steps returned for this run yet";
  } else {
    const finished = tracked.filter((s) => s.status === "completed").length;
    const percent = Math.round((finished / tracked.length) * 100);
    base.steps = { finished, total: tracked.length, percent, label: "step progress (of tracked steps)", text: `${finished} of ${tracked.length} applicable tracked steps finished` };
    base.stage = currentStep(allSteps)?.name;
  }

  if (failed) {
    const bad = tracked.find((s) => s.conclusion === "failure") ?? tracked.find((s) => s.conclusion === "cancelled" || s.conclusion === "timed_out");
    if (bad) {
      let line = "";
      try {
        const an = await get(`/repos/${repo}/check-runs/${job.id}/annotations`);
        if (an.status >= 200 && an.status < 300 && Array.isArray(an.json)) {
          const hit = an.json.find((a: any) => a.annotation_level === "failure" && firstLine(a.message)) ?? an.json.find((a: any) => firstLine(a.message));
          line = hit ? redactSecrets(firstLine(hit.message), secrets) : "";
        }
      } catch {
        /* no log lines */
      }
      base.failure = { step: bad.name, text: line ? `Failed step: ${bad.name}. First error: ${line}` : `Failed step: ${bad.name} (log needs sign-in)` };
    }
    return base;
  }
  if (done) return base;

  // ETA from earlier runs that are comparable: same workflow file, same job name, finished successfully, same stage reached.
  if (jobStart == null || !base.stage) {
    base.eta = { text: `ETA unavailable: 0 of ${MIN_COMPARABLE} comparable runs`, comparable: 0 };
    return base;
  }
  const stage = base.stage;
  const stageStep = tracked.find((s) => s.name === stage);
  const stageStart = ts(stageStep?.started_at);
  const sinceStage = stageStart != null ? Math.max(0, (now - stageStart) / 1000) : 0;
  // The list is already only this workflow file (improver.yml).
  const others = runs.filter((r) => r.id !== run.id && r.status === "completed" && r.conclusion === "success").slice(0, MAX_COMPARABLE);
  const times: Map<string, { reach: number; remaining: number }>[] = [];
  for (const o of others) {
    try {
      const r = await get(`/repos/${repo}/actions/runs/${o.id}/jobs`);
      const j = (Array.isArray(r.json?.jobs) ? r.json.jobs : []).find((x: any) => x.name === (job.name ?? JOB_NAME) && x.conclusion === "success");
      if (r.status === 200 && j) times.push(stageTimes(j));
    } catch {
      /* skip this one */
    }
  }
  const counts = tracked.map((s) => ({ name: s.name as string, n: times.filter((t) => t.has(s.name)).length }));
  const at = times.map((t) => t.get(stage)).filter(Boolean) as { reach: number; remaining: number }[];
  if (at.length < MIN_COMPARABLE) {
    const missing = counts.filter((c) => c.n < MIN_COMPARABLE).map((c) => c.name);
    base.eta = { text: `ETA unavailable: ${at.length} of ${MIN_COMPARABLE} comparable runs at "${stage}"${missing.length ? `. Stages without enough runs: ${missing.join(", ")}` : ""}`, comparable: at.length, missingStages: missing };
    return base;
  }
  const rem = at.map((a) => a.remaining);
  const lo = percentile(rem, 0.25) - sinceStage;
  const hi = percentile(rem, 0.75) - sinceStage;
  const basis = `Based on ${at.length} comparable successful runs of ${WORKFLOW} at the same stage.`;
  if (hi <= 0) {
    // Past the estimate: say what is known, don't stretch the estimate without new evidence.
    base.eta = { text: `Taking longer than the estimate. ${base.elapsedText ?? ""}${base.elapsedText ? ". " : ""}Last confirmed state: ${stage}`.trim(), basis, pastEstimate: true, comparable: at.length };
    return base;
  }
  const low = Math.max(0, lo);
  base.eta = { text: `About ${fmtRange(low, hi)} left`, basis, lowSeconds: low, highSeconds: hi, comparable: at.length };
  return base;
}

/** Real GitHub reads with the saved token (read-only: GET only; the token is never returned or logged). */
export async function buildTelemetry(buildId: string, attempt = 1): Promise<Telemetry> {
  const token = getSecret("github");
  if (!token) return { buildId, attempt, state: "unavailable", message: "Steps unavailable: no GitHub token is saved (Settings → Memory → GitHub token)", progressUnavailable: "Progress unavailable: no GitHub token is saved" };
  const get: GhGet = async (p) => {
    const r = await fetch(`${GH}${p}`, { method: "GET", headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "DanDroid-improver" }, signal: AbortSignal.timeout(20_000) });
    let json: any = null;
    try {
      json = await r.json();
    } catch {
      /* not JSON */
    }
    return { status: r.status, json };
  };
  return collectTelemetry(buildId, attempt, get, Date.now(), CODE_REPO, [token]);
}
