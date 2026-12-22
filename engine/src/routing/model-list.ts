import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { config } from "../config.ts";
import { collection } from "../store.ts";
import { isSignedIn, programCommand, programEnv, workDir } from "../subscriptions.ts";

export type ListedModel = {
  id: string;
  name: string;
  description: string;
  efforts: { effort: string; description: string }[];
  defaultEffort?: string;
  inputs: string[];
  isDefault: boolean;
};

type Status = { models: ListedModel[]; at?: number; failedAt?: number; error?: string };
const cache = collection<Status>("chatgpt-models", { models: [] });
const unsupported = "This version of ChatGPT's program can't list models";
const signedOut = "ChatGPT isn't signed in";
const timeout = "It took too long";
const failed = "Couldn't get the list of ChatGPT models";

function parseModel(item: any): ListedModel {
  if (typeof item.id !== "string" || !item.id) throw new Error(unsupported);
  return {
    id: item.id,
    name: item.displayName ?? item.id,
    description: item.description ?? "",
    efforts: (item.supportedReasoningEfforts ?? []).map(({ reasoningEffort, description }: { reasoningEffort: string; description: string }) =>
      ({ effort: reasoningEffort, description: description ?? "" })),
    defaultEffort: item.defaultReasoningEffort ?? undefined,
    inputs: item.inputModalities ?? [],
    isDefault: item.isDefault === true,
  };
}

export async function fetchModelList(): Promise<ListedModel[]> {
  if (!isSignedIn("chatgpt")) throw new Error(signedOut);
  const [cmd, args] = programCommand("chatgpt", ["app-server"]);
  const child = spawn(cmd, args, { cwd: workDir(), env: programEnv("chatgpt"), stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout });
  const stop = () => {
    lines.close();
    child.kill("SIGKILL");
  };
  child.on("error", stop);
  child.stdin.on("error", stop);
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    stop();
  }, 20_000);
  const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n");
  try {
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "dandroid", version: config.version } } });
    const models: ListedModel[] = [];
    let expected = 1;
    let pages = 0;
    for await (const line of lines) {
      let reply;
      try { reply = JSON.parse(line); } catch { continue; }
      if (reply?.id !== expected || reply.method) continue;
      if (reply.error) throw new Error(unsupported);
      if (expected === 1) {
        expected = 2;
        send({ method: "initialized" });
        send({ id: 2, method: "model/list", params: {} });
        continue;
      }
      if (!Array.isArray(reply.result?.data)) throw new Error(unsupported);
      for (const item of reply.result.data) {
        if (!item.hidden) models.push(parseModel(item));
      }
      const cursor = reply.result.nextCursor;
      if (!cursor) return models;
      // Never replace a complete cache with a truncated list.
      if (++pages >= 10) throw new Error(failed);
      send({ id: 2, method: "model/list", params: { cursor } });
    }
    throw new Error(expired ? timeout : failed);
  } finally {
    clearTimeout(timer);
    stop();
  }
}

export function modelListStatus(): Status {
  return cache.get();
}

export function supportsEffort(modelId: string, effort: string): boolean {
  return cache.get().models.some(m => m.id === modelId && m.efforts.some(e => e.effort === effort));
}

let pending: Promise<ListedModel[]> | undefined;

export async function modelList(refresh = false): Promise<ListedModel[]> {
  const current = cache.get();
  if (!refresh && current.failedAt && Date.now() - current.failedAt < 3600_000) return current.models;
  if (!refresh && current.models.length && current.at !== undefined && Date.now() - current.at < 86_400_000) return current.models;
  if (pending) return pending;
  pending = fetchModelList().then(models => {
    cache.set({ at: Date.now(), models });
    return models;
  }, err => {
    const error = [unsupported, signedOut, timeout].includes(err.message) ? err.message : failed;
    cache.set({ ...current, failedAt: Date.now(), error });
    return current.models;
  }).finally(() => { pending = undefined; });
  return pending;
}
