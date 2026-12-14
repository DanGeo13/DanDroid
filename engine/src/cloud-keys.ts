import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import nacl from "tweetnacl";
import { blake2b } from "blakejs";
import { emit } from "./events.ts";
import { getSecret } from "./secrets.ts";
import { install, programCommand, programEnv, workDir } from "./subscriptions.ts";
import { CODE_REPO } from "./selfupdate.ts";
import { terminalText } from "./util.ts";
import { dataPath } from "./store.ts";
export { terminalText };

/**
 * Setting up cloud builds from the phone (nothing to install on a computer):
 *  - "Connect with ChatGPT": ChatGPT's official program on the phone signs in
 *    to a separate login for cloud builds, and DanDroid saves it straight into
 *    the GitHub repository's secrets — it's never shown or copied by hand.
 *    (Claude Code cloud builds were removed in 0.17.87.)
 *  - A checklist of what cloud builds need.
 */
const GH = process.env.MAUSDROID_GITHUB_API ?? "https://api.github.com";

function gh(p: string, init: RequestInit = {}) {
  const token = getSecret("github");
  if (!token) throw new Error("Save a GitHub token first (Settings → Memory → GitHub token).");
  return fetch(`${GH}${p}`, { ...init, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "DanDroid-improver", "content-type": "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30_000) });
}

/** libsodium's sealed box (what GitHub requires for secrets): anyone can seal, only the repo can open. */
export function sealedBox(message: string, publicKeyB64: string): string {
  const pk = new Uint8Array(Buffer.from(publicKeyB64, "base64"));
  const eph = nacl.box.keyPair();
  const both = new Uint8Array(64);
  both.set(eph.publicKey, 0);
  both.set(pk, 32);
  const nonce = blake2b(both, undefined, 24);
  const boxed = nacl.box(new Uint8Array(Buffer.from(message, "utf8")), nonce, pk, eph.secretKey);
  const out = new Uint8Array(32 + boxed.length);
  out.set(eph.publicKey, 0);
  out.set(boxed, 32);
  return Buffer.from(out).toString("base64");
}

const permissionHelp = "Your GitHub token needs “Secrets: Read and write” for the DanDroid repository (github.com → Settings → Developer settings → Fine-grained tokens → edit the token).";

/** Saves a secret in the repository (encrypted on the phone with the repository's key). */
export async function saveRepoSecret(name: string, value: string) {
  const k = await gh(`/repos/${CODE_REPO}/actions/secrets/public-key`);
  if (k.status === 403 || k.status === 404) throw new Error(`GitHub refused (HTTP ${k.status}). ${permissionHelp}`);
  if (!k.ok) throw new Error(`GitHub said HTTP ${k.status}.`);
  const { key, key_id } = (await k.json()) as { key: string; key_id: string };
  const r = await gh(`/repos/${CODE_REPO}/actions/secrets/${name}`, { method: "PUT", body: JSON.stringify({ encrypted_value: sealedBox(value, key), key_id }) });
  if (r.status === 403 || r.status === 404) throw new Error(`GitHub refused (HTTP ${r.status}). ${permissionHelp}`);
  if (!r.ok) throw new Error(`GitHub said HTTP ${r.status} saving ${name}.`);
}

export const NEEDED = ["CODEX_AUTH_JSON", "OPENAI_API_KEY", "MAUSDROID_UPDATE_KEY_PEM"] as const;

/** What cloud builds need, and what's there (secret names only — values can't be read). */
export async function checklist() {
  const out: { githubToken: boolean; secrets: Record<string, boolean> | null; problem?: string; repo: string } = { githubToken: Boolean(getSecret("github")), secrets: null, repo: CODE_REPO };
  if (!out.githubToken) return { ...out, problem: "No GitHub token saved yet (Settings → Memory → GitHub token)." };
  try {
    const r = await gh(`/repos/${CODE_REPO}/actions/secrets?per_page=100`);
    if (r.status === 403 || r.status === 404) return { ...out, problem: permissionHelp };
    if (!r.ok) return { ...out, problem: `GitHub said HTTP ${r.status}.` };
    const names = new Set((((await r.json()) as any).secrets ?? []).map((s: any) => s.name));
    out.secrets = Object.fromEntries(NEEDED.map((n) => [n, names.has(n)]));
  } catch (e) {
    out.problem = (e as Error).message;
  }
  return out;
}

/** Keys you add from a file or by pasting (e.g. the update signing key); only these names. */
export async function addSecret(name: string, value: string) {
  if (!(NEEDED as readonly string[]).includes(name)) throw new Error("That key can't be added here.");
  const v = value.trim();
  if (name === "MAUSDROID_UPDATE_KEY_PEM" && !/^-----BEGIN (EC )?PRIVATE KEY-----[\s\S]+-----END (EC )?PRIVATE KEY-----$/.test(v)) throw new Error("That isn't the update signing key file (update-signing-key.pem).");
  if (name === "CODEX_AUTH_JSON") {
    try {
      JSON.parse(v);
    } catch {
      throw new Error("That isn't a ChatGPT login file (auth.json).");
    }
  }
  if (name === "OPENAI_API_KEY" && !/^sk-[A-Za-z0-9_-]{20,}$/.test(v)) throw new Error("That doesn't look like an OpenAI API key (they start with sk-).");
  if (!v) throw new Error("Empty.");
  await saveRepoSecret(name, `${v}\n`);
}

// ---------------- Connect: a ChatGPT login for cloud builds ----------------

export interface ConnectState {
  stage: "idle" | "signing-in" | "saving" | "done" | "error";
  message?: string;
  loginUrl?: string;
  needsCode?: boolean;
}
const lastLines = (t: string, n = 5) =>
  t
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /[A-Za-z]{3}/.test(l) && !/^[╭╰│─\s]+$/.test(l))
    .slice(-n)
    .join(" · ")
    .slice(0, 400);

let codexState: ConnectState = { stage: "idle" };
let codexChild: ChildProcess | null = null;
export const codexConnectState = () => codexState;
const setCodex = (p: Partial<ConnectState>) => {
  codexState = { ...codexState, ...p };
  emit("improve.changed", {});
};

/** A separate ChatGPT login just for cloud builds (the phone's own ChatGPT sign-in isn't touched). */
export const codexCloudHome = () => path.dirname(dataPath("subs", "codex-cloud", ".keep"));

/** Signs in to ChatGPT with its official program (its own folder), then saves the login to GitHub as CODEX_AUTH_JSON. */
export async function startCodexConnect(openUrl: (url: string) => Promise<void>) {
  if (!getSecret("github")) throw new Error("Save a GitHub token first (Settings → Memory → GitHub token).");
  codexChild?.kill();
  setCodex({ stage: "signing-in", message: "Opening the ChatGPT sign-in page…", loginUrl: undefined, needsCode: false });
  try {
    await install("chatgpt");
  } catch (e) {
    return setCodex({ stage: "error", message: `ChatGPT's program couldn't be set up on this phone: ${(e as Error).message}` });
  }
  const home = codexCloudHome();
  fs.mkdirSync(home, { recursive: true });
  fs.rmSync(path.join(home, "auth.json"), { force: true });
  const [cmd, args] = programCommand("chatgpt", ["login"]);
  const c = spawn(cmd, args, { cwd: workDir(), env: { ...programEnv("chatgpt"), CODEX_HOME: home } });
  codexChild = c;
  let log = "";
  let opened = false;
  const giveUp = setTimeout(() => {
    if (codexState.stage !== "signing-in") return;
    c.kill();
    setCodex({ stage: "error", message: `The ChatGPT sign-in didn't finish within 5 minutes${lastLines(log) ? ` (it said: “${lastLines(log)}”)` : ""}. Tap Connect with ChatGPT to try again.`, loginUrl: undefined });
  }, Number(process.env.MAUSDROID_CODEX_CONNECT_MS ?? 300_000));
  const onData = (d: Buffer) => {
    log = (log + terminalText(d.toString("utf8"))).slice(-8000);
    const url = log.match(/https:\/\/auth\.openai\.com\/[^\s"'<>]+/)?.[0];
    if (url && !opened) {
      opened = true;
      setCodex({ loginUrl: url, message: "Sign in on the ChatGPT page that opened. DanDroid finishes by itself when you're done." });
      void openUrl(url).catch(() => {});
    }
  };
  c.stdout?.on("data", onData);
  c.stderr?.on("data", onData);
  c.on("error", (e) => setCodex({ stage: "error", message: `ChatGPT's program couldn't start on this phone (${e.message}).` }));
  c.on("close", (code) => {
    clearTimeout(giveUp);
    if (codexChild === c) codexChild = null;
    if (codexState.stage !== "signing-in") return;
    const auth = path.join(home, "auth.json");
    if (code === 0 && fs.existsSync(auth)) {
      setCodex({ stage: "saving", message: "Saving the ChatGPT login to GitHub…", loginUrl: undefined });
      void saveRepoSecret("CODEX_AUTH_JSON", fs.readFileSync(auth, "utf8"))
        .then(() => setCodex({ stage: "done", message: "Connected ✓ — cloud builds can use your ChatGPT subscription." }))
        .catch((e) => setCodex({ stage: "error", message: (e as Error).message }));
    } else setCodex({ stage: "error", message: `The ChatGPT sign-in didn't finish${lastLines(log) ? ` (it said: “${lastLines(log)}”)` : ` (exit ${code})`}. Tap Connect with ChatGPT to try again.`, loginUrl: undefined });
  });
}

export function cancelCodexConnect() {
  codexChild?.kill();
  codexChild = null;
  setCodex({ stage: "idle", message: undefined, loginUrl: undefined });
}

/** Before a Codex cloud build: send the newest copy of the cloud login (if there is one). */
export async function refreshCodexSecret() {
  const auth = path.join(codexCloudHome(), "auth.json");
  if (fs.existsSync(auth)) await saveRepoSecret("CODEX_AUTH_JSON", fs.readFileSync(auth, "utf8")).catch(() => {});
}
