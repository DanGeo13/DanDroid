// The message box goes back to one line once it's empty, a swipe on the chat puts the keyboard away, and hearing nothing
// leads somewhere: a better listener, or a plain reason. Runs where Playwright is installed.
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

/** A phone with only the small listener, on which nothing it hears becomes words. */
async function phone() {
  const st = { heard: { text: "", missed: true, code: 7 }, downloads: [], report: {} };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", async () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      if (req.url === "/local-voice/status") return send({ library: true, listenReady: true, bigEarsFit: true, engines: [], download: null, models: [
        { id: "silero-vad", label: "Voice detection", bytes: 1, installed: true }, { id: "moonshine-tiny-en", label: "Small", bytes: 1, installed: true }, { id: "parakeet-en", label: "Accurate", bytes: 482e6, installed: false }] });
      if (req.url === "/local-voice/download") return st.downloads.push(body.id), send({});
      if (req.url === "/voice/mic-report") return send(st.report);
      if (req.url === "/voice/level") return send({ level: -30, speaking: false });
      if (/listen/.test(req.url)) return await wait(200), send(st.heard);
      if (req.url === "/speech/state") return send({ canHold: true, speaking: false });
      return send({ speaking: false, speech: false });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { st, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test("message box: small when empty, swipe closes it; hearing nothing gets an answer", { skip: !chromium && "Playwright not installed", timeout: 90000 }, async () => {
  const ph = await phone();
  const model = await fakeModel(() => ({ text: "Sure, done. ".repeat(60) }));
  const e = await startEngine({ env: { MAUSDROID_BRIDGE_URL: ph.url, MAUSDROID_BRIDGE_TOKEN: "x" } });
  const browser = await chromium.launch();
  try {
    await useModel(e, model.url);
    await e.call("/api/settings/general", "PUT", { onboardingDone: true });
    // Large text on a narrow phone, where the box used to stay huge.
    const cx = await browser.newContext({ viewport: { width: 385, height: 836 }, hasTouch: true, extraHTTPHeaders: { authorization: "Bearer t" } });
    await cx.addInitScript(() => localStorage.setItem("mausdroid.appearance", JSON.stringify({ scale: 1.3, theme: "dark", sizes: 2 })));
    const page = await cx.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (x) => errors.push(String(x)));
    await page.goto(`${e.base}/`);
    const box = page.locator(".composer textarea");
    const height = () => page.locator(".composer").evaluate((x) => x.getBoundingClientRect().height);
    const focused = () => box.evaluate((x) => document.activeElement === x);
    await box.waitFor();
    const empty = await height();
    assert.ok(empty < 90, `one row when empty, not ${empty}`);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/box-empty.png` });

    await box.click();
    await box.fill("Can you sort out the bookings for me please? Confirm what is outstanding and set up a reminder for the end of every month");
    const long = await height();
    assert.ok(long > empty * 2, `it grows with the words (${empty} to ${long})`);
    // Swipe on the chat: the keyboard goes (the box isn't being typed in) and the draft shrinks but isn't lost.
    const cdp = await cx.newCDPSession(page);
    const swipe = async () => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 190, y: 250 }] });
      for (const y of [262, 280, 320]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 190, y }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await wait(100);
    };
    await swipe();
    assert.equal(await focused(), false);
    assert.ok((await height()) < long - 20, "smaller while you read");
    assert.match(await box.inputValue(), /bookings/);
    await box.click();
    assert.ok(Math.abs((await height()) - long) < 2, "all of it again when you tap it");

    await page.getByRole("button", { name: "Send", exact: true }).click();
    await wait(400);
    assert.equal(await box.inputValue(), "");
    assert.ok(Math.abs((await height()) - empty) < 2, `back to one row after sending, not ${await height()}`);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/box-sent.png` });
    await swipe();
    assert.equal(await focused(), false);

    // The mic button: no words from the small listener, so the good one is offered, and only fetched on a yes.
    const asked = [];
    let yes = false;
    page.on("dialog", (d) => (asked.push(d.message()), yes ? d.accept() : d.dismiss()));
    await page.getByRole("button", { name: "Dictate", exact: true }).click();
    await wait(900);
    assert.match(asked[0] ?? "", /better listener.*482 MB/);
    assert.deepEqual(ph.st.downloads, []);
    await page.reload(); // (asked again once the app is reopened)
    yes = true;
    await page.getByRole("button", { name: "Dictate", exact: true }).click();
    await wait(900);
    assert.deepEqual(ph.st.downloads, ["parakeet-en"]);

    // Another app has the microphone: said plainly.
    ph.st.heard = { text: "", error: "Another app is using the microphone.", blocked: true };
    asked.length = 0;
    await page.getByRole("button", { name: "Dictate", exact: true }).click();
    await wait(900);
    assert.match(asked[0] ?? "", /Another app is using the microphone.*green dot/);

    // The same in a conversation, even after "Not now" to the download.
    await page.evaluate(() => localStorage.setItem("ears-later", "1"));
    await page.getByRole("button", { name: "Speak", exact: true }).click();
    await page.getByText("Another app is using the microphone", { exact: true }).waitFor();
    // It hears, but gets no words: the better listener is offered there too.
    ph.st.heard = { text: "", missed: true, code: 7 };
    await page.getByText("I'm not catching your words").waitFor();
    const get = await page.getByRole("button", { name: "Download (482 MB)" }).boundingBox();
    const bar = await page.locator(".composer").boundingBox();
    assert.ok(get && get.y + get.height <= bar.y, "the button is on the screen");
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/box-voice.png` });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await e.stop();
    model.close?.();
    ph.close();
  }
});
