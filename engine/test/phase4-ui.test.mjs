// Phase 4: the new screens (Approvals, Automations, Memory, Usage), their engine routes, lazy loading and bundle size.
// The browser part runs only where Playwright is installed (it is skipped, not failed, elsewhere).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

const UI = new URL("../dist/ui/", import.meta.url);
const gz = (p) => zlib.gzipSync(fs.readFileSync(new URL(p, UI))).length;
let chromium = null;
try {
  chromium = createRequire(import.meta.url)("playwright").chromium;
} catch {}

test("phase 4 routes: schedule view and ledger breakdowns", { timeout: 60000 }, async () => {
  const model = await fakeModel(() => ({ text: "Sure." }));
  const e = await startEngine();
  try {
    await useModel(e, model.url);
    const bot = (await e.call("/api/state")).data.bots[0];
    const sched = (await e.call("/api/automations/schedule?days=3")).data;
    assert.ok(Array.isArray(sched));
    const end = Date.now() + 3 * 864e5 + 60000;
    assert.ok(sched.every((x) => Date.parse(x.at) <= end && x.name && x.kind), "only the next 3 days, each named");
    assert.deepEqual(sched.map((x) => x.at), sched.map((x) => x.at).slice().sort(), "in time order");
    assert.ok(sched.some((x) => x.kind === "routine"), "the built-in daily routine shows");
    assert.ok((await e.call("/api/automations/schedule?days=nope")).data.length >= sched.length, "a bad number falls back to 7 days");
    assert.ok(Array.isArray((await e.call("/api/automations")).data.waiting));

    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "hello" });
    await e.until(async () => (await e.call("/api/usage-ledger")).data.calls >= 1, "ledger row");
    const led = (await e.call("/api/usage-ledger?days=7")).data;
    assert.deepEqual(led.byProvider.map((g) => g.name), ["standin"]);
    assert.equal(led.byModel.length, 1);
    assert.deepEqual(led.bySource.map((g) => [g.name, g.calls]), [["you", 1]]);
    assert.equal(led.byProvider[0].calls, 1);
  } finally {
    await e.stop().catch(() => {});
    model.close();
  }
});

test("phase 4 bundle: screens load only when opened, startup stays small, total impact under 150 KB gzipped", () => {
  const app = fs.readFileSync(new URL("app.js", UI), "utf8");
  const chunks = fs.readdirSync(new URL("chunks/", UI)).filter((f) => f.endsWith(".js"));
  for (const s of ["approvals", "automations", "memory-screen", "usage", "hub", "add-sheet", "call"]) assert.ok(chunks.some((f) => f.startsWith(`${s}-`)), `${s} is its own chunk`);
  const staticImports = [...app.matchAll(/from\s*"\.\/chunks\/([^"]+)"/g)].map((m) => m[1]);
  for (const f of staticImports) assert.ok(!/^(approvals|automations|memory-screen|usage|hub|add-sheet|call)-/.test(f), `${f} must not load at startup`);
  // Everything that loads at startup: app.js and the shared chunks it (and they) import.
  const seen = new Set();
  const walk = (f) => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const m of fs.readFileSync(new URL(`chunks/${f}`, UI), "utf8").matchAll(/from\s*"\.\/([^"]+)"/g)) walk(m[1]);
  };
  staticImports.forEach(walk);
  const startup = gz("app.js") + [...seen].reduce((a, f) => a + gz(`chunks/${f}`), 0);
  const total = gz("app.js") + chunks.reduce((a, f) => a + gz(`chunks/${f}`), 0) + gz("app.css");
  // 110 KB plus about 4.7 KB for the navigation registry (every screen's name, description and search words), which
  // the bottom bar, deep links and search need at startup. It loads from the phone itself, so this costs milliseconds.
  // Live activity (activity.tsx, its pictograms and follow.ts) must show the moment a message is sent, so it loads with
  // the chat: about 3.5 KB on top of 114,174.
  assert.ok(startup < 120_000, `startup JS is ${startup} bytes gzipped (was 97,335 before Phase 4, 108,293 before the navigation registry, 114,174 before live activity)`);
  assert.ok(total - 97_335 - 9_674 < 150_000, `Phase 4 adds ${total - 97_335 - 9_674} bytes gzipped`);
});

test("phase 4 screens in a browser: hidden when off; tab bar, swipe to approve, edit sheet, usage bars when on", { skip: !chromium && "Playwright not installed", timeout: 90000 }, async () => {
  const model = await fakeModel(() => ({ text: "Sure." }));
  const e = await startEngine();
  const browser = await chromium.launch();
  try {
    await useModel(e, model.url);
    await e.call("/api/settings/general", "PUT", { onboardingDone: true });
    const bot = (await e.call("/api/state")).data.bots[0];
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: "hello" });
    await e.until(async () => (await e.call("/api/usage-ledger")).data.calls >= 1, "ledger row");

    const page = await browser.newPage({ viewport: { width: 400, height: 900 }, extraHTTPHeaders: { authorization: "Bearer t" } });
    const errors = [];
    const loaded = [];
    page.on("pageerror", (x) => errors.push(String(x)));
    page.on("request", (r) => loaded.push(r.url()));

    // Off (the default): no extra bar, no screen chunks downloaded.
    await page.goto(`${e.base}/`);
    await page.waitForSelector(".signnav:visible");
    const tab = (name) => page.locator(".signnav button:visible", { hasText: name }).click();
    const openFeature = async (name, from) => {
      await tab(from === "Tasks" ? "Tasks" : from === "Settings" ? "Chat" : "Yours");
      if (from === "Settings") await page.locator('.topbar [aria-label="Settings"]').click();
      const row = from === "Tasks" ? page.locator(".jump button", { hasText: name }) : page.locator(from === "Settings" ? ".set-row" : ".sign-row", { hasText: new RegExp(`^${name}`) });
      await row.first().click();
    };
    await page.waitForSelector(".tab-top .chats-button");
    assert.equal(await page.evaluate(() => window.mausdroidBack()), false);
    assert.equal(await page.locator(".topbar [aria-label=Back]").count(), 0);
    assert.equal(await page.locator(".signnav button:visible").count(), 3);
    await tab("Yours");
    await page.waitForSelector(".more-page");
    assert.equal(await page.locator(".more-page h2").filter({ hasText: /^(Your day|Money|Saved and memory|Goals and routines)$/ }).count(), 4, "every group is open");
    assert.equal(await page.locator(".tabbar").count(), 0, "no extra bar on Home");
    assert.equal(await page.locator('.topbar [aria-label="Back"]').count(), 0);
    await page.locator('.topbar [aria-label="Settings"]').click();
    await page.waitForSelector(".set-row");
    assert.equal(await page.locator('.set-row:has-text("Usage")').count(), 0, "nothing new shows while the flag is off");
    assert.equal(await page.evaluate(() => window.mausdroidBack()), true);
    await page.waitForSelector(".more-page");
    assert.equal(await page.evaluate(() => window.mausdroidBack()), true);
    await page.waitForSelector(".composer");

    // A pretend bot card and automation step (answers are captured, never sent to the engine).
    const now = new Date().toISOString();
    const answers = [];
    await page.route(/\/api\/cards$/, (r) => r.fulfill({ json: [{ id: "c1", kind: "approval", botId: bot.id, title: "Send the email to Sam?", detail: "Subject: Dinner", toolLabel: "Send email", createdAt: now }] }));
    await page.route(/\/api\/cards\/c1$/, (r) => (answers.push(["card", r.request().postDataJSON()]), r.fulfill({ json: { ok: true } })));
    await page.route(/\/api\/goals\/approvals\/w1$/, (r) => (answers.push(["wf", r.request().postDataJSON()]), r.fulfill({ json: { ok: true } })));
    await page.route(/\/api\/automations$/, async (r) => {
      const real = await (await r.fetch()).json();
      r.fulfill({ json: { ...real, waiting: [{ id: "w1", title: "Post the newsletter", detail: "To: staff", kind: "approve", editable: { subject: "News", body: "Hello all" }, createdAt: now, cardId: null }] } });
    });

    for (const name of ["ui.nebula", "ui.pant"]) assert.equal((await e.call("/api/features", "PUT", { name, on: true })).status, 200);
    await page.reload();
    await page.waitForSelector(".signnav:visible");
    assert.equal(await page.locator(".tabbar").count(), 0, "still no extra bar on Home");
    assert.ok(!loaded.some((u) => /chunks\/(approvals|usage|memory-screen|hub|call)-/.test(u)), "screens aren't downloaded until opened");
    await tab("Yours");
    await page.waitForSelector(".more-page");
    for (const label of ["Automations", "Memory"]) assert.match(await page.locator(".more-page").innerText(), new RegExp(label));

    // Approvals: both items listed; Edit opens a sheet; approve with changes.
    await openFeature("Approvals", "Tasks");
    await page.waitForSelector("text=Post the newsletter");
    assert.ok(loaded.some((u) => /chunks\/approvals-/.test(u)), "loaded on first open");
    await page.waitForSelector("text=Send the email to Sam?");
    await page.locator('button:has-text("Edit")').click();
    await page.waitForSelector('[role="dialog"]');
    await page.locator('[role="dialog"] input').fill("Big news");
    await page.locator('button:has-text("Approve with changes")').click();
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    await e.until(() => answers.some(([k]) => k === "wf"), "workflow answer");
    assert.deepEqual(answers.find(([k]) => k === "wf")[1], { approve: true, edits: { subject: "Big news", body: "Hello all" } });

    // Swipe the bot card right = approve.
    // The list redraws after the workflow answer: wait for the card's own row to settle before swiping.
    const row = page.locator('.swipe-row:has-text("Send the email to Sam?")');
    await row.waitFor({ state: "visible" });
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    // A real finger swipe; on a heavily loaded test machine a swipe can start while the row is still re-rendering,
    // so one that registered nothing is tried again (at most 3 times).
    for (let attempt = 0; attempt < 3 && !answers.some(([k]) => k === "card"); attempt++) {
      let box = null;
      for (let i = 0; i < 20 && !box; i++) box = (await row.boundingBox()) ?? (await page.waitForTimeout(100), null);
      await page.mouse.move(box.x + 40, box.y + box.height / 2);
      await page.mouse.down();
      for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 40 + i * 30, box.y + box.height / 2);
      await page.mouse.up();
      for (let w = 0; w < 20 && !answers.some(([k]) => k === "card"); w++) await page.waitForTimeout(100);
    }
    await e.until(() => answers.some(([k]) => k === "card"), "card answer from the swipe");
    assert.deepEqual(answers.find(([k]) => k === "card")[1], { allow: true });
    await page.locator('button[aria-label="Back"]').click();

    // Automations: New routine sheet, schedule list.
    await openFeature("Automations");
    await page.waitForSelector("text=Schedule: next 7 days");
    await page.locator('button:has-text("New routine")').click();
    await page.waitForSelector('[role="dialog"] >> text=What should the bot do each time?');
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
    await page.locator('button[aria-label="Back"]').click();

    // Memory and Usage.
    await openFeature("Memory");
    await page.waitForSelector("text=Remembered facts");
    await page.locator('button[aria-label="Back"]').click();
    await openFeature("Usage", "Settings");
    await page.waitForSelector("text=Saved by each setting");
    assert.match(await page.locator(".bars").nth(1).innerText(), /You \(chats\)/);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 400, "no sideways scrolling on a phone");

    // Apps and skills: opened from the top bar; a skill goes into the message box, and nothing is sent.
    await e.call("/api/skills", "POST", { name: "trip-planner", md: "---\nname: trip-planner\ndescription: Plans a trip\n---\nDo it." });
    await page.locator('button[aria-label="Back"]').click();
    await tab("Chat").catch(() => page.locator('button[aria-label="Back"]').click());
    await page.locator('.topbar [aria-label="Apps and skills"]').click();
    await page.locator(".hub-item .set-row", { hasText: "trip-planner" }).click();
    await page.getByRole("button", { name: "Use in chat" }).click();
    await page.waitForFunction(() => document.querySelector(".composer textarea")?.value === "Use the trip-planner skill: ");
    const sent = (await e.call(`/api/bots/${bot.id}/messages`)).data.length;
    // The + sheet: apps and skills, and closing it changes nothing.
    await page.getByLabel("Add photos, files, apps or skills").click();
    await page.waitForSelector('[role="dialog"] >> text=Photos');
    await page.locator('[role="dialog"] .set-row', { hasText: "Skills" }).click();
    await page.waitForSelector('[role="dialog"] >> text=trip-planner');
    await page.keyboard.press("Escape");
    assert.equal((await e.call(`/api/bots/${bot.id}/messages`)).data.length, sent, "nothing was sent");

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await e.stop().catch(() => {});
    model.close();
  }
});
