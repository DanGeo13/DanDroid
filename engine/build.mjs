// Bundles the engine (one file for nodejs-mobile, Node 18) and the web UI.
import { build } from "esbuild";
import fs from "node:fs";

const version = process.env.MAUSDROID_ENGINE_VERSION ?? JSON.parse(fs.readFileSync("../version.json", "utf8")).engine;
fs.rmSync("dist", { recursive: true, force: true });

await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  platform: "node",
  target: "node18",
  format: "cjs",
  outfile: "dist/engine.cjs",
  define: { "process.env.MAUSDROID_ENGINE_VERSION": JSON.stringify(version) },
  // The TypeScript converter's source-map part is never used and needs TextDecoder (not on the phone).
  alias: { "@jridgewell/gen-mapping": "./src/task-code/no-source-maps.cjs" },
  logLevel: "warning",
});

await build({
  entryPoints: ["../ui/src/main.tsx"],
  bundle: true,
  minify: true,
  target: "chrome100",
  format: "esm",
  jsx: "automatic",
  jsxImportSource: "preact",
  // Screens loaded with import() become their own small files (dist/ui/chunks/), fetched only when opened.
  splitting: true,
  outdir: "dist/ui",
  entryNames: "app",
  chunkNames: "chunks/[name]-[hash]",
  nodePaths: [new URL("./node_modules", import.meta.url).pathname],
  logLevel: "warning",
});
for (const f of fs.readdirSync("../ui/public")) fs.copyFileSync(`../ui/public/${f}`, `dist/ui/${f}`);
console.log(`built engine ${version}`);
