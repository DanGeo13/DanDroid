// Before/after context cost of tools for the main bot: every tool definition vs the one gateway tool, plus what
// discovery and a typical workflow cost. Run from engine/: node scripts/gateway-bench.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "../test/_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "md-bench-"));
const entry = path.join(process.env.MAUSDROID_DATA_DIR, "entry.ts");
fs.writeFileSync(entry, `export * as bots from "${path.resolve("src/bots.ts")}";\nexport * as tools from "${path.resolve("src/tools/index.ts")}";\nexport * as gw from "${path.resolve("src/gateway.ts")}";\n`);
const rel = path.relative(path.resolve("."), entry);
const m = await load(rel);
m.bots.ensureDefaultBots();
const main = m.bots.mainBot();
const real = await m.tools.toolsFor({ ...main, tools: { ...main.tools, apps: false } });
const tok = m.gw.tokensOf;
const specs = real.map((t) => t.spec);
const q = ["search my email for bills", "add a reminder to my calendar", "add a task", "what's the weather", "remember a fact", "find a file"];
const disc = q.map((x) => m.gw.discover(real, x).map(m.gw.describeEntry).join("\n"));
const out = {
  tools: specs.length,
  allToolTokens: tok(specs),
  gatewayTokens: tok(m.gw.GATEWAY_SPEC),
  discoveryTokensAvg: Math.round(disc.reduce((n, d) => n + tok(d), 0) / disc.length),
  discoveryTop: Object.fromEntries(q.map((x, i) => [x, m.gw.discover(real, x, 3).map((e) => e.name)])),
};
console.log(JSON.stringify(out, null, 1));
if (process.argv[2] === "--names") console.log(specs.map((s) => s.name).join(" "));
