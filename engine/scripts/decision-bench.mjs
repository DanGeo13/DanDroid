// Runs DanDroid's decision cases against a real Decision-4B runner and reports accuracy and speed.
// Usage: node scripts/decision-bench.mjs http://127.0.0.1:8770/v1 [model-alias] [--raw]
// --raw reads each case once (no rotations for close calls). Results are only as good as the cases: see
// test/fixtures/decision-cases.mjs. Say where it ran (desktop or phone) when reporting numbers.
import { load } from "../test/_load.mjs";
import { CASES } from "../test/fixtures/decision-cases.mjs";

const [base = "http://127.0.0.1:8770/v1", model = "decision-4b-Q4_K_M"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const raw = process.argv.includes("--raw");
const closeArg = process.argv.find((a) => a.startsWith("--close="));
const d = await load("src/decision/decide.ts");
const { TASKS } = await load("src/decision/tasks.ts");
const asker = d.serverAsker(base, model);

const rows = [];
for (const c of CASES) {
  const task = TASKS[c.type](c.state);
  const r = await d.decideWith(task, asker, raw ? { closeCall: 0 } : closeArg ? { closeCall: Number(closeArg.slice(8)) } : {});
  const ok = r.key === c.want;
  rows.push({ ...c, got: r.key, ok, fallback: r.fallback, margin: r.margin, rotations: r.rotations, ms: r.ms, top: r.scores[r.key] });
  process.stdout.write(`${ok ? "✓" : "✗"} ${c.type.padEnd(20)} want ${c.want.padEnd(14)} got ${String(r.key).padEnd(14)} ${r.fallback ? `(fallback: ${r.fallback}) ` : ""}margin ${r.margin} rot ${r.rotations} ${r.ms} ms\n`);
}
const by = {};
for (const r of rows) (by[r.type] ??= []).push(r);
console.log("\nBy type:");
for (const [k, v] of Object.entries(by)) console.log(`  ${k.padEnd(20)} ${v.filter((x) => x.ok).length}/${v.length}`);
const ok = rows.filter((r) => r.ok).length;
const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
console.log(`\nAll: ${ok}/${rows.length} (${((100 * ok) / rows.length).toFixed(1)}%)  fallbacks: ${rows.filter((r) => r.fallback).length}  rotations read: ${rows.reduce((s, r) => s + r.rotations, 0)}`);
console.log(`Time per decision: median ${ms[Math.floor(ms.length / 2)]} ms, p90 ${ms[Math.floor(ms.length * 0.9)]} ms, max ${ms.at(-1)} ms`);
