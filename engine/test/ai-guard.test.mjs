// Nothing sent to an AI may hold a password, one-time code, cookie, sign-in key or private key.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ai-guard-"));
const m = await load("test/_ai-guard-entry.ts");
const H = m.HIDDEN;
// Made-up values, joined here so no real-looking key sits in this public file.
const j = (...parts) => parts.join("");
const jwt = j("eyJhbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".", "abcDEF123456ghiJKL");

// [text, the secret inside it]
const SECRET = [
  ["My wifi password is Gumtree42!", "Gumtree42!"],
  ["Password: hunter2", "hunter2"],
  ["password=hunter2&x=1", "hunter2"],
  ["The password is banana", "banana"],
  ['password: "correct horse battery"', "correct horse battery"],
  ["Password for the staff portal: Tr0ub4dor", "Tr0ub4dor"],
  ["Password:\nTr0ub4dor&3", "Tr0ub4dor&3"],
  ["I changed my password to Magpie77", "Magpie77"],
  ["Wi-Fi key: 9f8e7d6c", "9f8e7d6c"],
  ["Passcode: 849201", "849201"],
  ["Your verification code is 482913.", "482913"],
  ["Your verification code\n\n  482 913\n\nIt expires in 10 minutes", "482 913"],
  ["Use the one-time code below to sign in.\n\n482913", "482913"],
  ["Your security code expires in 10 minutes: 482913", "482913"],
  ["G-482913 is your Google verification code.", "G-482913"],
  ["482913 is your Example code", "482913"],
  ["Your Example code is: 4829", "4829"],
  ["Enter this code to sign in: 77120", "77120"],
  ["Hi Dan, code 550192. Don't share it with anyone.", "550192"],
  ["OTP 5501", "5501"],
  ["Use 7731 to sign in", "7731"],
  ["My PIN is 4821", "4821"],
  [`{"user":"d","password":"s3cret","ok":true}`, "s3cret"],
  [String.raw`{"body":"{\"access_token\":\"abcd1234efgh\"}"}`, "abcd1234efgh"],
  ["Cookie: sid=abc123def; theme=dark", "abc123def"],
  ["set-cookie: SESSION=Zm9vYmFy; Path=/; HttpOnly", "Zm9vYmFy"],
  ["PHPSESSID=0123456789abcdef0123", "0123456789abcdef0123"],
  [`Authorization: Bearer ${jwt}`, jwt],
  ["curl -H 'Authorization: Basic ZGFuOnBhc3N3b3Jk1'", "ZGFuOnBhc3N3b3Jk1"],
  [`token ${jwt} here`, jwt],
  ["https://dan:s3cretpw@files.example.com/x", "s3cretpw"],
  ["https://example.com/cb?access_token=abc123xyz&state=1", "abc123xyz"],
  ["https://example.com/login?token=a1b2c3d4e5f6a7b8c9", "a1b2c3d4e5f6a7b8c9"],
  ["https://example.com/reset-password/a1b2c3d4e5f6a7b8c9d0e1", "a1b2c3d4e5f6a7b8c9d0e1"],
  [j("OPENAI_API_KEY=", "sk-", "proj-abc123def456ghi789"), j("sk-", "proj-abc123def456ghi789")],
  [j("ghp", "_", "a1B2c3D4e5F6g7H8i9J0k1L2"), j("ghp", "_", "a1B2c3D4e5F6g7H8i9J0k1L2")],
  [j("AI", "za", "SyA1234567890abcdefghijklmnopqrstu"), j("AI", "za", "SyA1234567890abcdefghijklmnopqrstu")],
  [j("AK", "IA", "ABCDEFGH12345678"), j("AK", "IA", "ABCDEFGH12345678")],
  ["client_secret = 9a8b7c6d5e4f3g2h1i", "9a8b7c6d5e4f3g2h1i"],
  [j("-----BEGIN ", "PRIVATE KEY-----\nMIIEvQabc\nxyz\n-----END ", "PRIVATE KEY-----"), "MIIEvQabc"],
];

const FINE = [
  "I forgot my password. Can you help me reset it?",
  "The password is wrong", "Your password is required", "password is too short", "Password was changed yesterday",
  "Your password will expire in 14 days", "Never ask for their password in chat.", "Remind me to change my password on Friday",
  "Password reset email sent to Dan at 3:45", "Email: Password: Sign in Forgot password?", "Password: ********", "Admin password is asked only on the Mac", "the prompt (`Password:` or `[sudo] password`) appears", '"cookie": "^1.0.2"',
  "const password = getSecret(name);", "password: string", "password = process.env.PASSWORD",
  "Postcode: 2150", "Post code 2150, Parramatta", "error code 5001", "Status code: 4040", "Discount code: SUMMER2026",
  "Course code 4821 starts Monday", "The code is in room 1204", "Booking reference 482913", "Flight QF1234 at 0915",
  "Order 48291034 has shipped", "Call me on 0412 345 678", "BSB 062-000", "Invoice 20261222 for $4,829.00", "2026-12-22T09:15:00Z",
  "verification code", "Please send the verification code when it arrives", "Two-factor is on",
  "Security codes were introduced in 2019-01-04", "pin the note to the top", "Drop a pin 1500 m from home",
  "The secret to good bread is time", "Secret Santa: 24 December", "It's no secret: we won 3-2",
  "Cookies: we baked 24 of them", "This site uses cookies = yes", "Bearer of good news and great expectations",
  '{"nextPageToken":"CAUQAA1234567890abcdef","session_id":"trs_abc123def456"}', '{"token_count":123456,"key":"song"}',
  "https://www.youtube.com/shorts/c6YTnxaa47I?is=r8eMbf_9GtpFwOtv", "https://docs.google.com/document/d/1A2b3C4d5E6f7G8h9I0jKLMNOP/edit?tab=t.0",
  "https://example.com/login?next=/home", "https://maps.google.com/?q=-33.8,151.0&key=place", "https://github.com/a/b/commit/06db0351b2c3d4e5f60718293a4b5c6d7e8f9012",
  "Use code review before you merge 1500 lines", "Year 6 login day is 14 March 2027", "sign-in opens 0830",
  "Basic arithmetic for beginners", "The key is under the mat", "Key: C major", "Read chapter 12: The Passcode of Life",
];

test("passwords, codes, cookies and keys are hidden, and the words around them stay", () => {
  for (const [text, secret] of SECRET) {
    const out = m.cleanForAI(text);
    assert.ok(!out.includes(secret), `still there: ${text}\n→ ${out}`);
    assert.ok(out.includes(H), text);
    assert.equal(m.cleanForAI(out), out, `cleaning twice changes nothing: ${out}`);
  }
  assert.equal(m.cleanForAI("Hi Dan, your verification code is 482913. See you at 5."), `Hi Dan, your verification code is ${H}. See you at 5.`);
  assert.equal(JSON.parse(m.cleanForAI('{"user":"d","password":"s3cret","ok":true}')).ok, true, "data stays readable");
});

test("ordinary text is left exactly as it is", () => {
  for (const text of FINE) assert.equal(m.cleanForAI(text), text);
});

test("DanDroid's own instructions and tools aren't changed", async () => {
  const bot = m.createBot({ name: "Plain", persona: "Helps with school and home." });
  const prompt = m.systemPrompt(bot);
  assert.equal(m.cleanForAI(prompt), prompt);
  const tools = await m.toolsFor(bot);
  assert.ok(tools.length > 20);
  for (const t of tools) assert.equal(m.cleanForAI(t.spec.description), t.spec.description, t.spec.name);
});

test("a key saved in DanDroid never goes out, whatever it looks like", async () => {
  await m.setSecret("provider:x", "plainlookingwords");
  assert.equal(m.cleanForAI("it says plainlookingwords here"), `it says ${H} here`);
  assert.ok(!m.cleanForAI(`x ${m.config.localToken} y`).includes(m.config.localToken));
  await m.setSecret("provider:x", null);
  assert.equal(m.cleanForAI("it says plainlookingwords here"), "it says plainlookingwords here");
});

test("a secret's own field in data is hidden", () => {
  assert.deepEqual(m.cleanData({ user: "d", password: "banana", n: 3, list: [{ cookie: "a=b" }], pageToken: "abc123" }),
    { user: "d", password: H, n: 3, list: [{ cookie: H }], pageToken: "abc123" });
});

const everything = SECRET.map(([text]) => text).join("\n\n----\n\n");
const nothingIn = (sent, where) => {
  const flat = [sent, sent.replaceAll("\\\\", "\\").replaceAll('\\"', '"')];
  // Checked one at a time: a short secret can also be part of an ordinary number elsewhere in the request.
  for (const [, secret] of SECRET) if (secret.length > 5) for (const f of flat) assert.ok(!f.includes(secret), `${where} sent ${secret}`);
  assert.ok(sent.includes("hidden by DanDroid"), `${where} sent nothing to check`);
};
const secretChat = () => [
  { role: "user", content: [{ type: "text", text: everything }] },
  { role: "assistant", content: [{ type: "text", text: everything }, { type: "tool_use", id: "t1", name: "web_fetch", input: { url: "https://dan:s3cretpw@files.example.com/x", password: "banana-split" } }] },
  { role: "user", content: [{ type: "tool_result", toolUseId: "t1", content: everything }] },
];

test("API-key providers: nothing secret in the request, and the chat on the phone isn't changed", async (t) => {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => { sent.push(init.body); return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } }); });
  const messages = secretChat();
  const before = JSON.stringify(messages);
  const req = { model: "m", system: everything, messages, tools: [], onText() {} };
  await m.openaiTurn(req, "http://ai.invalid/v1", "k");
  await m.anthropicTurn(req, "k");
  assert.equal(sent.length, 2);
  for (const [i, body] of sent.entries()) {
    nothingIn(body, `provider ${i}`);
    assert.ok(!body.includes("banana-split"));
  }
  assert.equal(JSON.stringify(messages), before);
});

test("ChatGPT's program: nothing secret in the message, instructions or attached text files", async () => {
  let body = "";
  const server = http.createServer((q, s) => { q.on("data", (d) => (body += d)); q.on("end", () => s.end(JSON.stringify({ type: "turn.completed" }) + "\n")); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const file = m.saveFile("notes.txt", "text/plain", Buffer.from(everything));
    const p = { id: "c", kind: "subscription", subId: "chatgpt", runOn: "computer", computerUrl: `http://127.0.0.1:${server.address().port}`, enabled: true };
    for await (const _ of m.runCli(p, { prompt: everything, systemPrompt: everything, mcpUrl: "", mcpToken: "-", attachments: [file] }, AbortSignal.timeout(20_000)));
    nothingIn(body, "ChatGPT");
    nothingIn(Buffer.from(JSON.parse(body).files[0].b64, "base64").toString("utf8"), "attached file");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-out-"));
    nothingIn(fs.readFileSync(path.join(dir, m.exportTo(dir, [file])[0]), "utf8"), "file for the phone's program");
    // Files that aren't text, or have nothing to hide, are copied byte for byte.
    const raw = Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x80]);
    for (const [name, mime] of [["a.png", "image/png"], ["b.txt", "text/plain"]])
      assert.deepEqual(fs.readFileSync(path.join(dir, m.exportTo(dir, [m.saveFile(name, mime, raw)])[0])), raw);
  } finally {
    server.close();
  }
});

const callTool = async (bot, name, args) => {
  let out = "", close = () => {};
  await m.handleMcp(bot.id, { method: "POST", headers: { authorization: "Bearer " + m.mcpTokenFor(bot.id) } },
    { destroyed: false, once(_e, f) { close = f; }, writeHead() { return this; }, end(x) { out = x; } }, { id: 1, method: "tools/call", params: { name, arguments: args } });
  close();
  return out;
};

test("tool results ChatGPT reads: nothing secret", async () => {
  const bot = m.createBot({ name: "Reader", persona: "Reads." });
  const file = m.saveFile("letter.txt", "text/plain", Buffer.from(everything));
  nothingIn(await callTool(bot, "file_read", { file_id: file.id }), "file_read");
});

test("the hidden note can't be saved over the real thing, sent or typed", async () => {
  const bot = m.createBot({ name: "Writer", persona: "Writes.", approvalMode: "auto" });
  const tool = { spec: { name: "note_save", description: "", inputSchema: {} }, run: async () => "ok" };
  const r = await m.gate(bot, tool, { text: `wifi ${H}`, deep: [] });
  assert.equal(r.allow, false);
  assert.equal(r.reason, m.HIDDEN_IN_ACTION);
  assert.equal((await m.gate(bot, tool, { text: "wifi is on" })).allow, true);
});

test("long text is checked quickly", () => {
  const long = [`${"Meeting notes for Tuesday, code and password policy. ".repeat(4000)}`, "password ".repeat(25_000), "verification code ".repeat(12_000), "a1".repeat(100_000), `https://${"login/".repeat(30_000)}`, '"password":"'.repeat(15_000), " \n".repeat(100_000)];
  for (const text of long) {
    const start = performance.now();
    m.cleanForAI(text);
    const ms = performance.now() - start;
    assert.ok(ms < 1500, `${Math.round(ms)} ms for ${text.slice(0, 20)}`);
  }
});
