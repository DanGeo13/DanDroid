// Talking and dictating happen inside the chat: the message box shows your voice while you dictate (Cancel, Done,
// Send), and a conversation puts the orb above the message box, with Mute and End in it. Runs where Playwright is installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { fakeModel, startEngine, useModel, wait } from "./_engine.mjs";

let chromium = null;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {
  /* not installed here */
}

/** A phone with DanDroid's own listener: it hears `say` once Done is tapped (or the conversation listens). */
async function phone() {
  const st = { say: "", done: () => {}, dictations: 0 };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", async () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      if (req.url === "/local-voice/status") return send({ library: true, listenReady: true, models: [], engines: [], download: null });
      if (req.url === "/voice/level") return send({ level: -30, speaking: false });
      if (req.url === "/voice/listen-done") return st.done(), send({});
      if (req.url === "/voice/listen-local" && body.dictate) {
        st.dictations++;
        await new Promise((r) => (st.done = r));
        return send({ text: st.say });
      }
      if (/listen/.test(req.url)) return await wait(300), send({ text: "", missed: true });
      if (/^\/speech/.test(req.url)) return res.writeHead(404), res.end("{}");
      return send({ speaking: false, speech: false });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { st, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test("dictation: Cancel drops the words, Done keeps them to read, Send sends them; talking stays in the chat", { skip: !chromium && "Playwright not installed", timeout: 90000 }, async () => {
  const ph = await phone();
  const model = await fakeModel(() => ({ text: "Sure." }));
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  const browser = await chromium.launch();
  try {
    await useModel(e, model.url);
    await e.call("/api/settings/general", "PUT", { onboardingDone: true });
    const bot = (await e.call("/api/state")).data.bots[0];
    const mine = async () => (await e.call(`/api/bots/${bot.id}/messages`)).data.filter((m) => m.role === "user").map((m) => m.text);
    const page = await browser.newPage({ viewport: { width: 400, height: 900 }, extraHTTPHeaders: { authorization: "Bearer t" } });
    const errors = [];
    page.on("pageerror", (x) => errors.push(String(x)));
    await page.goto(`${e.base}/`);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const box = () => page.locator(".composer textarea").inputValue();
    const dictate = async (words, end) => {
      const before = ph.st.dictations;
      ph.st.say = words;
      await button("Dictate").click();
      await e.until(() => ph.st.dictations > before, "the phone listens");
      await page.waitForSelector(".dictating-line");
      await button(end).click();
      await page.waitForFunction(() => !document.querySelector(".dictating"));
    };

    await dictate("throw this away", "Cancel dictation");
    await page.waitForTimeout(500);
    assert.equal(await box(), "", "cancelled words are dropped");
    await dictate("Buy some milk", "Done talking");
    await page.waitForFunction(() => /milk/i.test(document.querySelector(".composer textarea").value));
    assert.deepEqual(await mine(), [], "Done never sends by itself");
    await dictate("and bread", "Send what I said");
    await e.until(async () => (await mine()).length === 1, "Send sends it");
    assert.match((await mine())[0], /milk and bread/i);
    assert.equal(await box(), "");

    // Talking: the chat stays, the orb joins it, and the message box has Mute and End.
    await button("Speak").click();
    await page.waitForSelector(".voice-inline .orb");
    assert.ok(await page.locator(".messages").isVisible(), "the chat stays on screen");
    assert.equal(await page.locator(".voice").count(), 0, "no separate voice screen");
    await button("Mute").click();
    await button("Unmute").click();
    await button("End the conversation").click();
    await page.waitForFunction(() => !document.querySelector(".voice-inline"));
    await button("Speak").waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await e.stop().catch(() => {});
    model.close();
    ph.close();
  }
});
