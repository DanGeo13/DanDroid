import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomBytes } from "node:crypto";
import { config } from "../config.ts";
import { bridge, bridgeAvailable } from "../bridge.ts";
import { openaiTurn } from "../providers/openai.ts";
import { settings, updateSettings } from "../settings.ts";
import { collection } from "../store.ts";
import type { ModelRequest, ModelTurn } from "../types.ts";
import { LEVELS } from "./orchestrator.ts";
import { worldOverview } from "./world.ts";
import { FAMILIES, ROUTES, identifyFamily, type Family, type Intent } from "./router.ts";
import { wizardRunning } from "./test-lock.ts";

const MiB = 2 ** 20;

export interface ExpertPrefs {
  enabled: boolean;
  routing: "auto" | "manual";
  manual?: string;
  external: "explicit" | "blocked";
  workflowReviewer?: "claude" | "chatgpt";
  maxMemoryMiB: number;
  disabled: string[];
  responsibilities: Partial<Record<Intent, Family>>;
  /** Which model fills each expert role (roles.ts). Unset: measured results, then the defaults. */
  roles?: Partial<Record<"planner" | "executor" | "inspector" | "synthesiser", Family>>;
  /** Seconds a specialist stays loaded after its work, so the next step using it doesn't reload. 0: unload at once. */
  keepWarmSeconds?: number;
  /** A sample of your own writing, pasted in Settings: the skills benchmark checks models write like it. */
  styleSample?: string;
}
export const prefs = (): ExpertPrefs => {
  const p: ExpertPrefs = { enabled: true, routing: "auto", external: "explicit", maxMemoryMiB: 4608, disabled: [], responsibilities: {}, ...settings().experts };
  // Claude Code was removed in 0.17.87: a saved "claude" reviewer is ChatGPT now.
  if (p.workflowReviewer) p.workflowReviewer = "chatgpt";
  return p;
};

const isId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
export function savePrefs(input: Omit<Partial<ExpertPrefs>, "workflowReviewer"> & { workflowReviewer?: ExpertPrefs["workflowReviewer"] | null }) {
  forgetLook(); // a switched-on model or a new memory limit is looked at again
  const current = prefs();
  if (typeof input.enabled === "boolean") current.enabled = input.enabled;
  if (input.routing === "auto" || input.routing === "manual") current.routing = input.routing;
  if (isId(input.manual) || input.manual === "") current.manual = input.manual || undefined;
  if (input.external === "explicit" || input.external === "blocked") current.external = input.external;
  // Claude Code was removed in 0.17.87: ChatGPT is the reviewer.
  if (input.workflowReviewer === "claude" || input.workflowReviewer === "chatgpt") current.workflowReviewer = "chatgpt";
  if (input.workflowReviewer === null) delete current.workflowReviewer;
  if (Number.isFinite(input.maxMemoryMiB)) current.maxMemoryMiB = Math.round(Math.max(1024, Math.min(8192, input.maxMemoryMiB!)));
  if (Array.isArray(input.disabled)) current.disabled = [...new Set(input.disabled.filter(isId))].slice(0, 250);
  if (typeof input.styleSample === "string") {
    const sample = input.styleSample.replace(/\r/g, "").trim().slice(0, 2000);
    if (sample) current.styleSample = sample;
    else delete current.styleSample;
  }
  if (Number.isFinite(input.keepWarmSeconds)) current.keepWarmSeconds = Math.round(Math.max(0, Math.min(300, input.keepWarmSeconds!)));
  if (input.roles && typeof input.roles === "object") {
    current.roles = Object.fromEntries(Object.entries(input.roles).filter(
      ([role, family]) => ["planner", "executor", "inspector", "synthesiser"].includes(role) && Object.hasOwn(FAMILIES, family as string),
    )) as ExpertPrefs["roles"];
  }
  if (input.responsibilities && typeof input.responsibilities === "object") {
    current.responsibilities = Object.fromEntries(Object.entries(input.responsibilities).filter(
      ([intent, family]) => Object.hasOwn(ROUTES, intent) && Object.hasOwn(FAMILIES, family),
    ));
  }
  // "On" is the default, not a choice: it's stored only once you set it, so workflow supervision (which starts when
  // you turn specialists on yourself) isn't switched on by changing another specialist setting.
  const { enabled, ...rest } = current;
  const chosen = typeof input.enabled === "boolean" || typeof settings().experts?.enabled === "boolean";
  updateSettings((s) => void (s.experts = chosen ? current : rest));
  return current;
}

export type Slot = { state: "off" | "loading" | "ready" | "stopped"; model: string | null; port: number; error?: string; rssBytes?: number };
export type Phone = Slot & {
  available: boolean; ramFree: number; ramTotal: number; lowMemory?: boolean;
  expert: Slot; decision?: Slot;
  device?: { thermalStatus?: number; batteryPct?: number; charging?: boolean; powerSave?: boolean; chargeMicroAh?: number };
};
export interface FileEntry { id: string; name: string; size: number; metadata?: Record<string, unknown>; error?: string }
export interface SmokeResult {
  at: string; text: boolean; tools: boolean; vision: boolean; error?: string; toolError?: string; projector?: string;
}
export interface BenchmarkResult {
  at: string; passed: number; total: number; score: number | null;
  scores: Partial<Record<Intent, number>>;
  dimensions: Record<string, number | null>;
  medianMs: number;
  peakRssBytes: number | null;
  chargeMicroAh: number | null;
  cases: { id: string; passed: boolean; ms: number }[];
}
interface RunMetric { id: string; at: string; ok: boolean; ms: number; tokensPerSecond?: number; rssBytes?: number; failure?: string }
const results = collection<{ smoke: Record<string, SmokeResult>; bench: Record<string, BenchmarkResult>; runs: RunMetric[] }>(
  "expert-results", { smoke: {}, bench: {}, runs: [] },
);
const stamp = (text: string) => createHash("sha256").update(text).digest("hex");

export const phone = () => bridge<Phone>("/local-model/status", {}, 8000);
export async function discover(refresh = false) {
  const tree = settings().localModel?.folder ?? "";
  const found = await bridge<{ models: FileEntry[] }>("/local-model/experts", { tree, refresh });
  const saved = results.get();
  const p = prefs();
  const list = found.models.map((file) => {
    const family = identifyFamily(file.metadata ?? {}, file.name);
    const projector = /mmproj/i.test(file.name) || file.metadata?.["general.architecture"] === "clip";
    const visualParts = family === "gemma" ? found.models.filter((f) => !f.error &&
      (/mmproj/i.test(f.name) || f.metadata?.["general.architecture"] === "clip")) : [];
    const matching = visualParts.filter((f) => /gemma[-_ .]*4.*e2b|e2b.*gemma[-_ .]*4/i.test(f.name));
    const visionFile = matching.length === 1 ? matching[0] : visualParts.length === 1 ? visualParts[0] : undefined;
    const key = stamp([config.apkVersion, file.id, visionFile?.id ?? ""].join(":"));
    const validation = saved.smoke[key];
    const bench = saved.bench[key];
    const runs = saved.runs.filter((run) => run.id === key);
    const last = runs.at(-1);
    return {
      ...file, family, projector, visionFile: visionFile?.id, visionBytes: visionFile?.size ?? 0, key,
      enabled: !p.disabled.includes(file.id), text: Boolean(validation?.text), tools: Boolean(validation?.tools),
      vision: Boolean(validation?.vision), validation, bench, scores: bench?.scores,
      stats: { runs: runs.length, successful: runs.filter((r) => r.ok).length, last, recentFailures: runs.filter((r) => !r.ok).slice(-3) },
    };
  });
  const usable = list.some((m) => m.family && !m.projector && !m.error && m.enabled && m.text);
  looks.set({ usable, apk: config.apkVersion, at: new Date().toISOString() });
  return list;
}
export type Expert = Awaited<ReturnType<typeof discover>>[number];
/**
 * What the last look at the phone's files found: whether any specialist is switched on and has passed its text test.
 * Kept across restarts (for the same app version), so a phone without usable specialists never waits for the check.
 */
const looks = collection<{ usable?: boolean; apk?: string; at?: string }>("expert-look", {});
const lastUsable = () => { const l = looks.get(); return l.apk === config.apkVersion ? l.usable : undefined; };
const forgetLook = () => looks.set({});
/** Specialist models really loaded (not reused) since the engine started: a turn compares before and after. */
let loads = 0;
export const expertLoads = () => loads;
/**
 * Whether typed chat should try the specialists at all: they're on, this is the Android app, and some model has
 * passed its text test. Cheap (no call to the phone), so a phone without specialists keeps its usual path untouched.
 */
/**
 * App versions before 0.19.6 close completely when a specialist is stopped to switch models (the runner's output
 * reader in LocalModel.kt didn't expect the stream to close). On those, specialists don't run at all.
 */
export const RUNNER_FIX_APK = "0.19.6";
export function runnerSafe(version = config.apkVersion) {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!parts) return true; // a development build
  const [a, b, c] = parts.slice(1).map(Number);
  return a * 1e6 + b * 1e3 + c >= 19_006;
}
export const RUNNER_UPDATE = `Update the DanDroid app to ${RUNNER_FIX_APK} or later to test or use specialists. Older versions can close when a model is switched.`;
// A saved test result can belong to a file that's gone or to an older app version, so once a look at the phone has
// found no usable specialist, typed chat skips them (no slow check every turn) until a test, a setting or the next
// look changes that.
export const specialistsReady = () => !wizardRunning() && runnerSafe() && prefs().enabled && bridgeAvailable() && lastUsable() !== false && Object.values(results.get().smoke).some((r) => r?.text);
export const saveSmoke = (key: string, smoke: SmokeResult) => {
  forgetLook();
  results.update((s) => void (s.smoke[key] = smoke));
};
export const saveBench = (key: string, benchmark: BenchmarkResult) => results.update((s) => void (s.bench[key] = benchmark));

export async function status(refresh = false) {
  const base = { prefs: prefs(), families: FAMILIES, routes: ROUTES, levels: LEVELS, world: worldOverview(), folderGranted: Boolean(settings().localModel?.folder) };
  if (!bridgeAvailable()) return { ...base, models: [], error: "Specialists need the Android app." };
  try {
    const st = await phone();
    if (!st.expert) return { ...base, models: [], error: "This app version needs an update to run specialists." };
    if (!st.available) return { ...base, models: [], error: "The app has no native model runner." };
    return { ...base, ...runnerSafe() ? {} : { error: RUNNER_UPDATE }, models: await discover(refresh), runner: st.expert, device: st.device, ramFree: st.ramFree, ramTotal: st.ramTotal };
  } catch {
    return { ...base, models: [], error: "Couldn't read the phone's model folder. Check the folder permission and try again." };
  }
}

type Profile = { contextSize: number; threads: number; batch: number; microBatch: number; maxBytes: number };
export function profile(st: Phone, maxMemoryMiB: number, conservative = false, minContext = 0): Profile {
  const constrained = conservative || st.device?.powerSave || (st.device?.thermalStatus ?? 0) >= 2 ||
    (st.device?.batteryPct ?? 100) < 25 && !st.device?.charging || st.ramFree < 4700 * MiB || maxMemoryMiB < 4000;
  return {
    contextSize: constrained ? 2048 : minContext > 4096 && st.ramFree >= 6000 * MiB ? 8192 : 4096,
    threads: constrained ? 2 : 4,
    batch: constrained ? 64 : 128,
    microBatch: constrained ? 32 : 64,
    maxBytes: maxMemoryMiB * MiB,
  };
}

type Inference = {
  model: Expert;
  profile: Profile;
  infer: (request: Omit<ModelRequest, "model" | "onText" | "signal" | "local">, maxTokens?: number) => Promise<ModelTurn>;
};

// Each job owns the one specialist process until its final inference ends. After a successful job the model stays
// loaded for keepWarmSeconds (default 45), so a team's next step with the same model doesn't reload it; then, or on
// any failure, or when another model or the ordinary on-phone AI needs the slot, it's unloaded.
let queue: Promise<unknown> = Promise.resolve();
let active: AbortController | undefined;
type Warm = { id: string; port: number; apiKey: string; timer?: ReturnType<typeof setTimeout> };
let warm: Warm | undefined;
const keepWarmMs = () => (prefs().keepWarmSeconds ?? 45) * 1000;
function coolDown() {
  if (warm?.timer) clearTimeout(warm.timer);
  warm = undefined;
}
/** Stops a specialist kept loaded between steps (not one that is working), so another model can use the slot. */
export async function releaseSpecialist() {
  if (!warm || active) return;
  coolDown();
  await serial(() => bridge("/local-model/expert/stop", {}, 12_000)).catch(() => {});
}
let depth = 0;
let queueGeneration = 0;
function serial<T>(fn: () => Promise<T>) {
  if (depth >= 8) return Promise.reject(new Error("The on-phone model queue is full."));
  depth++;
  const next = queue.then(fn).finally(() => depth--);
  queue = next.catch(() => {});
  return next;
}

export function unload() {
  queueGeneration++;
  coolDown();
  active?.abort();
  const pending = queue.then(() => bridge("/local-model/expert/stop", {}));
  queue = pending.catch(() => {});
  return pending;
}

export function onExpert<T>(
  file: Expert,
  options: { signal?: AbortSignal; vision?: boolean; check?: boolean; conservative?: boolean; minContext?: number },
  job: (session: Inference) => Promise<T>,
): Promise<T> {
  const deadline = AbortSignal.timeout(15 * 60_000);
  const queuedAt = queueGeneration;
  return serial(async () => {
    if (queuedAt !== queueGeneration) throw new Error("The queued model request was cancelled.");
    options.signal?.throwIfAborted();
    deadline.throwIfAborted();
    if (!file.family || file.error || !file.size) throw new Error("Choose a recognised specialist with a readable GGUF file.");
    if (!runnerSafe()) throw new Error(RUNNER_UPDATE);
    const local = new AbortController();
    active = local;
    const stop = () => local.abort();
    deadline.addEventListener("abort", stop, { once: true });
    options.signal?.addEventListener("abort", stop, { once: true });
    const started = Date.now();
    let loaded = false;
    let port = 0;
    let apiKey = randomBytes(32).toString("hex");
    let keep = false;
    let peakRss: number | undefined;
    let tokens = 0;
    let generationMs = 0;
    let failure: string | undefined;
    try {
      const st = await phone();
      if (!st.available || !st.expert) throw new Error("Specialists need the updated Android app.");
      if (st.lowMemory || (st.device?.thermalStatus ?? 0) >= 3) throw new Error("The phone is too hot or low on memory.");
      if (st.state === "ready" || st.state === "loading" || st.decision?.state === "ready" || st.decision?.state === "loading") {
        throw new Error("Another on-phone model is running. Stop it before using specialists.");
      }
      const cfg = profile(st, prefs().maxMemoryMiB, options.conservative, options.minContext);
      const modelContext = file.metadata?.[`${file.metadata["general.architecture"]}.context_length`];
      if (typeof modelContext === "number" && modelContext >= 1024) cfg.contextSize = Math.min(cfg.contextSize, modelContext);
      const projector = options.vision ? file.visionFile : undefined;
      local.signal.throwIfAborted();
      const reuse = warm && warm.id === `${file.id}:${projector ?? ""}` && !options.check &&
        st.expert.state === "ready" && st.expert.model === file.id && st.expert.port === warm.port ? warm : undefined;
      if (warm?.timer) clearTimeout(warm.timer);
      if (reuse) apiKey = reuse.apiKey;
      else if (warm || st.expert.state === "ready" || st.expert.state === "loading") {
        warm = undefined;
        await bridge("/local-model/expert/stop", {}, 12_000);
      }
      warm = undefined;
      loaded = true;
      if (!reuse) loads++;
      if (!reuse) await bridge("/local-model/expert/start", { ...cfg, tree: settings().localModel?.folder ?? "", id: file.id, projector, check: options.check, apiKey });
      const until = Date.now() + (options.check ? 180_000 : 100_000);
      for (;;) {
        local.signal.throwIfAborted();
        const ready = await phone();
        if (ready.lowMemory || (ready.device?.thermalStatus ?? 0) >= 3) throw new Error("The phone became too hot or low on memory.");
        if (ready.expert.model === file.id && ready.expert.state === "ready" &&
            ready.expert.port >= 8800 && ready.expert.port <= 8820 && Number.isInteger(ready.expert.port)) {
          port = ready.expert.port;
          break;
        }
        if (ready.expert.state === "off" || ready.expert.state === "stopped") throw new Error(ready.expert.error || "The native runner couldn't load this model.");
        if (Date.now() > until) throw new Error("Loading the specialist timed out.");
        await delay(400, undefined, { signal: local.signal });
      }
      const result = await job({ model: file, profile: cfg, infer: async (req, maxTokens = 512) => {
        local.signal.throwIfAborted();
        const at = Date.now();
        const timed = new AbortController();
        // Why it was stopped, so the message can say so.
        let why = "it was stopped";
        const abort = (reason?: string) => { if (!timed.signal.aborted && reason) why = reason; timed.abort(); };
        // Longer replies (a reasoning model's thinking counts) get longer: about 5 tokens a second, at least 90 s.
        const limitMs = Math.max(90_000, maxTokens * 200);
        const timer = setTimeout(() => abort(`it took longer than ${Math.round(limitMs / 1000)} seconds`), limitMs);
        const cancelled = () => abort("it was cancelled");
        local.signal.addEventListener("abort", cancelled, { once: true });
        let pendingCheck = false;
        const check = async () => {
          if (pendingCheck) return;
          pendingCheck = true;
          try {
            const now = await phone();
            peakRss = Math.max(peakRss ?? 0, now.expert.rssBytes ?? 0) || undefined;
            if (now.expert.model !== file.id || now.expert.state !== "ready") abort("the model runner stopped");
            else if (now.lowMemory) abort("the phone ran low on memory");
            else if ((now.device?.thermalStatus ?? 0) >= 3) abort("the phone got too hot");
            else if ((now.expert.rssBytes ?? 0) > cfg.maxBytes) abort(`it used more than the Maximum model memory setting (${(cfg.maxBytes / 1e9).toFixed(1)} GB)`);
          } catch {
            abort("DanDroid lost contact with the model runner");
          } finally {
            pendingCheck = false;
          }
        };
        const monitor = setInterval(() => void check(), 3000);
        try {
          await check();
          const turn = await openaiTurn({ ...req, model: file.id, signal: timed.signal, onText: () => {}, local: { maxTokens, temperature: options.conservative ? 0 : 0.2 } }, `http://127.0.0.1:${port}/v1`, apiKey);
          generationMs += Date.now() - at;
          tokens += turn.usage?.output ?? 0;
          return turn;
        } catch {
          throw new Error(timed.signal.aborted ? `The answer was stopped because ${why}.` : "The model runner couldn't finish inference.");
        } finally {
          clearInterval(monitor);
          clearTimeout(timer);
          local.signal.removeEventListener("abort", cancelled);
        }
      } });
      keep = !options.check && keepWarmMs() > 0;
      if (keep) {
        const held: Warm = { id: `${file.id}:${projector ?? ""}`, port, apiKey };
        held.timer = setTimeout(() => {
          if (warm !== held) return;
          warm = undefined;
          void serial(() => bridge("/local-model/expert/stop", {}, 12_000)).catch(() => {});
        }, keepWarmMs());
        held.timer.unref?.();
        warm = held;
      }
      return result;
    } catch (e) {
      failure = local.signal.aborted ? "Cancelled or timed out." : e instanceof Error ? e.message.slice(0, 240) : "Inference failed.";
      throw e;
    } finally {
      if (loaded && !keep) {
        try { await bridge("/local-model/expert/stop", {}, 12_000); } catch { failure ??= "Couldn't unload the specialist."; }
      }
      active = undefined;
      deadline.removeEventListener("abort", stop);
      options.signal?.removeEventListener("abort", stop);
      results.update((s) => {
        s.runs.push({ id: file.key, at: new Date().toISOString(), ok: !failure, failure, ms: Date.now() - started,
          tokensPerSecond: tokens && generationMs ? tokens * 1000 / generationMs : undefined, rssBytes: peakRss });
        s.runs = s.runs.slice(-250);
      });
    }
  });
}
