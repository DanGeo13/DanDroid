import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import { config } from "./config.ts";
import { collection, dataPath } from "./store.ts";
import { emit } from "./events.ts";
import { download, extractTarGz } from "./archive.ts";
import { errorText, sleep } from "./util.ts";
import { feature } from "./features.ts";
import { connection, disconnect, useBuiltin } from "./prowlarr.ts";

/**
 * Prowlarr inside DanDroid (an experiment, off unless "prowlarr.builtin" is on).
 *
 * DanDroid downloads the official Prowlarr build for 64-bit ARM Linux (musl) from
 * Prowlarr's GitHub releases, plus the few Linux system libraries it needs from
 * Alpine Linux's official packages, and runs it in the background on this phone,
 * only reachable from the phone itself (127.0.0.1). Prowlarr is GPL-3.0 and is
 * downloaded when you ask, not shipped inside DanDroid.
 *
 * Prowlarr isn't made for Android, so it may not start on every phone: if it
 * doesn't, the screen shows why and you can use a Prowlarr on another device instead.
 */
export type BuiltinStage = "not-installed" | "installing" | "installed" | "starting" | "running" | "error";
export interface BuiltinStatus {
  stage: BuiltinStage;
  progress?: number;
  message?: string;
  version?: string;
  /** The last lines Prowlarr printed (for when it doesn't start). */
  log?: string;
}

const saved = collection<{ version?: string; keepRunning?: boolean }>("prowlarr-builtin", {});
let status: BuiltinStatus = { stage: "not-installed" };
let child: ChildProcess | null = null;
let logTail = "";

const root = () => path.dirname(dataPath("prowlarr", ".keep"));
const appDir = () => path.join(root(), "app");
const lib = () => path.join(root(), "lib");
const dataDir = () => path.join(root(), "data");
/** The program: Prowlarr's tarball has a "Prowlarr" folder with the "Prowlarr" program in it. */
export const programPath = () => path.join(appDir(), "Prowlarr", "Prowlarr");
export const port = () => config.port + 7;
export const baseUrl = () => `http://127.0.0.1:${port()}`;
const installed = () => fs.existsSync(programPath());

function set(patch: Partial<BuiltinStatus>) {
  status = { ...status, ...patch };
  emit("prowlarr.builtin", { ...builtinStatus() });
}

export function builtinStatus(): BuiltinStatus & { enabled: boolean; url: string } {
  const base = status.stage === "not-installed" && installed() ? { ...status, stage: "installed" as const } : status;
  return { ...base, version: saved.get().version, enabled: feature("prowlarr.builtin"), url: baseUrl() };
}

const need = () => {
  if (!feature("prowlarr.builtin")) throw new Error("Turn on \"Prowlarr inside DanDroid\" in Settings → AI → Optional features first.");
};

// ---------------- Installing ----------------

const progress = (what: string) => (done: number, total: number) => {
  const pct = total ? Math.round((done / total) * 100) : undefined;
  if (pct !== undefined && status.progress === pct) return;
  set({ progress: pct, message: `Downloading ${what}… ${pct !== undefined ? `${pct}%` : `${Math.round(done / 1e6)} MB`}` });
};

function checkSha256(file: string, digest?: string) {
  const want = digest?.match(/^sha256:([0-9a-f]{64})$/i)?.[1];
  if (!want) return;
  const got = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  if (got !== want.toLowerCase()) throw new Error("Download check failed (file damaged). Try again.");
}

/** The latest Prowlarr release's ARM64 Linux (musl) build. */
export async function latestRelease() {
  const r = await fetch("https://api.github.com/repos/Prowlarr/Prowlarr/releases/latest", { headers: { accept: "application/vnd.github+json", "user-agent": "DanDroid" }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`Couldn't check Prowlarr's releases (HTTP ${r.status}).`);
  const rel: any = await r.json();
  const asset = (rel.assets ?? []).find((a: any) => /linux-musl-core-arm64\.tar\.gz$/i.test(String(a?.name)));
  if (!asset?.browser_download_url) throw new Error("This Prowlarr release has no build for 64-bit ARM Linux.");
  const url = String(asset.browser_download_url);
  if (!/^https:\/\/github\.com\/Prowlarr\/Prowlarr\/releases\/download\//.test(url)) throw new Error("Unexpected download address for Prowlarr.");
  return { version: String(rel.tag_name ?? "").replace(/^v/, ""), url, size: Number(asset.size) || 0, digest: asset.digest ? String(asset.digest) : undefined };
}

/** Linux system libraries from Alpine's official packages: the musl loader, C++ runtime and TLS. */
const ALPINE_PACKAGES = ["musl", "libgcc", "libstdc++", "zlib", "libssl3", "libcrypto3"];
async function ensureLibs() {
  if (fs.existsSync(path.join(lib(), "ld-musl-aarch64.so.1")) && fs.existsSync(path.join(lib(), "libssl.so.3"))) return;
  set({ message: "Getting Linux system libraries (Alpine Linux)…", progress: undefined });
  const base = "https://dl-cdn.alpinelinux.org/alpine/latest-stable/main/aarch64";
  const dl = path.join(root(), "dl");
  const idxFile = path.join(dl, "APKINDEX.tar.gz");
  await download(`${base}/APKINDEX.tar.gz`, idxFile);
  const idxOut = path.join(dl, "APKINDEX");
  await extractTarGz(idxFile, (n) => (n === "APKINDEX" ? idxOut : null));
  const index = fs.readFileSync(idxOut, "utf8");
  for (const pkg of ALPINE_PACKAGES) {
    const v = index.match(new RegExp(`\\nP:${pkg.replace(/[+]/g, "\\+")}\\nV:([^\\n]+)`))?.[1];
    if (!v) throw new Error(`Alpine package ${pkg} not found.`);
    const f = path.join(dl, `${pkg}-${v}.apk`);
    await download(`${base}/${pkg}-${v}.apk`, f);
    await extractTarGz(f, (n) => (/^(usr\/)?lib\/[^/]+\.so[.\d]*$/.test(n) ? path.join(lib(), path.basename(n)) : null));
    fs.rmSync(f, { force: true });
  }
  fs.rmSync(idxFile, { force: true });
  fs.rmSync(idxOut, { force: true });
  if (!fs.existsSync(path.join(lib(), "libc.musl-aarch64.so.1"))) fs.copyFileSync(path.join(lib(), "ld-musl-aarch64.so.1"), path.join(lib(), "libc.musl-aarch64.so.1"));
  // Programs ask for the short names (libssl.so.3, libstdc++.so.6): make sure they exist.
  for (const f of fs.readdirSync(lib())) {
    const short = f.match(/^(lib.+?\.so\.\d+)\.[\d.]+$/)?.[1];
    if (short && !fs.existsSync(path.join(lib(), short))) fs.copyFileSync(path.join(lib(), f), path.join(lib(), short));
  }
}

/**
 * Points a Linux program at the downloaded loader: its built-in loader path is
 * changed to "./.mausld" (a link in the folder it runs from), so it still starts
 * as itself and finds its own files.
 */
export function patchInterpreter(file: string) {
  const b = fs.readFileSync(file);
  const old = Buffer.from("/lib/ld-musl-aarch64.so.1\0");
  const i = b.indexOf(old);
  if (i < 0) return false;
  const neu = Buffer.alloc(old.length);
  Buffer.from("./.mausld\0").copy(neu);
  neu.copy(b, i);
  fs.writeFileSync(file, b, { mode: 0o755 });
  return true;
}

let installing: Promise<void> | null = null;
export function install() {
  need();
  if (installing) return installing;
  installing = (async () => {
    try {
      if (config.platform === "android" && process.arch !== "arm64") throw new Error("Only 64-bit phones are supported.");
      set({ stage: "installing", progress: 0, message: "Checking Prowlarr's latest release…", log: undefined });
      const rel = await latestRelease();
      const dl = path.join(root(), "dl");
      const f = path.join(dl, "prowlarr.tar.gz");
      await download(rel.url, f, progress(`Prowlarr ${rel.version}${rel.size ? ` (about ${Math.round(rel.size / 1e6)} MB)` : ""}`));
      checkSha256(f, rel.digest);
      set({ message: "Unpacking…", progress: undefined });
      fs.rmSync(appDir(), { recursive: true, force: true });
      await extractTarGz(f, (n) => (n.startsWith("Prowlarr/") && !n.includes("..") ? path.join(appDir(), n) : null));
      fs.rmSync(f, { force: true });
      if (!installed()) throw new Error("The download didn't contain the Prowlarr program.");
      await ensureLibs();
      patchInterpreter(programPath());
      saved.update((s) => void (s.version = rel.version));
      set({ stage: "installed", progress: undefined, message: `Prowlarr ${rel.version} is installed.` });
    } catch (e) {
      set({ stage: "error", progress: undefined, message: `Couldn't install Prowlarr: ${errorText(e)}` });
      throw e;
    } finally {
      installing = null;
    }
  })();
  return installing;
}

// ---------------- Running ----------------

/** Prowlarr's settings file: only reachable from this phone, our own API key, no updates or browser. */
function writeConfig(): string {
  fs.mkdirSync(dataDir(), { recursive: true });
  const file = path.join(dataDir(), "config.xml");
  const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const key = old.match(/<ApiKey>([0-9a-f]{32})<\/ApiKey>/i)?.[1] ?? crypto.randomBytes(16).toString("hex");
  const set = (xml: string, tag: string, value: string) =>
    new RegExp(`<${tag}>[^<]*</${tag}>`).test(xml) ? xml.replace(new RegExp(`<${tag}>[^<]*</${tag}>`), `<${tag}>${value}</${tag}>`) : xml.replace("</Config>", `  <${tag}>${value}</${tag}>\n</Config>`);
  let xml = old.includes("</Config>") ? old : "<Config>\n</Config>\n";
  for (const [tag, value] of [
    ["BindAddress", "127.0.0.1"],
    ["Port", String(port())],
    ["ApiKey", key],
    ["AuthenticationMethod", "External"],
    ["AuthenticationRequired", "DisabledForLocalAddresses"],
    ["UpdateMechanism", "External"],
    ["LaunchBrowser", "False"],
    ["AnalyticsEnabled", "False"],
  ])
    xml = set(xml, tag, value);
  fs.writeFileSync(file, xml, { mode: 0o600 });
  return key;
}

/** The folder Prowlarr runs from: holds the ".mausld" link to the downloaded loader. */
function workDir() {
  const w = path.join(root(), "work");
  fs.mkdirSync(w, { recursive: true });
  const link = path.join(w, ".mausld");
  const target = path.join(lib(), "ld-musl-aarch64.so.1");
  if (fs.existsSync(target) && !fs.existsSync(link)) fs.symlinkSync(target, link);
  return w;
}

function caBundle() {
  const f = path.join(root(), "cacert.pem");
  if (!fs.existsSync(f)) fs.writeFileSync(f, tls.rootCertificates.join("\n"));
  return f;
}

function env(): NodeJS.ProcessEnv {
  const proxy = `http://127.0.0.1:${config.port + 3}`;
  const tmp = path.join(root(), "tmp");
  fs.mkdirSync(tmp, { recursive: true });
  const inherited = { ...process.env };
  for (const name of Object.keys(inherited)) {
    if (/^MAUSDROID_/i.test(name) || name === "NODE_OPTIONS") delete inherited[name];
  }
  return {
    ...inherited,
    HOME: dataDir(),
    TMPDIR: tmp,
    // Linux programs can't read Android's network settings: their traffic goes through DanDroid's local proxy.
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    https_proxy: proxy,
    http_proxy: proxy,
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    SSL_CERT_FILE: caBundle(),
    LD_LIBRARY_PATH: lib(),
    // Android has no ICU language data where .NET looks; plain (invariant) mode needs none.
    DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1",
    // Android doesn't allow the memory mapping .NET's write-xor-execute mode uses.
    DOTNET_EnableWriteXorExecute: "0",
    DOTNET_gcServer: "0",
    // No tracing library on Android: don't try to load it.
    DOTNET_LTTng: "0",
    TERM: "dumb",
  };
}

const remember = (chunk: Buffer) => {
  logTail = (logTail + chunk.toString("utf8")).slice(-4000);
};

async function waitUntilUp(key: string, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!child || child.exitCode !== null) return false;
    try {
      const r = await fetch(`${baseUrl()}/api/v1/system/status`, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(3_000) });
      if (r.ok) return true;
    } catch {
      /* not up yet */
    }
    await sleep(1_000);
  }
  return false;
}

let starting: Promise<BuiltinStatus> | null = null;
/** Starts Prowlarr (installs it first if needed) and connects DanDroid's Prowlarr screen to it. */
export function start(): Promise<BuiltinStatus> {
  need();
  if (starting) return starting;
  starting = (async () => {
    try {
      if (child && child.exitCode === null) return builtinStatus();
      if (!installed()) await install();
      const key = writeConfig();
      set({ stage: "starting", message: "Starting Prowlarr… (the first start can take a minute or two)", log: undefined });
      logTail = "";
      const p = spawn(programPath(), ["-nobrowser", `-data=${dataDir()}`], { cwd: workDir(), env: env(), stdio: ["ignore", "pipe", "pipe"] });
      child = p;
      p.stdout?.on("data", remember);
      p.stderr?.on("data", remember);
      p.on("error", (e) => remember(Buffer.from(`\n${errorText(e)}\n`)));
      p.on("exit", (code, sig) => {
        if (child !== p) return;
        child = null;
        if (status.stage === "running" || status.stage === "starting")
          set({ stage: "error", message: `Prowlarr stopped (${sig ?? `code ${code}`}).`, log: logTail.trim().slice(-2000) || undefined });
      });
      saved.update((s) => void (s.keepRunning = true));
      if (!(await waitUntilUp(key, 180_000))) {
        stopChild();
        const log = logTail.trim().slice(-2000) || undefined;
        set({ stage: "error", message: "Prowlarr didn't start on this phone. You can still use a Prowlarr on another device (type its address).", log });
        throw new Error(status.message);
      }
      await useBuiltin(baseUrl(), key);
      set({ stage: "running", message: `Prowlarr is running (only reachable from this phone).` });
      return builtinStatus();
    } catch (e) {
      if (status.stage !== "error") set({ stage: "error", message: errorText(e) });
      throw e;
    } finally {
      starting = null;
    }
  })();
  return starting;
}

function stopChild() {
  const p = child;
  child = null;
  if (p && p.exitCode === null) {
    p.kill("SIGTERM");
    setTimeout(() => p.exitCode === null && p.kill("SIGKILL"), 5_000).unref?.();
  }
}

/** Stops Prowlarr (its indexers and settings stay for next time). */
export async function stop() {
  saved.update((s) => void (s.keepRunning = false));
  stopChild();
  if (connection().mode === "builtin") await disconnect();
  set({ stage: installed() ? "installed" : "not-installed", message: "Prowlarr is stopped.", log: undefined });
  return builtinStatus();
}

/** Removes Prowlarr and everything it saved (its indexers too). Your own indexer list is kept. */
export async function uninstall() {
  await stop();
  fs.rmSync(root(), { recursive: true, force: true });
  saved.update((s) => {
    delete s.version;
    delete s.keepRunning;
  });
  set({ stage: "not-installed", message: "Prowlarr was removed.", progress: undefined });
  return builtinStatus();
}

/** At start-up: start Prowlarr again if it was running last time (and the experiment is still on). */
export function resumeBuiltin() {
  process.on("exit", () => child?.exitCode === null && child.kill("SIGKILL"));
  if (feature("prowlarr.builtin") && saved.get().keepRunning && installed()) void start().catch(() => {});
}
