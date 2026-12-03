import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../store.ts";
import { feature } from "../features.ts";
import { errorText } from "../util.ts";
import { buildScenes } from "./layers.ts";

/**
 * Markdown memory with history (features.memory.gbrain): a readable copy of memory (MEMORY.md) plus a dated version
 * each time it changes, so you can see what changed and when. Git isn't available on the phone, so versions are plain
 * files (memory-mirror/history/*.md) — diffable and easy to copy into a Git repo on a computer. Never read back.
 */
const dir = () => path.dirname(dataPath("memory-mirror", "MEMORY.md"));
const historyDir = () => path.dirname(dataPath("memory-mirror", "history", "x.md"));
const KEEP = 100;
/** The first lines carry the export time; compare without them. */
const body = (md: string) => md.split("\n").slice(3).join("\n");

export async function mirrorNow(): Promise<{ changed: boolean; version?: string }> {
  const { memoryMarkdown } = await import("../proactive/automations.ts");
  const md = memoryMarkdown();
  const file = path.join(dir(), "MEMORY.md");
  let prev = "";
  try {
    prev = fs.readFileSync(file, "utf8");
  } catch {
    /* first time */
  }
  if (prev && body(prev) === body(md)) return { changed: false };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, md);
  fs.renameSync(tmp, file);
  const version = `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.md`;
  fs.writeFileSync(path.join(historyDir(), version), md);
  const all = listVersions();
  for (const old of all.slice(KEEP)) fs.rmSync(path.join(historyDir(), old.name), { force: true });
  return { changed: true, version };
}

export function listVersions(): { name: string; at: string; bytes: number }[] {
  try {
    return fs
      .readdirSync(historyDir())
      .filter((n) => /^\d{4}-\d{2}-\d{2}T[\d-]+\.md$/.test(n))
      .sort()
      .reverse()
      .map((name) => ({ name, at: name.slice(0, 10) + " " + name.slice(11, 16).replace("-", ":"), bytes: fs.statSync(path.join(historyDir(), name)).size }));
  } catch {
    return [];
  }
}

/** One version, and what changed since the one before it (+ added, - removed). */
export function readVersion(name: string): { name: string; text: string; diff: string[] } {
  if (!/^\d{4}-\d{2}-\d{2}T[\d-]+\.md$/.test(name)) throw new Error("No such version.");
  const all = listVersions().map((v) => v.name);
  const i = all.indexOf(name);
  if (i < 0) throw new Error("No such version.");
  const text = fs.readFileSync(path.join(historyDir(), name), "utf8");
  const before = all[i + 1] ? fs.readFileSync(path.join(historyDir(), all[i + 1]), "utf8") : "";
  return { name, text, diff: lineDiff(body(before), body(text)) };
}

/** A plain line diff (longest common subsequence), capped so a huge file can't stall the phone. */
export function lineDiff(a: string, b: string): string[] {
  const A = a ? a.split("\n") : [];
  const B = b ? b.split("\n") : [];
  if (A.length * B.length > 4_000_000) {
    const sa = new Set(A);
    const sb = new Set(B);
    return [...A.filter((l) => !sb.has(l)).map((l) => `- ${l}`), ...B.filter((l) => !sa.has(l)).map((l) => `+ ${l}`)];
  }
  const L = Array.from({ length: A.length + 1 }, () => new Uint32Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) (i++, j++);
    else if (L[i + 1][j] >= L[i][j + 1]) out.push(`- ${A[i++]}`);
    else out.push(`+ ${B[j++]}`);
  }
  while (i < A.length) out.push(`- ${A[i++]}`);
  while (j < B.length) out.push(`+ ${B[j++]}`);
  return out.filter((l) => l.trim() !== "-" && l.trim() !== "+");
}

let timer: NodeJS.Timeout | undefined;
let lastScenes = 0;
/** Every 10 minutes: refresh the history copy (gbrain on) and, hourly, the day scenes (eidetic on). */
export function startMemoryLayers() {
  if (timer) return;
  timer = setInterval(() => {
    try {
      if (feature("memory.gbrain")) void mirrorNow().catch((e) => console.error(`[memory] mirror: ${errorText(e)}`));
      if (feature("memory.eidetic") && Date.now() - lastScenes > 3600_000) {
        lastScenes = Date.now();
        buildScenes();
      }
    } catch (e) {
      console.error(`[memory] ${errorText(e)}`);
    }
  }, 600_000);
  timer.unref?.();
}
