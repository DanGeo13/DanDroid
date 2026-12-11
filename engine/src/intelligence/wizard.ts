// The model setup wizard: tests every on-phone specialist one after another, with nothing else using the model
// runner. It pauses the other on-phone AIs, shows which model and which step is running, how far along it is and
// roughly how long is left, alerts you when a step is slow, and stops a stuck step after a time limit. A model that
// passes leads straight on to the next; a problem pauses the wizard until you retry, skip or stop.
import { bridge, bridgeAvailable } from "../bridge.ts";
import { notifyUser } from "../notify.ts";
import { settings } from "../settings.ts";
import { stopTest, testInstalled, testPhases, testRunning } from "./benchmark.ts";
import { discover, phone, RUNNER_UPDATE, runnerSafe, unload, type Expert } from "./lifecycle.ts";
import { FAMILIES } from "./router.ts";
import { runSkills, SKILL_CASES, SKILLS } from "./skills-bench.ts";
import { setWizardRunning } from "./test-lock.ts";

export type ModelState = "waiting" | "testing" | "passed" | "failed" | "skipped";
export interface WizardModel {
  id: string; name: string; file: string; phases: string[];
  state: ModelState; ms?: number; error?: string; warning?: string; tools?: boolean; vision?: boolean;
  /** Skills benchmark: the scores, in one line. */
  note?: string;
}
/** "check": the quick compatibility check. "skills": the skills benchmark (skills-bench.ts), which takes longer. */
export type WizardMode = "check" | "skills";
export interface WizardStatus {
  state: "idle" | "running" | "problem" | "done" | "stopped";
  mode: WizardMode;
  startedAt?: string; finishedAt?: string;
  models: WizardModel[];
  current: number | null;
  phase: { index: number; name: string; startedAt: string; elapsedMs: number } | null;
  /** The whole run, 0 to 100. */
  percent: number;
  /** A rough estimate from this phone's measurements so far. */
  remainingMs: number | null;
  slow: string | null;
  problem: string | null;
  paused: string[];
  slowAfterMs: number; limitMs: number;
}

// A step that takes this long gets an alert; one that takes the limit is stopped and reported as a problem.
const slowAfterMs = () => Number(process.env.MAUSDROID_WIZARD_SLOW_MS ?? 90_000);
const limitMs = () => Number(process.env.MAUSDROID_WIZARD_LIMIT_MS ?? 5 * 60_000);
const memoryWaitMs = () => Number(process.env.MAUSDROID_WIZARD_MEMORY_WAIT_MS ?? 15_000);
// Until this phone has measured a step, a guess: loading takes longest.
const GUESS_MS = [40_000, 15_000, 15_000, 30_000, 20_000];

let run: {
  mode: WizardMode; step?: AbortController;
  state: WizardStatus["state"]; startedAt: string; finishedAt?: string; models: WizardModel[]; current: number | null;
  phase: { index: number; startedAt: number } | null; modelStartedAt: number; slow: string | null; problem: string | null;
  paused: string[]; resumeLocal?: { model: string; contextSize?: number }; controller?: AbortController;
  measured: number[][]; alerted: boolean; timer?: ReturnType<typeof setInterval>;
} | undefined;

const label = (m: Expert) => m.family ? FAMILIES[m.family as keyof typeof FAMILIES] ?? m.name : m.name;

function estimate(index: number) {
  const seen = run!.measured.map((list) => list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
  return seen[index] || (run!.mode === "skills" ? (index ? 40_000 : GUESS_MS[0]) : GUESS_MS[index]) || 20_000;
}

export function wizardStatus(): WizardStatus {
  const base = { slowAfterMs: slowAfterMs(), limitMs: limitMs() };
  if (!run) return { state: "idle", mode: "check", models: [], current: null, phase: null, percent: 0, remainingMs: null, slow: null, problem: null, paused: [], ...base };
  const now = Date.now();
  // Each model counts in proportion to its steps' expected time; a step under way counts by its elapsed time,
  // up to 90% of what it's expected to take, so the bar never claims a step is finished before it is.
  let total = 0;
  let done = 0;
  run.models.forEach((m, i) => {
    m.phases.forEach((_, p) => {
      const expected = estimate(p);
      total += expected;
      if (m.state !== "waiting" && m.state !== "testing") done += expected;
      else if (i === run!.current && run!.phase) {
        if (p < run!.phase.index) done += expected;
        else if (p === run!.phase.index) done += Math.min(expected * 0.9, now - run!.phase.startedAt);
      }
    });
  });
  const percent = run.state === "done" ? 100 : total ? Math.min(99, Math.floor(100 * done / total)) : 0;
  const remainingMs = run.state === "running" ? Math.max(0, Math.round(total - done)) : null;
  const m = run.current === null ? undefined : run.models[run.current];
  return {
    state: run.state, mode: run.mode, startedAt: run.startedAt, finishedAt: run.finishedAt, models: run.models, current: run.current,
    phase: m && run.phase ? { index: run.phase.index, name: m.phases[run.phase.index], startedAt: new Date(run.phase.startedAt).toISOString(), elapsedMs: now - run.phase.startedAt } : null,
    percent, remainingMs, slow: run.slow, problem: run.problem, paused: run.paused, ...base,
  };
}

const alert = (title: string, body: string) =>
  void notifyUser({ title, body, type: "model-test", priority: "high", link: "settings:ai", skipRoutineTriggers: true }).catch(() => {});

/** Every few seconds: is the step under way slow (alert once) or past its limit (stop it)? */
function watch() {
  if (!run || run.state !== "running" || !run.phase || run.current === null) return;
  const m = run.models[run.current];
  const elapsed = Date.now() - run.phase.startedAt;
  const step = m.phases[run.phase.index].toLowerCase();
  if (elapsed >= limitMs()) {
    // In the skills benchmark only the stuck case stops; the model's other cases still run.
    if (run.mode === "skills" && run.phase.index > 0) {
      if (run.step && !run.step.signal.aborted) run.step.abort(new Error(`Stopped after ${Math.round(elapsed / 60_000)} min.`));
      return;
    }
    run.controller?.abort(new Error(`Stopped after ${Math.round(elapsed / 60_000)} min: ${step} didn't finish.`));
    return;
  }
  if (elapsed >= slowAfterMs() && !run.slow) {
    run.slow = `${m.name}: ${step} has taken ${Math.round(elapsed / 1000)} seconds. It stops at ${Math.round(limitMs() / 60_000)} minutes if it doesn't finish.`;
    if (!run.alerted) alert(`${m.name} test is slow`, run.slow);
    run.alerted = true;
  }
}

/** Pauses the other on-phone AIs so the tests have the model runner and the memory to themselves. */
async function pauseOthers() {
  const paused: string[] = [];
  stopTest();
  await unload().catch(() => {});
  const st = await phone();
  if (st.decision?.state === "ready" || st.decision?.state === "loading") {
    await (await import("../decision/manager.ts")).unload("asked");
    paused.push("Decision model");
  }
  if (st.state === "ready" || st.state === "loading") {
    const pref = settings().localModel;
    await bridge("/local-model/stop", {}).catch(() => {});
    if (pref?.model) run!.resumeLocal = { model: pref.model, contextSize: pref.contextSize };
    paused.push("On-phone AI");
  }
  paused.push("Specialists in chat");
  run!.paused = paused;
}

/** Puts back what was paused (the ordinary on-phone AI is started again if it was running). */
async function restoreOthers() {
  setWizardRunning(false);
  const back = run?.resumeLocal;
  if (run) run.resumeLocal = undefined;
  if (back) await (await import("../local-model.ts")).start(back.model, back.contextSize).catch(() => {});
}

async function testModel(i: number) {
  const r = run!;
  const m = r.models[i];
  r.current = i;
  m.state = "testing";
  m.error = m.warning = m.note = undefined;
  r.slow = null;
  r.alerted = false;
  r.problem = null;
  r.modelStartedAt = Date.now();
  r.phase = { index: 0, startedAt: Date.now() };
  r.controller = new AbortController();
  const signal = r.controller.signal;
  try {
    const onPhase = (index: number) => {
      if (r.phase && index > r.phase.index) (r.measured[r.phase.index] ??= []).push(Date.now() - r.phase.startedAt);
      r.phase = { index, startedAt: Date.now() };
      r.slow = null;
    };
    if (r.mode === "skills") return await benchModel(m, signal, onPhase);
    let { smoke } = await testInstalled(m.id, false, signal, onPhase);
    // Android can take a little while to hand back the memory the previous model used: wait, then try once more.
    if (!smoke.text && /enough available phone memory/i.test(smoke.error ?? "") && !signal.aborted) {
      r.slow = `${m.name}: waiting ${Math.round(memoryWaitMs() / 1000)} seconds for the phone to free the memory the last model used, then trying again.`;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, memoryWaitMs());
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(null); }, { once: true });
      });
      if (!signal.aborted) {
        r.phase = { index: 0, startedAt: Date.now() };
        r.slow = null;
        ({ smoke } = await testInstalled(m.id, false, signal, onPhase));
      }
    }
    if (r.phase) (r.measured[r.phase.index] ??= []).push(Date.now() - r.phase.startedAt);
    m.ms = Date.now() - r.modelStartedAt;
    m.tools = smoke.tools;
    m.vision = smoke.vision;
    if (signal.aborted) throw signal.reason;
    if (!smoke.text) throw new Error(smoke.error ?? "It loaded, but didn't give the expected answer to the text check.");
    m.state = "passed";
    const notes = [!smoke.tools && `Tool use didn't pass${smoke.toolError ? ` (${smoke.toolError.replace(/\.$/, "")})` : ""}, so it won't be given tools.`,
      m.phases.length > 3 && !smoke.vision && `Image reading didn't pass${smoke.error ? ` (${smoke.error.replace(/\.$/, "")})` : ""}, so it won't be sent pictures.`].filter(Boolean);
    if (notes.length) m.warning = notes.join(" ");
    return true;
  } catch (e) {
    m.ms = Date.now() - r.modelStartedAt;
    m.state = "failed";
    const why = signal.aborted && signal.reason instanceof Error ? signal.reason.message : e instanceof Error ? e.message : "The test failed.";
    m.error = why;
    if (r.state === "stopped") { m.state = "waiting"; m.error = undefined; }
    return false;
  } finally {
    r.controller = r.step = undefined;
  }
}

/** The skills benchmark for one model: every case runs, a stuck or failed one is recorded and the next starts. */
async function benchModel(m: WizardModel, signal: AbortSignal, onPhase: (index: number) => void) {
  const r = run!;
  const file = (await discover(true)).find((x) => x.id === m.id);
  if (!file) throw new Error("This model isn't in the AIModels folder any more. Tap Refresh files.");
  const result = await runSkills(file, {
    signal,
    onCase: (i) => onPhase(i + 1),
    step: () => (r.step = new AbortController()).signal,
  });
  if (r.phase) (r.measured[r.phase.index] ??= []).push(Date.now() - r.phase.startedAt);
  m.ms = Date.now() - r.modelStartedAt;
  if (result.cases.every((c) => c.error)) throw new Error(`Every case failed. The first: ${result.cases[0].error}`);
  m.state = "passed";
  m.note = (Object.keys(SKILLS) as (keyof typeof SKILLS)[]).map((k) => `${SKILLS[k]} ${result.skills[k]}`).join(" · ");
  const failed = result.cases.filter((c) => c.error).length;
  if (failed) m.warning = `${failed} case${failed === 1 ? "" : "s"} didn't finish (open the results to see why).`;
  return true;
}

/** Tests the models from `from` on, one at a time, until all are done or one fails. */
async function proceed(from: number) {
  const r = run!;
  r.state = "running";
  setWizardRunning(true);
  for (let i = from; i < r.models.length; i++) {
    if (run !== r || r.state !== "running") return;
    if (r.models[i].state === "passed" || r.models[i].state === "skipped") continue;
    const passed = await testModel(i);
    if (run !== r || r.state !== "running") return; // stopped meanwhile
    if (!passed) {
      r.state = "problem";
      r.phase = null;
      r.problem = `${r.models[i].name} failed: ${r.models[i].error}`;
      // The other on-phone AIs stay paused until you retry, skip or stop.
      await unload().catch(() => {});
      alert(`${r.models[i].name} failed its test`, `${r.models[i].error} Open Settings → AI to retry, skip it or stop.`);
      return;
    }
  }
  r.current = null;
  r.phase = null;
  clearInterval(r.timer);
  await unload().catch(() => {});
  await restoreOthers();
  if (run !== r || r.state !== "running") return; // stopped while putting things back
  const passed = r.models.filter((m) => m.state === "passed").length;
  const skipped = r.models.filter((m) => m.state === "skipped").length;
  if (r.mode === "skills") alert("Skills benchmark finished", `${passed} of ${r.models.length} benchmarked${skipped ? `, ${skipped} skipped` : ""}. Open Settings → AI to read the answers and see the roles.`);
  else alert("Model tests finished", `${passed} of ${r.models.length} passed${skipped ? `, ${skipped} skipped` : ""}.`);
  // Only now "done": the other on-phone AIs are back when the screen says finished.
  r.finishedAt = new Date().toISOString();
  r.state = "done";
}

/** Tests the chosen models (all of them when `ids` is left out or empty). */
export async function startWizard(ids?: string[], mode: WizardMode = "check") {
  if (run && (run.state === "running" || run.state === "problem")) throw new Error("The wizard is already open. Stop it before starting again.");
  if (!bridgeAvailable()) throw new Error("Testing on-phone models needs the Android app.");
  if (!runnerSafe()) throw new Error(RUNNER_UPDATE);
  if (!settings().localModel?.folder) throw new Error("Choose your AIModels folder first, so DanDroid can find the models.");
  if ((await import("../call-session.ts")).anyLiveCall()) throw new Error("Wait until the phone call finishes.");
  if (testRunning()) stopTest();
  const found = (await discover(true)).filter((m) => m.family && !m.projector && !m.error);
  if (!found.length) throw new Error("No specialist models were found in your AIModels folder. Check the folder, then tap Refresh files.");
  const listed = ids?.length ? found.filter((m) => ids.includes(m.id)) : found;
  if (!listed.length) throw new Error("Those models aren't in the AIModels folder any more. Tap Refresh files and choose again.");
  // The benchmark needs a model that can write text at all: the quick check shows that.
  const models = mode === "skills" ? listed.filter((m) => m.text) : listed;
  if (!models.length) throw new Error("Run the quick check first: none of the chosen models has passed it yet.");
  // Smallest first: a quick early pass shows the runner works before the bigger files.
  models.sort((a, b) => a.size - b.size);
  run = {
    mode, state: "running", startedAt: new Date().toISOString(), current: null, phase: null, modelStartedAt: Date.now(),
    slow: null, problem: null, paused: [], measured: [], alerted: false,
    models: models.map((m) => ({ id: m.id, name: label(m), file: m.name, state: "waiting",
      phases: mode === "skills" ? ["Loading the model into memory", ...SKILL_CASES.map((c) => `${SKILLS[c.skill]}: ${c.title}`)] : testPhases(m) })),
  };
  setWizardRunning(true);
  try {
    await pauseOthers();
  } catch (e) {
    await restoreOthers();
    run = undefined;
    throw new Error(`Couldn't pause the other on-phone AIs: ${(e as Error).message}`);
  }
  run.timer = setInterval(watch, Number(process.env.MAUSDROID_WIZARD_WATCH_MS ?? 2000));
  run.timer.unref?.();
  void proceed(0);
  return wizardStatus();
}

/** After a problem: test the same model again, skip it, or stop the wizard. */
export async function wizardAction(action: "retry" | "skip" | "stop") {
  const r = run;
  if (!r) throw new Error("The wizard isn't running.");
  if (action === "stop") {
    if (r.state === "running" || r.state === "problem") {
      r.state = "stopped";
      r.finishedAt = new Date().toISOString();
      r.controller?.abort(new Error("Stopped."));
      const m = r.current === null ? undefined : r.models[r.current];
      if (m?.state === "testing") { m.state = "waiting"; m.error = undefined; }
      r.phase = null;
      r.current = null;
      clearInterval(r.timer);
      await unload().catch(() => {});
      await restoreOthers();
    }
    return wizardStatus();
  }
  if (r.state !== "problem" || r.current === null) throw new Error("There's nothing to retry or skip right now.");
  const from = action === "skip" ? r.current + 1 : r.current;
  r.models[r.current].state = action === "skip" ? "skipped" : "waiting";
  r.problem = null;
  void proceed(from);
  return wizardStatus();
}

/** Clears a finished or stopped run, so the screen goes back to its start. */
export function closeWizard() {
  if (run && (run.state === "running" || run.state === "problem")) throw new Error("Stop the wizard first.");
  run = undefined;
  return wizardStatus();
}
