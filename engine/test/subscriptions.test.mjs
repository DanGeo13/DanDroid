// Sign-in and chat through the ChatGPT subscription, using a stand-in program
// that behaves like OpenAI's official program (real logins need a phone + account).
// Claude Code was removed in 0.17.87: its leftovers are cleaned up and bots set to it use ChatGPT.
import { checkEnv, fakeEnv, recorder } from "./_program-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("ChatGPT: sign in by login, then chat in ChatGPT mode; Claude Code is gone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "md-subs-"));
  const bin = path.join(dir, "subs", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(dir, "subs", "lib"), { recursive: true });
  fs.writeFileSync(path.join(dir, "subs", "lib", "ld-musl-aarch64.so.1"), "");
  fs.writeFileSync(path.join(dir, "subs", "lib", "libstdc++.so.6"), "");
  // Stand-in Codex: `login` prints the OpenAI sign-in link and saves auth; `exec` answers (and notes its arguments).
  const argLog = path.join(dir, "codex-args.txt");
  fs.writeFileSync(path.join(bin, "codex"), `#!/bin/sh
[ "$1" = "exec" ] && LD_LIBRARY_PATH= "${process.execPath}" "${recorder}" "${dir}/program.json"
[ "$1" = "login" ] || printf '%s\\n' "$*" >> "${argLog}"
if [ "$1" = "login" ]; then echo "Starting local login server on http://localhost:1455."; echo "If your browser did not open, navigate to this URL to authenticate:"; echo "https://auth.openai.com/oauth/authorize?client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A1455"; sleep 1; mkdir -p "$HOME/.codex"; echo '{}' > "$HOME/.codex/auth.json"; echo "Successfully logged in"; exit 0; fi
for a in "$@"; do [ "$a" = "stale-thread" ] && { echo "Error: thread/resume: thread/resume failed: no rollout found for thread id stale-thread (code -32600)" >&2; exit 1; }; done
echo '{"type":"thread.started","thread_id":"t1"}'
for a in "$@"; do case "$a" in attachments/*) [ -f "$a" ] && echo '{"type":"item.completed","item":{"type":"agent_message","text":"I can open the picture"}}';; esac; done
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Hello from ChatGPT subscription"}}'
echo '{"type":"turn.completed"}'
`, { mode: 0o755 });
  // Claude Code left by an earlier version: its program and sign-in are removed at start.
  fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\necho old\n", { mode: 0o755 });
  fs.mkdirSync(path.join(dir, "subs", "home", "claude", ".claude"), { recursive: true });
  fs.writeFileSync(path.join(dir, "subs", "home", "claude", ".claude", ".credentials.json"), "{}");

  const port = 20000 + Math.floor(Math.random() * 1000);
  const eng = spawn(process.env.ENGINE_NODE ?? process.execPath, [...(process.env.ENGINE_NODE_ARGS ? process.env.ENGINE_NODE_ARGS.split(" ") : []), "dist/engine.cjs"], {
    env: { ...process.env, ...fakeEnv, MAUSDROID_DATA_DIR: dir, MAUSDROID_PORT: String(port), MAUSDROID_TOKEN: "t", MAUSDROID_UI_DIR: "dist/ui" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  eng.stdout.on("data", (d) => (log += d));
  eng.stderr.on("data", (d) => (log += d));
  const call = async (p, method = "GET", body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { authorization: "Bearer t", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return r.json();
  };
  const until = async (fn, what) => {
    for (let i = 0; i < 100; i++) {
      const v = await fn();
      if (v) return v;
      await wait(100);
    }
    throw new Error(`timed out: ${what}`);
  };
  try {
    await until(() => fetch(`http://127.0.0.1:${port}/api/whoami`).then(() => true, () => false), "engine up");
    const settings = await call("/api/settings");
    const ids = settings.providers.map((p) => p.id);
    for (const gone of ["anthropic", "openai", "claude-code", "codex"]) assert.ok(!ids.includes(gone), `${gone} API-key preset removed`);
    assert.equal(ids[0], "chatgpt", "ChatGPT is the subscription");
    assert.ok(!ids.includes("claude"), "Claude Code removed");
    assert.ok(!ids.includes("gemini"), "Gemini removed");
    assert.ok(settings.providers[0].kind === "subscription" && !settings.providers[0].needsKey, "subscriptions need no key");
    assert.deepEqual((await call("/api/subs")).map((x) => x.id), ["chatgpt"], "only ChatGPT can be signed in to");
    assert.equal((await call("/api/subs"))[0].program, "ChatGPT's program", "named ChatGPT, not Codex");
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/subs/claude/signin`, { method: "POST", headers: { authorization: "Bearer t" } })).status, 404, "no Claude sign-in");
    await until(() => !fs.existsSync(path.join(bin, "claude")) && !fs.existsSync(path.join(dir, "subs", "home", "claude")), "Claude Code removed from the phone");

    // ChatGPT: sign-in shows the official OpenAI page, then completes.
    await call("/api/subs/chatgpt/signin", "POST", {});
    const s1 = await until(async () => (await call("/api/subs")).find((s) => s.id === "chatgpt" && s.loginUrl), "chatgpt login url");
    assert.match(s1.loginUrl, /^https:\/\/auth\.openai\.com\/oauth\/authorize/);
    await until(async () => (await call("/api/subs")).find((s) => s.id === "chatgpt").stage === "signed-in", "chatgpt signed in");
    const st = await call("/api/settings");
    assert.equal(st.providers.find((p) => p.id === "chatgpt").enabled, true);
    assert.equal(st.defaultProvider, "chatgpt", "first sign-in becomes the default");

    // Chat with each subscription.
    const bots = (await call("/api/state")).bots;
    await call(`/api/bots/${bots[0].id}/messages`, "POST", { text: "hi" });
    await until(async () => (await call(`/api/bots/${bots[0].id}/messages`)).some((m) => m.text === "Hello from ChatGPT subscription"), "chatgpt reply");
    checkEnv(dir, port, true);
    // ChatGPT mode: no commands, no file changes, no connected apps outside DanDroid's approvals.
    const first = fs.readFileSync(argLog, "utf8").split("\n")[0];
    for (const flag of ["--disable shell_tool", "--disable apps", 'sandbox_mode="read-only"', "mcp_servers.mausdroid.url="]) assert.ok(first.includes(flag), `ChatGPT runs with ${flag}`);
    // Smart model choice: quick requests think less, hard ones more.
    await call(`/api/bots/${bots[1].id}`, "PATCH", { providerId: "chatgpt", model: "auto" });
    fs.writeFileSync(argLog, "");
    await call(`/api/bots/${bots[1].id}/messages`, "POST", { text: "hi" });
    await until(async () => (await call(`/api/bots/${bots[1].id}/messages`)).some((m) => m.text === "Hello from ChatGPT subscription"), "smart quick reply");
    assert.match(fs.readFileSync(argLog, "utf8"), /model_reasoning_effort="low"/, "a quick request uses low effort");
    fs.writeFileSync(argLog, "");
    const before2 = (await call(`/api/bots/${bots[1].id}/messages`)).length;
    await call(`/api/bots/${bots[1].id}/messages`, "POST", { text: "Research and compare the three best ways to plan a school year, step-by-step plan please" });
    await until(async () => (await call(`/api/bots/${bots[1].id}/messages`)).slice(before2).some((m) => m.text === "Hello from ChatGPT subscription"), "smart hard reply");
    assert.match(fs.readFileSync(argLog, "utf8"), /model_reasoning_effort="high"/, "a hard request uses high effort");
    // A bot still set to Claude (e.g. from a backup) is answered by ChatGPT.
    await call(`/api/bots/${bots[2].id}`, "PATCH", { providerId: "claude" });
    await call(`/api/bots/${bots[2].id}/messages`, "POST", { text: "hi" });
    await until(async () => (await call(`/api/bots/${bots[2].id}/messages`)).some((m) => m.text === "Hello from ChatGPT subscription"), "claude bot answered by ChatGPT");

    // Files reach the official program: copied into its folder, pictures passed as images.
    const pic = await call("/api/files/json", "POST", { name: "photo.png", mime: "image/png", b64: Buffer.from("png").toString("base64") });
    await call(`/api/bots/${bots[0].id}/messages`, "POST", { text: "look", attachments: [pic.id] });
    await until(async () => (await call(`/api/bots/${bots[0].id}/messages`)).some((m) => m.text === "I can open the picture"), "codex got the picture");

    // A saved conversation Codex no longer has: DanDroid starts a fresh one by itself.
    await call(`/api/bots/${bots[0].id}`, "PATCH", { cliSession: "stale-thread" });
    const before = (await call(`/api/bots/${bots[0].id}/messages`)).length;
    await call(`/api/bots/${bots[0].id}/messages`, "POST", { text: "still there?" });
    await until(async () => (await call(`/api/bots/${bots[0].id}/messages`)).slice(before).some((m) => m.text === "Hello from ChatGPT subscription"), "reply after a lost conversation");
    const after = (await call(`/api/bots/${bots[0].id}/messages`)).slice(before);
    assert.ok(after.some((m) => m.role === "note" && /fresh conversation/.test(m.text)), "says it started fresh");
    assert.ok(!after.some((m) => m.status === "error"), "no error shown");
    assert.equal((await call("/api/state")).bots.find((b) => b.id === bots[0].id).cliSession, "t1", "the new conversation is saved");

    // Signing out removes the login.
    await call("/api/subs/chatgpt/signout", "POST", {});
    assert.equal((await call("/api/subs")).find((s) => s.id === "chatgpt").stage, "installed");
  } catch (e) {
    console.error(log.slice(-3000));
    throw e;
  } finally {
    eng.kill();
  }
});
