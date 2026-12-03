import { clip } from "../util.ts";
import { coreSections, SECTIONS, type Section } from "./core.ts";
import { buildScenes, graph, rawMessages, scenes, structured, type Edge } from "./layers.ts";

/**
 * Recall tiers (features.memory.eidetic):
 *   1. core block — every message, capped (core.ts)
 *   2. memory_recall — quick keyword search (BM25) over saved notes, facts, summaries and the core block
 *   3. memory_deep — on demand only: fuses saved notes, day scenes, this bot's past chats and the graph
 *      (reciprocal-rank fusion). Never called by DanDroid itself on the way to the AI.
 * All local: no embeddings service, no AI calls.
 */

const STOP = new Set("a an and are as at be but by for from has have he her his i if in into is it its me my of on or our she so that the their them they this to was we were what when where which who will with you your".split(" "));
export const tokens = (s: string) =>
  (s.toLowerCase().normalize("NFKD").match(/[a-z0-9]+/g) ?? [])
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w));

export interface Hit {
  layer: "core" | "structured" | "scene" | "chat" | "graph";
  id: string;
  text: string;
  at?: string;
  kind?: string;
  score: number;
}

/** Okapi BM25 over a small list (k1 1.2, b 0.75). */
export function bm25<T extends { text: string }>(docs: T[], query: string, limit = 10): (T & { score: number })[] {
  const q = [...new Set(tokens(query))];
  if (!q.length || !docs.length) return [];
  const toks = docs.map((d) => tokens(d.text));
  const avg = toks.reduce((a, t) => a + t.length, 0) / docs.length || 1;
  const df = new Map<string, number>();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const N = docs.length;
  return docs
    .map((d, i) => {
      let s = 0;
      const t = toks[i];
      for (const w of q) {
        const f = t.filter((x) => x === w).length;
        if (!f) continue;
        const idf = Math.log(1 + (N - (df.get(w) ?? 0) + 0.5) / ((df.get(w) ?? 0) + 0.5));
        s += (idf * f * 2.2) / (f + 1.2 * (0.25 + (0.75 * t.length) / avg));
      }
      return { ...d, score: s };
    })
    .filter((d) => d.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Tier 2: quick search. */
export function recall(botId: string | null, query: string, limit = 8): Hit[] {
  const core = Object.entries(coreSections())
    .filter(([, v]) => v.trim())
    .map(([k, v]) => ({ layer: "core" as const, id: `core:${k}`, text: `${SECTIONS[k as Section]}: ${v.replace(/\n+/g, "; ")}` }));
  const items = structured(botId).map((i) => ({ layer: "structured" as const, id: i.id, text: i.text, at: i.at, kind: i.kind }));
  return bm25([...core, ...items], query, limit).map((h) => ({ ...h, text: clip(h.text, 300) }));
}

/** Graph lines that touch any of these words or names. */
export function graphHits(botId: string | null, query: string, names: string[] = [], limit = 8): Hit[] {
  const q = new Set(tokens(query));
  const want = new Set(names.map((n) => n.toLowerCase()));
  const touches = (e: Edge) => [e.from, e.to].some((x) => want.has(x.toLowerCase()) || tokens(x).some((w) => q.has(w)));
  return graph(botId)
    .filter(touches)
    .slice(0, limit)
    .map((e) => ({ layer: "graph" as const, id: `${e.from}|${e.rel}|${e.to}`, text: `${e.from} — ${e.rel} — ${e.to}`, score: 0 }));
}

/** Tier 3: deep search across every layer the bot may see. */
export function deep(botId: string | null, query: string, limit = 10): { hits: Hit[]; graph: Hit[]; searched: Record<string, number> } {
  if (botId) buildScenes();
  const items = structured(botId).map((i) => ({ layer: "structured" as const, id: i.id, text: i.text, at: i.at, kind: i.kind }));
  const sc = botId ? scenes(botId).map((s) => ({ layer: "scene" as const, id: s.id, text: `${s.day}: ${s.topics.join(" | ")}`, at: s.day })) : [];
  const chat = botId ? rawMessages(botId).map((m) => ({ layer: "chat" as const, id: m.id, text: `${m.role === "user" ? "You" : "Bot"}: ${m.text}`, at: m.at.slice(0, 10) })) : [];
  const lists = [bm25(items, query, 20), bm25(sc, query, 20), bm25(chat, query, 20)];
  // Reciprocal-rank fusion: a result near the top of any list does well; agreeing lists add up.
  const fused = new Map<string, Hit>();
  for (const list of lists)
    list.forEach((h, rank) => {
      const prev = fused.get(h.id);
      const s = 1 / (60 + rank + 1);
      fused.set(h.id, { ...h, text: clip(h.text, 300), score: (prev?.score ?? 0) + s });
    });
  const hits = [...fused.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  const names = hits.flatMap((h) => h.text.match(/[A-Z][a-z'’]+(?: [A-Z][a-z'’]+)?/g) ?? []);
  return { hits, graph: graphHits(botId, query, names), searched: { notes: items.length, scenes: sc.length, chats: chat.length } };
}
