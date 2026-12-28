// The chat's look in a real browser at phone size: the one-time text size reset, times only after a pause, buttons on tap,
// the drawer of chats, and the bottom bar folding away while reading back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startEngine } from "./_engine.mjs";

let chromium;
try { chromium = createRequire(import.meta.url)("playwright").chromium; } catch { /* no browser here: skipped */ }

test("smaller text once, times after a pause, buttons on tap, a drawer, and a bar that folds", { skip: !chromium && "no browser", timeout: 90_000 }, async () => {
  const e = await startEngine(), browser = await chromium.launch(), errors = [];
  try {
    await e.call("/api/settings/general", "PUT", { onboardingDone: true });
    const page = await browser.newPage({ viewport: { width: 385, height: 800 }, extraHTTPHeaders: { authorization: "Bearer t" } });
    page.on("pageerror", (x) => errors.push(x.message));
    const base = Date.now() - 5 * 3_600_000, texts = Array.from({ length: 16 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", text: `Message ${i}. ${"Some words to read here. ".repeat(8)}`, status: "done", at: new Date(base + i * 60_000 + (i >= 8 ? 3_600_000 : 0)).toISOString() }));
    await page.route(/\/api\/bots\/[^/]+\/messages/, (r) => r.fulfill({ json: texts }));
    await page.goto(`${e.base}/`);
    await page.evaluate(() => localStorage.setItem("mausdroid.appearance", JSON.stringify({ scale: 1.3, theme: "dark" })));
    await page.reload();
    await page.waitForSelector(".msg");
    const root = () => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
    assert.equal(await root(), "16px", "a bigger size from before goes back to Default");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark", "the theme stays");
    await page.evaluate(() => localStorage.setItem("mausdroid.appearance", JSON.stringify({ ...JSON.parse(localStorage.getItem("mausdroid.appearance")), scale: 1.3 })));
    await page.reload();
    await page.waitForSelector(".msg");
    assert.equal(await root(), "20.8px", "a size chosen since is kept");
    await page.evaluate(() => localStorage.removeItem("mausdroid.appearance"));
    await page.reload();
    await page.waitForSelector(".msg");

    const times = await page.locator(".msg-list > .day").count();
    assert.ok(times === 2 || times === 3, `${times} times shown: the start, the hour's pause, and perhaps midnight`);
    assert.equal(await page.locator(".resp-actions").count(), 1, "only the newest reply has its buttons out");
    await page.locator(".msg:not(.mine) .bubble").nth(5).click();
    assert.equal(await page.locator(".resp-actions").count(), 2);
    assert.equal(await page.locator(".stamp").count(), 1);

    await page.locator(".messages").hover();
    await page.mouse.wheel(0, -1500);
    await page.waitForSelector(".bar-back");
    await page.waitForSelector(".signnav", { state: "hidden" });
    await page.click(".bar-back");
    await page.waitForSelector(".signnav", { state: "visible" });
    await page.click(".bar-back");
    await page.click(".to-live");
    await page.waitForSelector(".signnav", { state: "visible" });
    assert.equal(await page.locator(".bar-back").count(), 0);

    await page.click(".chats-button");
    await page.waitForSelector(".drawer .sidebar", { state: "visible" });
    assert.ok(await page.locator(".main").evaluate((el) => el.inert), "the chat behind can't be used by mistake");
    await page.waitForTimeout(400);
    await page.mouse.click(375, 400);
    await page.waitForSelector(".sidebar", { state: "hidden" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 385);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); e.stop(); }
});
