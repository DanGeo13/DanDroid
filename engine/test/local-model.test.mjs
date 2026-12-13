// The on-phone AI model (Phase 6): picking a source, download / start / stop through the phone bridge, and the
// "Local" provider pointing at the phone's model so a bot's chat really goes there.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fakeModel, startEngine } from "./_engine.mjs";

/** A stand-in phone: the local-model bridge endpoints, recording what it was asked. */
async function fakePhone() {
  const st = { calls: [], models: [], running: null, download: null };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o, code = 200) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      if (req.url.startsWith("/local-model/")) st.calls.push([req.url, body]);
      if (req.url === "/local-model/status")
        return send({ available: true, state: st.running ? "ready" : "off", model: st.running, error: null, models: st.models.map((name) => ({ name, size: 1_800_000_000 })), ramTotal: 12e9, ramFree: 6e9, storageFree: 50e9, download: st.download, downloadError: null, ...(st.port ? { port: st.port } : {}) });
      if (req.url === "/local-model/download") return st.models.push(body.name), send({ ok: true });
      if (req.url === "/local-model/import") return st.models.push("FromLaptop-Q4_K_M.gguf"), send({ ok: true, name: "FromLaptop-Q4_K_M.gguf" });
      if (req.url === "/local-model/start") return (st.running = body.name), send({ ok: true });
      if (req.url === "/local-model/stop") return (st.running = null), send({ ok: true });
      if (req.url === "/local-model/delete") return (st.models = st.models.filter((m) => m !== body.name)), send({ ok: true });
      return send({});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, close: () => server.close() };
}

test("local model: catalog download, custom Hugging Face link, start makes it the Local provider, stop, delete", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    const st0 = (await e.call("/api/local-model")).data;
    assert.equal(st0.available, true);
    assert.ok(st0.catalog.some((c) => c.id === "qwen3-1.7b"));
    // The abliterated (uncensored) builds the Phase 9 plan names are choices too.
    const ab = st0.catalog.find((c) => c.id === "gemma4-e4b-abliterated");
    assert.equal(ab.repo, "mradermacher/Huihui-gemma-4-E4B-it-abliterated-GGUF");
    assert.ok(st0.catalog.some((c) => c.id === "qwen3-0.6b-heretic"));

    // Catalog pick → the official Hugging Face file.
    const d = await e.call("/api/local-model/download", "POST", { id: "qwen3-1.7b" });
    assert.equal(d.status, 200);
    assert.deepEqual(ph.st.calls.find(([u]) => u === "/local-model/download")[1], { url: "https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q8_0.gguf", name: "Qwen3-1.7B-Q8_0.gguf" });

    // A pasted Hugging Face "blob" link becomes a direct download; other hosts and non-GGUF files are refused.
    await e.call("/api/local-model/download", "POST", { url: "https://huggingface.co/someone/tiny-GGUF/blob/main/tiny-Q4_K_M.gguf" });
    assert.deepEqual(ph.st.calls.filter(([u]) => u === "/local-model/download")[1][1], { url: "https://huggingface.co/someone/tiny-GGUF/resolve/main/tiny-Q4_K_M.gguf", name: "tiny-Q4_K_M.gguf" });
    assert.equal((await e.call("/api/local-model/download", "POST", { url: "https://example.com/model.gguf" })).status, 400);
    assert.equal((await e.call("/api/local-model/download", "POST", { url: "https://huggingface.co/a/b/blob/main/README.md" })).status, 400);

    // A file already on the phone (picked with the phone's file picker) is copied in; only picker links are accepted.
    const imp = await e.call("/api/local-model/import", "POST", { uri: "content://com.android.providers.downloads.documents/document/msf%3A42" });
    assert.equal(imp.status, 200);
    assert.equal(imp.data.name, "FromLaptop-Q4_K_M.gguf");
    assert.equal(ph.st.calls.find(([u]) => u === "/local-model/import")[1].uri, "content://com.android.providers.downloads.documents/document/msf%3A42");
    assert.equal((await e.call("/api/local-model/import", "POST", { uri: "file:///data/data/au.mausdroid/files/secret" })).status, 400);
    assert.ok((await e.call("/api/local-model")).data.models.some((m) => m.name === "FromLaptop-Q4_K_M.gguf"));
    await e.call("/api/local-model/delete", "POST", { name: "FromLaptop-Q4_K_M.gguf" });

    // Start → the Local provider points at the phone's model.
    const s = await e.call("/api/local-model/start", "POST", { name: "Qwen3-1.7B-Q8_0.gguf" });
    assert.equal(s.status, 200);
    assert.equal(s.data.model, "Qwen3-1.7B-Q8_0");
    const local = (await e.call("/api/settings")).data.providers.find((p) => p.id === "local");
    assert.equal(local.baseUrl, "http://127.0.0.1:8740/v1");
    assert.equal(local.defaultModel, "Qwen3-1.7B-Q8_0");
    assert.equal(local.enabled, true);
    assert.equal((await e.call("/api/local-model")).data.autoStart, true, "comes back after a restart");

    // Another app took 8740, so the phone's runner moved to 8743: the Local provider follows it.
    ph.st.port = 8743;
    await e.call("/api/local-model");
    assert.equal((await e.call("/api/settings")).data.providers.find((p) => p.id === "local").baseUrl, "http://127.0.0.1:8743/v1");
    ph.st.port = 8740;
    await e.call("/api/local-model");
    assert.equal((await e.call("/api/settings")).data.providers.find((p) => p.id === "local").baseUrl, "http://127.0.0.1:8740/v1");

    await e.call("/api/local-model/stop", "POST", {});
    assert.equal(ph.st.running, null);
    assert.equal((await e.call("/api/local-model")).data.autoStart, false);
    await e.call("/api/local-model/delete", "POST", { name: "tiny-Q4_K_M.gguf" });
    assert.deepEqual(ph.st.models, ["Qwen3-1.7B-Q8_0.gguf"]);
  } finally {
    await e.stop();
    ph.close();
  }
});

test("local model: any bot can manage it from chat, and a chat on the Local provider goes to the phone's model", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  ph.st.models.push("Qwen3-1.7B-Q8_0.gguf");
  const queue = [];
  const cloud = await fakeModel((body) => (["tool", "user"].includes(body.messages.at(-1).role) ? queue.shift() ?? { text: "Done." } : { text: "Done." }));
  // Stands in for llama-server on the phone (OpenAI chat API).
  const onPhone = await fakeModel(() => ({ text: "Hello from the phone." }));
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    // The bots' usual AI is a separate endpoint, so pointing "Local" at the phone doesn't touch it.
    await e.call("/api/settings/providers/cloud", "PUT", { kind: "openai", label: "Cloud", baseUrl: cloud.url, defaultModel: "fake", enabled: true });
    await e.call("/api/settings/general", "PUT", { defaultProvider: "cloud" });
    const st = (await e.call("/api/state")).data;
    const researcher = st.bots.find((b) => b.name === "Researcher");
    await e.call(`/api/bots/${researcher.id}`, "PATCH", { approvalMode: "auto" });
    queue.push({ tool: "local_model", args: { action: "start", name: "Qwen3-1.7B-Q8_0.gguf" } }, { text: "Started." });
    await e.call(`/api/bots/${researcher.id}/messages`, "POST", { text: "run the local model" });
    await e.until(async () => ph.st.running === "Qwen3-1.7B-Q8_0.gguf", "started from chat");

    // Point the Local provider at the stand-in (the real one is 127.0.0.1:8740) and chat with a bot on it.
    const local = (await e.call("/api/settings")).data.providers.find((p) => p.id === "local");
    assert.equal(local.defaultModel, "Qwen3-1.7B-Q8_0");
    await e.call("/api/settings/providers/local", "PUT", { baseUrl: `${onPhone.url}/v1` });
    await e.call(`/api/bots/${researcher.id}`, "PATCH", { providerId: "local", model: null });
    await e.call(`/api/bots/${researcher.id}/messages`, "POST", { text: "hi" });
    await e.until(async () => (await e.call(`/api/bots/${researcher.id}/messages`)).data.some((m) => m.role === "assistant" && /Hello from the phone/.test(m.text)), "answer from the phone model");
    assert.equal(onPhone.seen.at(-1).model, "Qwen3-1.7B-Q8_0");
  } finally {
    await e.stop();
    cloud.close();
    onPhone.close();
    ph.close();
  }
});

test("'use local models only' works with no AI reachable: it switches, starts the phone's AI, and later chats start it again", { timeout: 90000 }, async () => {
  const ph = await fakePhone();
  ph.st.models.push("Qwen3-1.7B-Q8_0.gguf");
  ph.st.port = 8752; // the phone's runner answers on a runner port, like the real one (8740–8760)
  // The phone's model: answers, or (for "add milk") uses the one gateway tool: discover, then execute.
  // A stand-in weather service (Open-Meteo's place search and forecast), the same numbers every day.
  const days = Array.from({ length: 10 }, (_, k) => new Date(Date.now() + (k - 1) * 86_400_000).toISOString().slice(0, 10));
  const wx = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url.startsWith("/v1/search")) return res.end(JSON.stringify({ results: [{ name: "Parramatta", admin1: "New South Wales", country_code: "AU", latitude: -33.81, longitude: 151.0 }] }));
    const fill = (v) => days.map(() => v);
    res.end(JSON.stringify({ daily: { time: days, weather_code: fill(61), temperature_2m_max: fill(27.4), temperature_2m_min: fill(17.2), precipitation_probability_max: fill(70), precipitation_sum: fill(4.2), wind_speed_10m_max: fill(22), uv_index_max: fill(9) } }));
  });
  await new Promise((r) => wx.listen(0, "127.0.0.1", r));
  const wxUrl = `http://127.0.0.1:${wx.address().port}`;
  const onPhone = await fakeModel((body) => {
    const i = body.messages.findLastIndex((m) => m.role === "user");
    const last = JSON.stringify(body.messages[i]);
    // What happened on Dan's phone: a tool name in the action slot, then nothing to say. Now it's guided, the
    // read-only weather tool runs, and an empty answer gets one plain retry.
    if (last.includes("Now answer my last message")) return { text: "Tomorrow in Parramatta: showers, 17 to 27°C, 70% chance of rain." };
    if (last.includes("the weather tomorrow, is it") || body.messages.slice(i).some((m) => m.role === "tool")) {
      const tools = body.messages.slice(i).filter((m) => m.role === "tool");
      if (last.includes("the weather tomorrow, is it") && tools.length === 0) return { tool: "dandroid_gateway", args: { action: "routine_run_now", id: "run_e4a9642f6eb9418b" } };
      if (last.includes("the weather tomorrow, is it") && tools.length === 1) return { tool: "dandroid_gateway", args: { action: "weather_forecast", place: "Parramatta", day: "tomorrow" } };
      if (last.includes("the weather tomorrow, is it")) return { text: "" };
    }
    if (!last.includes("pop milk")) return { text: "Hello from the phone." };
    const toolsSince = body.messages.slice(i).filter((m) => m.role === "tool").length;
    if (toolsSince === 0) return { tool: "dandroid_gateway", args: { action: "discover", query: "add a task to my list" } };
    if (toolsSince === 1) return { tool: "dandroid_gateway", args: { action: "execute", tool: "task_add", args: { title: "Buy milk" } } };
    return { text: "Added milk to your tasks." };
  }, { port: 8752 });
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x", MAUSDROID_OPEN_METEO: wxUrl, MAUSDROID_OPEN_METEO_GEO: wxUrl } });
  try {
    const main = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    const said = async () => (await e.call(`/api/bots/${main.id}/messages`)).data.filter((m) => m.role === "assistant");
    await e.call(`/api/bots/${main.id}/messages`, "POST", { text: "Use local models only" });
    const done = await e.until(async () => (await said()).find((m) => /Only the AI on this phone answers now/.test(m.text)), "switched without an AI");
    assert.match(done.text, /Qwen3-1\.7B-Q8_0/);
    assert.equal(ph.st.running, "Qwen3-1.7B-Q8_0.gguf", "the phone's AI was started");
    assert.equal((await e.call("/api/self-settings")).data.find((s) => s.name === "local_only").value, true);

    await e.call(`/api/bots/${main.id}/messages`, "POST", { text: "hi" });
    await e.until(async () => (await said()).some((m) => /Hello from the phone/.test(m.text)), "answered on the phone");
    const sent = onPhone.seen.at(-1);
    assert.deepEqual(sent.tools.map((t) => t.function.name), ["dandroid_gateway"], "exactly one tool: the gateway");
    assert.ok(JSON.stringify(sent).length / 3 < 4096, "the whole request, tool included, fits the phone model's memory");
    assert.match(JSON.stringify(sent.messages), /the only AI the person allows/);

    // The phone's AI acts through the gateway: discover, then execute (the real task tool, its normal checks).
    await e.call(`/api/bots/${main.id}/messages`, "POST", { text: "can you pop milk on my task list for later" });
    await e.until(async () => (await said()).some((m) => /Added milk/.test(m.text)), "acted through the gateway", 20000);
    assert.ok((await e.call("/api/todos")).data.canWait.some((t) => t.title === "Buy milk"));
    const discovered = onPhone.seen.find((b) => b.messages.at(-1).role === "tool");
    assert.match(JSON.stringify(discovered.messages.at(-1)), /task_add\(title\*/, "discover listed task_add with its required args");
    for (const b of onPhone.seen.slice(-3)) assert.ok(JSON.stringify(b).length / 3 < 4096, "every round fits");

    // "What is the weather tomorrow": it uses the internet through the gateway, even with a muddled first try.
    await e.call(`/api/bots/${main.id}/messages`, "POST", { text: "so umm the weather tomorrow, is it going to be nice do you reckon" });
    await e.until(async () => (await said()).some((m) => /Tomorrow in Parramatta: showers/.test(m.text)), "answered the weather", 20000);
    const rounds = onPhone.seen.filter((b) => JSON.stringify(b.messages).includes("the weather tomorrow, is it"));
    const results = rounds.at(-1).messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    assert.match(results[0], /routine_run_now is a tool, not an action/, "the wrong tool wasn't run, and it was told how to ask");
    assert.match(results[1], /Tomorrow in Parramatta, New South Wales: showers, 17 to 27°C, 70% chance of rain \(about 4\.2 mm\), wind up to 22 km\/h, UV 9/);
    assert.ok(!(await said()).some((m) => /<tool_call>|empty answer/.test(m.text)));

    // Asked plainly, the weather needs no AI at all: plain code answers in about a second.
    const before = onPhone.seen.length;
    await e.call(`/api/bots/${main.id}/messages`, "POST", { text: "Will it rain in Parramatta on Friday?" });
    const quick = await e.until(async () => (await said()).find((m) => /^Friday|in Parramatta, New South Wales/.test(m.text) && /\(Forecast by Open-Meteo\.\)$/.test(m.text) && !/^Tomorrow in Parramatta: showers/.test(m.text)), "quick weather", 10000);
    assert.match(quick.text, /70% chance of rain/);
    assert.equal(onPhone.seen.length, before, "no AI was asked");

    // The phone stopped the model (memory, restart): the next message starts it again instead of failing.
    ph.st.running = null;
    await e.call(`/api/bots/${main.id}/messages`, "POST", { text: "still there?" });
    await e.until(async () => (await said()).filter((m) => /Hello from the phone/.test(m.text)).length === 2, "started again on demand");
    assert.equal(ph.st.running, "Qwen3-1.7B-Q8_0.gguf");

    // Back to online AI, also without an AI.
    await e.call(`/api/bots/${main.id}/messages`, "POST", { text: "use online AI again" });
    await e.until(async () => (await said()).some((m) => /online AI is allowed again/.test(m.text)), "switched back");
    assert.equal((await e.call("/api/self-settings")).data.find((s) => s.name === "local_only").value, false);
  } finally {
    await e.stop();
    onPhone.close();
    ph.close();
    wx.close();
  }
});

test("with no model downloaded, 'local only' says exactly what's missing", { timeout: 60000 }, async () => {
  const ph = await fakePhone();
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  try {
    const main = (await e.call("/api/state")).data.bots.find((b) => b.name === "Main");
    await e.call(`/api/bots/${main.id}/messages`, "POST", { text: "local only" });
    const m = await e.until(async () => (await e.call(`/api/bots/${main.id}/messages`)).data.find((x) => x.role === "assistant"), "reply");
    assert.match(m.text, /no AI model is downloaded on this phone yet/);
  } finally {
    await e.stop();
    ph.close();
  }
});
