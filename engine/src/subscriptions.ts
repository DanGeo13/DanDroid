import { childEnv } from "./child-env.ts";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import tls from "node:tls";
import { config } from "./config.ts";
import { dataPath } from "./store.ts";
import { emit } from "./events.ts";
import { getSecret, setSecret } from "./secrets.ts";
import { download, extractTarGz } from "./archive.ts";
import { errorText } from "./util.ts";

/**
 * Subscription sign-in for ChatGPT — by login only, never an API key.
 * OpenAI's only phone sign-in for a ChatGPT plan is its official program
 * (Codex), downloaded to the phone, and that program's own sign-in page
 * (codex login). DanDroid runs it in ChatGPT mode: it only answers and uses
 * DanDroid's own tools (with your approvals); its own command-running and
 * file-editing are switched off (providers/cli.ts).
 * If the program can't run on this phone, the bot uses your computer instead
 * (the DanDroid companion), when one is set up.
 *
 * Claude Code was removed in 0.17.87 (removeClaudeCode below).
 */
export type SubId = "chatgpt";
export const SUBS: Record<SubId, { label: string; program: string; company: string }> = {
  chatgpt: { label: "ChatGPT", program: "ChatGPT's program", company: "OpenAI" },
};

export interface SubStatus {
  id: SubId;
  stage: "not-installed" | "installing" | "installed" | "signing-in" | "signed-in" | "error";
  progress?: number;
  message?: string;
  loginUrl?: string;
  needsCode?: boolean;
  log?: string;
}

const status = new Map<SubId, SubStatus>();
const root = () => path.dirname(dataPath("subs", ".keep"));
const bin = (...p: string[]) => path.join(root(), "bin", ...p);
const lib = () => path.join(root(), "lib");
export const subHome = (id: SubId) => {
  const h = path.join(root(), "home", id);
  fs.mkdirSync(h, { recursive: true });
  return h;
};
/** Where the programs work; also holds the short ".mausld" link to the loader. */
export const workDir = () => {
  const w = path.join(root(), "work");
  fs.mkdirSync(w, { recursive: true });
  const link = path.join(w, ".mausld");
  const target = path.join(lib(), "ld-musl-aarch64.so.1");
  if (fs.existsSync(target) && !fs.existsSync(link)) fs.symlinkSync(target, link);
  return w;
};

const signedInListeners: ((id: SubId) => void)[] = [];
/** Called whenever a sign-in completes. */
export const onSignedIn = (fn: (id: SubId) => void) => signedInListeners.push(fn);

function set(id: SubId, patch: Partial<SubStatus>) {
  const before = status.get(id)?.stage;
  const s = { ...(status.get(id) ?? { id, stage: "not-installed" as const }), ...patch, id };
  status.set(id, s);
  emit("subs.changed", { id, status: s });
  if (s.stage === "signed-in" && before !== "signed-in") for (const l of signedInListeners) l(id);
}

const installed = (_id: SubId) => fs.existsSync(bin("codex"));

export function isSignedIn(_id: SubId): boolean {
  return fs.existsSync(path.join(subHome("chatgpt"), ".codex", "auth.json"));
}

/**
 * Claude Code is no longer used (0.17.87): remove its downloaded program,
 * its sign-in (a saved key and its folder) and its system libraries, once.
 * Nothing else is touched. Safe to call again.
 */
export async function removeClaudeCode() {
  const home = path.join(root(), "home", "claude");
  const had = fs.existsSync(bin("claude")) || fs.existsSync(home) || Boolean(getSecret("sub:claude:token"));
  fs.rmSync(bin("claude"), { force: true });
  fs.rmSync(home, { recursive: true, force: true });
  if (getSecret("sub:claude:token")) await setSecret("sub:claude:token", null);
  return had;
}

export function subStatus(id: SubId): SubStatus {
  const s = status.get(id);
  if (s && (s.stage === "installing" || s.stage === "signing-in" || s.stage === "error")) return s;
  return { id, stage: isSignedIn(id) ? "signed-in" : installed(id) ? "installed" : "not-installed", message: s?.message };
}

export const allSubs = () => (Object.keys(SUBS) as SubId[]).map((id) => ({ ...subStatus(id), ...SUBS[id] }));

// ---------------- Installing the official programs ----------------

async function npmTarball(pkg: string, version?: string) {
  const meta: any = await (await fetch(`https://registry.npmjs.org/${pkg.replace("/", "%2F")}`)).json();
  const v = version ?? meta["dist-tags"]?.latest;
  const d = meta.versions?.[v]?.dist;
  if (!d) throw new Error(`Couldn't find ${pkg}@${v} on npm`);
  return { version: v, url: d.tarball as string, integrity: d.integrity as string };
}

function checkIntegrity(file: string, integrity: string) {
  const [algo, want] = integrity.split("-");
  const got = crypto.createHash(algo).update(fs.readFileSync(file)).digest("base64");
  if (got !== want) throw new Error("Download check failed (file damaged). Try again.");
}

const progress = (id: SubId, what: string) => (done: number, total: number) => {
  const pct = total ? Math.round((done / total) * 100) : undefined;
  const s = status.get(id);
  if (pct !== undefined && s?.progress === pct) return;
  set(id, { progress: pct, message: `Downloading ${what}… ${pct !== undefined ? `${pct}%` : `${Math.round(done / 1e6)} MB`}` });
};

export async function install(id: SubId) {
  if (installed(id)) return;
  if (process.arch !== "arm64" && config.platform === "android") throw new Error("Only 64-bit phones are supported.");
  set(id, { stage: "installing", progress: 0, message: "Starting download…" });
  fs.mkdirSync(bin(), { recursive: true });
  const dl = path.join(root(), "dl");
  const top = await npmTarball("@openai/codex");
  const t = await npmTarball("@openai/codex", `${top.version}-linux-arm64`);
  const f = path.join(dl, "codex.tgz");
  await download(t.url, f, progress(id, `ChatGPT's program ${top.version} (about 170 MB)`));
  checkIntegrity(f, t.integrity);
  set(id, { message: "Unpacking…" });
  await extractTarGz(f, (n) => (/aarch64-unknown-linux-musl\/bin\/(codex|codex-code-mode-host)$/.test(n) ? bin(path.basename(n)) : null));
  fs.rmSync(f, { force: true });
  set(id, { stage: "installed", progress: undefined, message: `${SUBS[id].program} is installed.` });
}

// ---------------- Running the programs ----------------

let certFile: string | null = null;
/** CA certificates for the Linux programs (Android keeps them in a different format). */
function caBundle() {
  if (certFile && fs.existsSync(certFile)) return certFile;
  certFile = path.join(root(), "cacert.pem");
  fs.writeFileSync(certFile, tls.rootCertificates.join("\n"));
  return certFile;
}

export function programEnv(id: SubId): NodeJS.ProcessEnv {
  const proxy = `http://127.0.0.1:${config.port + 3}`;
  const env: NodeJS.ProcessEnv = {
    ...childEnv(),
    HOME: subHome(id),
    TMPDIR: path.dirname(dataPath("tmp", "x")),
    // These Linux programs can't read Android's network settings, so their
    // traffic goes through DanDroid's local proxy, which resolves names.
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    https_proxy: proxy,
    http_proxy: proxy,
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    SSL_CERT_FILE: caBundle(),
    LD_LIBRARY_PATH: lib(),
    SHELL: "/system/bin/sh",
    // No browser for the programs to open: DanDroid opens sign-in pages itself.
    BROWSER: fs.existsSync("/system/bin/true") ? "/system/bin/true" : "true",
    TERM: "xterm-256color",
    NO_COLOR: "1",
  };
  return env;
}

/** The command line to run a program; [cmd, args]. */
export function programCommand(_id: SubId, args: string[]): [string, string[]] {
  return [bin("codex"), args];
}


// ---------------- Signing in ----------------

const sessions = new Map<SubId, ChildProcess>();
const watchdogs = new Map<SubId, NodeJS.Timeout>();
const viaPty = new Set<SubId>();
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*\x07/g, "").replace(/\r/g, "\n");

export async function signIn(id: SubId, openUrl: (url: string) => Promise<void>) {
  try {
    await install(id);
  } catch (e) {
    set(id, { stage: "error", message: `Couldn't install ${SUBS[id].program} on this phone: ${errorText(e)}` });
    return;
  }
  sessions.get(id)?.kill();
  workDir();
  // Plain sign-in commands: they print the sign-in link, read the code, save the login, and exit.
  const [cmd, args] = programCommand(id, ["login"]);
  // The terminal helper stays available for programs that need one; this one doesn't.
  const native = process.env.MAUSDROID_NATIVE_DIR;
  const usePty = Boolean(process.env.MAUSDROID_LOGIN_PTY) && native;
  const child = usePty ? spawn(path.join(native!, "libtsbridge.so"), ["pty", cmd, ...args], { cwd: workDir(), env: programEnv(id) }) : spawn(cmd, args, { cwd: workDir(), env: programEnv(id) });
  sessions.set(id, child);
  if (usePty) viaPty.add(id);
  else viaPty.delete(id);
  set(id, { stage: "signing-in", message: `Opening the ${SUBS[id].label} sign-in page…`, loginUrl: undefined, needsCode: false, log: "" });
  let log = "";
  let opened = false;
  const onData = (d: Buffer) => {
    // Keep readable lines only (drop spinner frames and box drawing).
    const clean = stripAnsi(d.toString("utf8"))
      .split("\n")
      .filter((l) => /[A-Za-z0-9]{2,}/.test(l))
      .join("\n");
    if (!clean.trim()) return;
    log = (log + "\n" + clean).replace(/\n{2,}/g, "\n").slice(-6000);
    const compact = log.replace(/\n(?=\S)/g, (m, off) => (/[A-Za-z0-9%&=._~:/?#-]$/.test(log.slice(0, off)) ? "" : m));
    const url = compact.match(/https:\/\/[^\s"'<>]+(oauth|authorize|auth\.openai\.com)[^\s"'<>]*/)?.[0];
    const needsCode = false;
    set(id, { log: log.slice(-1500), ...(url ? { loginUrl: url } : {}), needsCode });
    if (url && !opened) {
      opened = true;
      set(id, { message: `Sign in on the ${SUBS[id].label} page that opened.${needsCode ? " Then paste the code here." : ""}` });
      void openUrl(url).catch(() => {});
    }
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", onData);
  child.on("error", (e) => set(id, { stage: "error", message: `${SUBS[id].program} couldn't start on this phone (${e.message}). Use "My computer" instead.` }));
  child.on("close", (code) => {
    if (sessions.get(id) === child) sessions.delete(id);
    clearTimeout(watchdogs.get(id));
    if (isSignedIn(id)) set(id, { stage: "signed-in", message: `Signed in to ${SUBS[id].label} ✓`, loginUrl: undefined, needsCode: false });
    else if (status.get(id)?.stage === "signing-in") {
      // Show the program's own reason, e.g. "That code wasn't accepted…".
      const reason = log.split("\n").map((l) => l.trim()).filter(Boolean).reverse().find((l) => /error|couldn't|failed|invalid|expired|denied|not accepted|wasn't/i.test(l));
      set(id, { stage: "error", message: `${reason ? reason.replace(/^\[err\]/, "") : `Sign-in didn't finish (exit ${code}).`} Tap Sign in to try again.`, log: log.slice(-2500), loginUrl: undefined, needsCode: false });
    }
  });
}

export function sendCode(id: SubId, code: string) {
  const c = sessions.get(id);
  if (!c?.stdin) throw new Error("No sign-in is waiting for a code. Tap Sign in again.");
  // A terminal expects Enter as "\r"; a plain pipe expects a newline.
  c.stdin.write(`${code.trim()}${viaPty.has(id) ? "\r" : "\n"}`);
  set(id, { message: "Checking the code…", needsCode: false });
  // Never wait forever: if the program doesn't answer, say so and show what it printed.
  clearTimeout(watchdogs.get(id));
  watchdogs.set(
    id,
    setTimeout(() => {
      if (status.get(id)?.stage !== "signing-in") return;
      cancelSignIn(id);
      set(id, { stage: "error", message: `${SUBS[id].program} didn't finish signing in within 90 seconds (it may not be able to reach ${SUBS[id].company} from this phone). Tap Sign in to try again, or use your computer (Options).`, log: status.get(id)?.log });
    }, 90_000),
  );
}

export function cancelSignIn(id: SubId) {
  sessions.get(id)?.kill();
  sessions.delete(id);
  set(id, { stage: installed(id) ? "installed" : "not-installed", message: undefined, loginUrl: undefined, needsCode: false });
}

export async function signOut(id: SubId) {
  cancelSignIn(id);
  fs.rmSync(path.join(subHome("chatgpt"), ".codex", "auth.json"), { force: true });
  set(id, { stage: installed(id) ? "installed" : "not-installed", message: "Signed out." });
}

export async function uninstall(id: SubId) {
  await signOut(id);
  for (const f of ["codex", "codex-code-mode-host"]) fs.rmSync(bin(f), { force: true });
  set(id, { stage: "not-installed", message: "Removed from this phone." });
}
