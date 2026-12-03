import { createHash } from "node:crypto";
import { collection } from "../store.ts";
import { readMemory } from "../memory.ts";
import { listBots, messages } from "../bots.ts";
import { listFacts, listSummaries } from "../workflow/facts.ts";
import { clip } from "../util.ts";

/**
 * Layered memory (features.memory.eidetic). Everything lives in DanDroid's own JSON/Markdown files, so it survives
 * restarts, reboots and app updates the same way chats do. Five layers:
 *   1. raw         — chat messages and the notes files, as they are (never copied)
 *   2. structured  — one item per saved note line, fact or workflow summary, with an optional kind
 *   3. scenes      — one line per bot per day: what the chats were about (built without AI)
 *   4. persona     — the pinned core block (see core.ts)
 *   5. graph       — people/places/things and how they connect (from notes, plus links you or a bot add)
 * Isolation: a bot sees the shared layers (about-me, facts, summaries, graph) and its OWN notes and chats only.
 */

export type Kind = "fact" | "preference" | "project" | "open-loop" | "decision" | "solution" | "instruction" | "note";
export const KINDS: Kind[] = ["fact", "preference", "project", "open-loop", "decision", "solution", "instruction", "note"];

export interface Item {
  id: string;
  layer: "structured";
  scope: "me" | "bot" | "facts" | "summary";
  kind: Kind;
  text: string;
  at: string;
}
export interface Scene {
  id: string;
  botId: string;
  day: string;
  count: number;
  topics: string[];
}
export interface Edge {
  from: string;
  rel: string;
  to: string;
  source: string;
}

const kinds = collection<Record<string, Kind>>("mem-kinds", {});
const sceneStore = collection<Record<string, Scene>>("mem-scenes", {});
const links = collection<Edge[]>("mem-graph", []);

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
export const itemId = (scope: string, text: string) => `n_${createHash("sha1").update(`${scope}|${tidy(text).toLowerCase()}`).digest("hex").slice(0, 10)}`;

/** Lines of a notes file. "- 2026-12-03: text" keeps its date; anything else typed in Settings is one item per line. */
function noteLines(text: string): { text: string; at: string }[] {
  const out: { text: string; at: string }[] = [];
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (!l || l.startsWith("#")) continue;
    const m = /^[-*]\s*(\d{4}-\d{2}-\d{2}):\s*(.+)$/.exec(l);
    if (m) out.push({ text: tidy(m[2]), at: m[1] });
    else out.push({ text: tidy(l.replace(/^[-*]\s*/, "")), at: "" });
  }
  return out.filter((x) => x.text);
}

/** Remember what kind of thing a saved note is (memory_save with a kind). The note itself stays in the notes file. */
export function setKind(scope: "me" | string, text: string, kind: Kind) {
  if (!KINDS.includes(kind)) return;
  kinds.update((k) => void (k[itemId(scope === "me" ? "me" : scope, text)] = kind));
  kinds.flush();
}

/** Layer 2 for one bot (null = shared only, e.g. the memory MCP endpoint). Newest first. */
export function structured(botId: string | null): Item[] {
  const k = kinds.get();
  const fromNotes = (scope: "me" | "bot", key: string, file: string): Item[] =>
    noteLines(readMemory(file)).map((l) => {
      const id = itemId(key, l.text);
      return { id, layer: "structured", scope, kind: k[id] ?? "note", text: l.text, at: l.at };
    });
  const items: Item[] = [
    ...fromNotes("me", "me", "about-me").reverse(),
    ...(botId ? fromNotes("bot", botId, botId).reverse() : []),
    ...listFacts()
      .slice()
      .reverse()
      .map((f) => ({ id: f.id, layer: "structured" as const, scope: "facts" as const, kind: "fact" as Kind, text: `${f.category}: ${f.text}`, at: f.createdAt.slice(0, 10) })),
    ...listSummaries()
      .slice(0, 100)
      .map((s) => ({ id: s.id, layer: "structured" as const, scope: "summary" as const, kind: "solution" as Kind, text: s.text, at: s.at.slice(0, 10) })),
  ];
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
}

// ---------------- Layer 1: raw chat ----------------

export function rawMessages(botId: string, limit = 3000): { id: string; text: string; at: string; role: string }[] {
  return messages(botId, undefined, limit)
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.text)
    .map((m) => ({ id: m.id, text: clip(tidy(m.text), 600), at: m.at, role: m.role }));
}

// ---------------- Layer 3: scenes ----------------

const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Build or refresh the day-by-day scenes from the chats (no AI). Only days whose message count changed are redone. */
export function buildScenes(): number {
  let changed = 0;
  const store = sceneStore.get();
  for (const b of listBots()) {
    const byDay = new Map<string, { count: number; topics: string[] }>();
    for (const m of messages(b.id, undefined, 5000)) {
      if (m.role !== "user" && m.role !== "assistant") continue;
      const day = localDay(m.at);
      const e = byDay.get(day) ?? { count: 0, topics: [] };
      e.count++;
      if (m.role === "user" && m.text && e.topics.length < 6) {
        const first = tidy(m.text.split("\n")[0]);
        if (first.length > 3 && !e.topics.includes(clip(first, 90))) e.topics.push(clip(first, 90));
      }
      byDay.set(day, e);
    }
    for (const [day, e] of byDay) {
      const id = `sc_${b.id}_${day}`;
      if (store[id]?.count === e.count) continue;
      store[id] = { id, botId: b.id, day, count: e.count, topics: e.topics };
      changed++;
    }
  }
  if (changed) {
    sceneStore.set(store);
    sceneStore.flush();
  }
  return changed;
}

export const scenes = (botId: string) =>
  Object.values(sceneStore.get())
    .filter((s) => s.botId === botId && s.topics.length)
    .sort((a, b) => b.day.localeCompare(a.day));

// ---------------- Layer 5: graph ----------------

const NAME = "[A-Z][\\w'’-]+(?: [A-Z][\\w'’-]+)?";
const PATTERNS: [RegExp, (m: RegExpExecArray) => [string, string, string][]][] = [
  [new RegExp(`\\b(${NAME}) is my ([a-z][a-z -]{1,25}?)(?:[,.;]|$| and | who )`), (m) => [[m[1], "is my", m[2].trim()], ["me", m[2].trim(), m[1]]]],
  [new RegExp(`\\bmy ([a-z][a-z -]{1,25}?) is (?:called |named )?(${NAME})`), (m) => [["me", m[1].trim(), m[2]], [m[2], "is my", m[1].trim()]]],
  [new RegExp(`\\b(${NAME}|I) (lives? in|works? at|works? for|goes to|go to|is allergic to|am allergic to|likes?|loves?|prefers?|hates?|drives?|plays?) ([A-Za-z0-9][\\w'’ -]{1,40}?)(?:[,.;]|$| and | but )`), (m) => [[m[1] === "I" ? "me" : m[1], m[2].replace(/^am /, "is "), m[3].trim()]]],
];

/** Pull simple "who/what is connected to what" lines out of text (no AI). */
export function extractEdges(text: string, source: string): Edge[] {
  const out: Edge[] = [];
  for (const [re, f] of PATTERNS) {
    const m = re.exec(text);
    if (m) for (const [from, rel, to] of f(m)) out.push({ from: from.trim(), rel: rel.trim(), to: to.trim(), source });
  }
  return out;
}

/** Add a connection yourself (or a bot does, with memory_link). */
export function addLink(from: string, rel: string, to: string, source = "you"): Edge {
  const e: Edge = { from: clip(tidy(from), 60), rel: clip(tidy(rel), 40), to: clip(tidy(to), 80), source };
  if (!e.from || !e.rel || !e.to) throw new Error("A connection needs who/what, how, and to whom/what.");
  links.update((all) => {
    if (!all.some((x) => x.from.toLowerCase() === e.from.toLowerCase() && x.rel.toLowerCase() === e.rel.toLowerCase() && x.to.toLowerCase() === e.to.toLowerCase())) all.push(e);
    if (all.length > 2000) all.splice(0, all.length - 2000);
  });
  links.flush();
  return e;
}
export function removeLink(from: string, rel: string, to: string): boolean {
  let gone = false;
  links.update((all) => {
    const i = all.findIndex((x) => x.from === from && x.rel === rel && x.to === to);
    if (i >= 0) (all.splice(i, 1), (gone = true));
  });
  links.flush();
  return gone;
}

/** The whole graph a bot may see: links plus connections found in its shared and own notes. */
export function graph(botId: string | null): Edge[] {
  const out = [...links.get()];
  for (const i of structured(botId)) if (i.scope !== "summary") out.push(...extractEdges(i.text, i.id));
  const seen = new Set<string>();
  return out.filter((e) => {
    const k = `${e.from}|${e.rel}|${e.to}`.toLowerCase();
    return seen.has(k) ? false : (seen.add(k), true);
  });
}
