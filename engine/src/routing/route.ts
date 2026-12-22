import { listRuns } from "../routines.ts";
import { settings } from "../settings.ts";
import { isSignedIn } from "../subscriptions.ts";
import { nearLimit } from "../usage-limits.ts";
import { modelList, modelListStatus, supportsEffort } from "./model-list.ts";
import { complexity, tierFor, userHintFrom } from "./score.ts";
import { slotsStatus, store } from "./slots.ts";
import { tiers, type RequestSignals, type RouteChoice } from "./types.ts";

export function classify(s: RequestSignals, chatgpt = true) {
  const { score, why, minimumTier } = complexity(s);
  const floor = tiers.indexOf(minimumTier);
  let i = tiers.indexOf(tierFor(score));
  if (i > floor && (s.surface === "voice-call" || s.surface === "assistant-popup") && !(s.userHint ?? userHintFrom(s.text))) {
    i--;
    why.push("you're waiting, so a faster model");
  }
  if (s.routineId) {
    const runs = listRuns(s.routineId, 10).filter(r => ["succeeded", "failed", "timed_out"].includes(r.status));
    if (runs.length && runs[0].status !== "succeeded") {
      i = Math.min(3, i + 1);
      why.push("the last run of this routine didn't work, so a stronger model");
    } else if (runs.filter(r => r.status === "succeeded").length >= 2) {
      i = floor;
      why.push("a routine that has worked before");
    }
  }
  if (chatgpt && i > floor && s.surface === "background" && nearLimit("chatgpt")) {
    i--;
    why.push("saving your ChatGPT allowance");
  }
  if (s.surface === "decision") {
    i = 0;
    why.push("a quick decision");
  }
  return { tier: tiers[i], reason: why.join(", "), score };
}

const efforts = ["minimal", "low", "medium", "high", "xhigh"];
function checkedEffort(model: string, wanted: string) {
  if (store.get().chatgptEffortOff) return;
  const listed = model !== "default" && modelListStatus().models.some(m => m.id === model);
  const available = (effort: string) =>
    !store.get().refused?.some(r => r.model === model && r.effort === effort)
    && (listed ? supportsEffort(model, effort) : ["low", "medium", "high"].includes(effort));
  if (available(wanted)) return wanted;
  for (let i = efforts.indexOf(wanted) - 1; i >= 0; i--) {
    if (available(efforts[i])) return efforts[i];
  }
}

export function route(s: RequestSignals, defaultModel?: string, target?: RouteChoice["tier"]): RouteChoice {
  const result = classify(s);
  if (target) result.tier = target;
  const i = tiers.indexOf(result.tier);
  const slots = slotsStatus();
  const order = [...tiers.slice(0, i + 1).reverse(), ...tiers.slice(i + 1)];
  const model = order.map(t => slots[t]?.model).find(Boolean) ?? defaultModel
    ?? settings().providers.find(p => p.subId === "chatgpt")?.defaultModel ?? "default";
  const wanted = slots[result.tier]?.effort ?? efforts[i + 1];
  const effort = checkedEffort(model, wanted);
  const cache = modelListStatus();
  if ((!cache.models.length || Date.now() - (cache.at ?? 0) >= 86400_000) && isSignedIn("chatgpt")) {
    queueMicrotask(() => void modelList().catch(() => {}));
  }
  return { ...result, model, effort, escalateTo: tiers[i + 1] };
}
