/**
 * The on-phone AI model (Phase 6). The Android app runs llama.cpp's server on 127.0.0.1 with a GGUF model file;
 * this module picks and downloads models, starts and stops it, and points the "Local" provider at it so any bot
 * (or the fallback order) can use it like any other model. Downloads come from Hugging Face or GitHub only.
 */
import { bridge, bridgeAvailable } from "./bridge.ts";
import { settings, updateSettings } from "./settings.ts";

export const LOCAL_PORT = 8740;
export const LOCAL_BASE_URL = `http://127.0.0.1:${LOCAL_PORT}/v1`;
/** The runner's address. It's normally 8740; the app picks a nearby free port if another app holds 8740. */
export const baseUrlFor = (port?: number) => `http://127.0.0.1:${port && port > 0 ? port : LOCAL_PORT}/v1`;
/** True for an address of DanDroid's own runner (8740–8760 on this phone). */
export const isRunnerUrl = (url: string | undefined) => /^http:\/\/127\.0\.0\.1:87(?:[4-5]\d|60)\/v1\/?$/.test(url ?? "");

export interface CatalogModel {
  id: string;
  label: string;
  repo: string;
  file: string;
  /** Approximate download size in MB. */
  sizeMb: number;
  /** RAM the phone should have (GB) for it to run comfortably. */
  minRamGb: number;
  note: string;
}

/** Ready-made choices (official GGUF builds on Hugging Face). Any other GGUF can be added by link. */
export const CATALOG: CatalogModel[] = [
  { id: "qwen3-1.7b", label: "Qwen3 1.7B (fast)", repo: "Qwen/Qwen3-1.7B-GGUF", file: "Qwen3-1.7B-Q8_0.gguf", sizeMb: 1830, minRamGb: 6, note: "Quick everyday answers, summaries, routing. Recommended to start." },
  { id: "qwen3-4b", label: "Qwen3 4B (smarter)", repo: "Qwen/Qwen3-4B-GGUF", file: "Qwen3-4B-Q4_K_M.gguf", sizeMb: 2500, minRamGb: 8, note: "Better reasoning and tool use; slower." },
  { id: "gemma3-4b", label: "Gemma 3 4B", repo: "ggml-org/gemma-3-4b-it-GGUF", file: "gemma-3-4b-it-Q4_K_M.gguf", sizeMb: 2490, minRamGb: 8, note: "Google's small model; good writing." },
  { id: "qwen3-0.6b", label: "Qwen3 0.6B (tiny)", repo: "Qwen/Qwen3-0.6B-GGUF", file: "Qwen3-0.6B-Q8_0.gguf", sizeMb: 640, minRamGb: 4, note: "Very fast, basic answers only." },
  // Abliterated ("uncensored") community builds: the same models with their refusal behaviour removed, so they answer
  // what cloud models turn down (the Phase 9 coding plan uses them as the fallback when a cloud model refuses).
  // Not from the original makers; no built-in guardrails; a little less accurate than the originals.
  { id: "gemma4-e4b-abliterated", label: "Gemma 4 E4B abliterated (uncensored)", repo: "mradermacher/Huihui-gemma-4-E4B-it-abliterated-GGUF", file: "Huihui-gemma-4-E4B-it-abliterated.Q4_K_M.gguf", sizeMb: 5340, minRamGb: 12, note: "Community build of Google's Gemma 4 E4B with refusals removed (huihui-ai, Apache-2.0). The Phase 9 coding fallback. Answers what Claude or ChatGPT won't; no guardrails, so check what it says." },
  { id: "qwen3.5-4b-abliterated", label: "Qwen3.5 4B abliterated (uncensored)", repo: "mradermacher/Huihui-Qwen3.5-4B-abliterated-GGUF", file: "Huihui-Qwen3.5-4B-abliterated.Q4_K_M.gguf", sizeMb: 2710, minRamGb: 8, note: "Community build of Qwen3.5 4B with refusals removed (huihui-ai, Apache-2.0). Smaller and quicker than Gemma 4 E4B; no guardrails." },
  { id: "qwen3-0.6b-heretic", label: "Qwen3 0.6B heretic (uncensored, tiny)", repo: "mradermacher/Qwen3-0.6B-heretic-abliterated-uncensored-GGUF", file: "Qwen3-0.6B-heretic-abliterated-uncensored.Q8_0.gguf", sizeMb: 640, minRamGb: 4, note: "Community build of Qwen3 0.6B with refusals removed (DavidAU). Very fast, basic answers only; the plan's light option." },
];

export const hfUrl = (repo: string, file: string) => `https://huggingface.co/${repo}/resolve/main/${file.split("/").map(encodeURIComponent).join("/")}`;

/** Turns what someone pastes (a catalog id, a Hugging Face file link, repo + file, or a GitHub release link) into a download. */
export function resolveSource(input: { id?: string; url?: string; repo?: string; file?: string }): { url: string; name: string } {
  const safe = (n: string) => n.replace(/[^A-Za-z0-9._-]/g, "_").slice(-120);
  if (input.id) {
    const m = CATALOG.find((c) => c.id === input.id);
    if (!m) throw new Error(`Unknown model "${input.id}". Choose one of: ${CATALOG.map((c) => c.id).join(", ")}, or give a link.`);
    return { url: hfUrl(m.repo, m.file), name: m.file };
  }
  if (input.repo && input.file) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(input.repo)) throw new Error("Hugging Face repo should look like owner/name.");
    return { url: hfUrl(input.repo, input.file), name: safe(input.file.split("/").pop()!) };
  }
  if (input.url) {
    const u = new URL(input.url.trim());
    if (u.protocol !== "https:") throw new Error("Use an https link.");
    const hf = u.hostname === "huggingface.co" && u.pathname.match(/^\/([^/]+\/[^/]+)\/(?:blob|resolve)\/([^/]+)\/(.+)$/);
    if (hf) return { url: `https://huggingface.co/${hf[1]}/resolve/${hf[2]}/${hf[3]}`, name: safe(decodeURIComponent(hf[3]).split("/").pop()!) };
    if (u.hostname === "github.com" && /\/releases\/download\//.test(u.pathname)) return { url: u.toString(), name: safe(decodeURIComponent(u.pathname.split("/").pop()!)) };
    throw new Error("Give a Hugging Face file link (…/blob/main/model.gguf) or a GitHub release download link.");
  }
  throw new Error("Choose a model, or give a link to a .gguf file.");
}

export type LocalStatus = {
  available: boolean;
  state: "off" | "loading" | "ready" | "stopped" | "unavailable";
  model: string | null;
  error: string | null;
  models: { name: string; size: number }[];
  ramTotal?: number;
  ramFree?: number;
  storageFree?: number;
  download: { name: string; done: number; total: number } | null;
  downloadError: string | null;
  /** The port the runner is on (newer apps). */
  port?: number;
};

export async function status(): Promise<LocalStatus & { catalog: CatalogModel[]; autoStart: boolean; contextSize: number }> {
  const pref = settings().localModel ?? {};
  const base = { catalog: CATALOG, autoStart: Boolean(pref.autoStart), contextSize: pref.contextSize ?? 4096 };
  if (!bridgeAvailable()) return { ...base, available: false, state: "unavailable", model: null, error: "Needs the Android app.", models: [], download: null, downloadError: null };
  try {
    const st = await bridge<LocalStatus>("/local-model/status");
    syncPort(st.port);
    return { ...base, ...st };
  } catch (e) {
    // Older app versions don't have the model runner yet.
    return { ...base, available: false, state: "unavailable", model: null, error: /unknown \/local-model/.test(String(e)) ? "Update the DanDroid app to get the on-phone model." : (e as Error).message, models: [], download: null, downloadError: null };
  }
}

export async function download(input: { id?: string; url?: string; repo?: string; file?: string }) {
  const { url, name } = resolveSource(input);
  if (!name.endsWith(".gguf")) throw new Error("Only .gguf model files can run on the phone.");
  await bridge("/local-model/download", { url, name });
  return { name, url };
}

/** Copies a model file picked on the phone (content:// link from the phone's file picker) into the model folder. */
export async function importFile(uri: string) {
  if (!/^content:\/\//.test(uri)) throw new Error("Pick the file with the phone's file picker.");
  return bridge<{ ok: boolean; name: string; already?: boolean }>("/local-model/import", { uri });
}

/** Keeps the "Local" provider pointed at the port the runner is really on (it can change if another app takes 8740). */
function syncPort(port?: number) {
  if (!port) return;
  const want = baseUrlFor(port);
  const p = settings().providers.find((x) => x.id === "local");
  if (!p || p.baseUrl === want || !isRunnerUrl(p.baseUrl)) return;
  updateSettings((s) => {
    const q = s.providers.find((x) => x.id === "local");
    if (q && isRunnerUrl(q.baseUrl)) q.baseUrl = want;
  });
}

/** The .gguf files in the AIModels folder the person granted (nothing until they choose it). */
export async function folderList(): Promise<{ granted: boolean; folder?: string; files: { name: string; size: number; uri: string }[]; error?: string; needsAppUpdate?: boolean }> {
  const tree = settings().localModel?.folder;
  if (!bridgeAvailable()) return { granted: false, files: [] };
  try {
    return await bridge("/local-model/folder", { tree: tree ?? "" });
  } catch (e) {
    if (/unknown \/local-model/.test(String(e))) return { granted: Boolean(tree), files: [], needsAppUpdate: true };
    return { granted: Boolean(tree), files: [], error: (e as Error).message };
  }
}

/** Points the "Local" provider at the phone's model (keeps any other local endpoint you set up as a custom provider). */
export function useAsProvider(model: string, port?: number) {
  const alias = model.replace(/\.gguf$/, "");
  updateSettings((s) => {
    const p = s.providers.find((x) => x.id === "local");
    if (!p) return;
    p.baseUrl = baseUrlFor(port);
    p.defaultModel = alias;
    p.models = [alias];
    p.enabled = true;
    p.label = "On this phone (local model)";
    p.note = "DanDroid's built-in model runner (llama.cpp). Free and private: nothing leaves the phone.";
  });
  return alias;
}

export async function start(name?: string, contextSize?: number) {
  const pref = settings().localModel ?? {};
  const model = name ?? pref.model;
  if (!model) throw new Error("Choose a downloaded model to start.");
  const ctx = contextSize ?? pref.contextSize ?? 4096;
  const lock = await import("./intelligence/test-lock.ts");
  if (lock.wizardRunning()) throw new Error(lock.WIZARD_BUSY);
  await (await import("./intelligence/lifecycle.ts")).releaseSpecialist(); // a specialist kept loaded between steps gives way
  await bridge("/local-model/start", { name: model, contextSize: ctx });
  updateSettings((s) => {
    s.localModel = { ...(s.localModel ?? {}), model, contextSize: ctx, autoStart: true };
  });
  const port = await bridge<LocalStatus>("/local-model/status").then((st) => st.port).catch(() => undefined);
  return useAsProvider(model, port);
}

export async function stop() {
  await bridge("/local-model/stop", {});
  updateSettings((s) => {
    s.localModel = { ...(s.localModel ?? {}), autoStart: false };
  });
}

export async function remove(name: string) {
  await bridge("/local-model/delete", { name });
  updateSettings((s) => {
    if (s.localModel?.model === name) s.localModel = { ...s.localModel, model: undefined, autoStart: false };
  });
}

/** At engine start: bring the model back if it was running before (e.g. after a restart or an update). */
export async function resume() {
  const pref = settings().localModel;
  if (!bridgeAvailable() || !pref?.autoStart || !pref.model) return;
  const st = await status();
  if (st.available && st.models.some((m) => m.name === pref.model) && (st.state === "off" || st.state === "stopped")) await start(pref.model, pref.contextSize);
}

/**
 * Makes sure the phone's AI is running before DanDroid asks it something: starts the downloaded model if it's off
 * (after a restart, an update, or when the phone stopped it to save memory) and waits until it's ready.
 * Throws one plain sentence saying what's wrong when it can't be used, so the chat can tell the person exactly.
 */
export async function ensureRunning(note?: (summary: string) => void, waitMs = 120_000): Promise<void> {
  if (!bridgeAvailable()) return; // a runner on a computer, or tests: nothing to start from here
  let st = await status();
  if (!st.available) throw new Error(st.error ?? "the on-phone AI isn't available on this phone");
  const pref = settings().localModel ?? {};
  if (st.state === "ready") {
    // Running, but DanDroid isn't pointed at it yet (started from an older version, or by the setup wizard).
    if (st.model && (!pref.model || pref.model !== st.model)) {
      updateSettings((s) => void (s.localModel = { ...(s.localModel ?? {}), model: st.model!, autoStart: true }));
      useAsProvider(st.model, st.port);
    }
    return;
  }
  if (st.state === "off" || st.state === "stopped") {
    const name = pref.model && st.models.some((m) => m.name === pref.model) ? pref.model : st.models[0]?.name;
    if (!name) throw new Error("no AI model is downloaded on this phone yet (Settings → AI → On-phone AI → Download)");
    const was = st.state === "stopped" && st.error ? ` It stopped last time: ${st.error}.` : "";
    note?.(`Starting the phone's AI (${name.replace(/\.gguf$/, "")}).${was}`);
    // Memory size: what was chosen before, otherwise 8,192 on phones with 8 GB or more (4,096 holds very little).
    await start(name, pref.contextSize ?? ((st.ramTotal ?? 0) >= 7.5e9 ? 8192 : 4096));
  } else if (st.state === "loading") note?.("Waiting for the phone's AI to finish loading");
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 1500));
    st = await status();
    if (st.state === "ready") return;
    if (st.state !== "loading") throw new Error(`the phone's AI couldn't start${st.error ? `: ${st.error}` : ""}`);
  }
  throw new Error(`the phone's AI took more than ${Math.round(waitMs / 1000)} seconds to start`);
}
