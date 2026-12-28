// Navigation checks (NAVIGATION_RULES.md). The registry in ui/src/nav/registry.ts is the single source of truth for
// every screen; these tests keep it complete and keep the rules true: exactly three primary destinations, every
// feature within three taps, one canonical route each, every deep link the engine or Android app sends resolves,
// plain labels, labelled icon buttons, 48dp touch targets, consistent Back and state restoration.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { load } from "./_load.mjs";

const nav = await load("test/_nav-entry.ts");
const root = new URL("../../", import.meta.url).pathname;
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const walk = (dir, ext) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name), ext) : d.name.endsWith(ext) ? [path.join(dir, d.name)] : []));
const ctxAll = { flag: () => true, remote: false };
const ctxNone = { flag: () => false, remote: false };
const main = read("ui/src/main.tsx");

test("IDs, routes and deep-link prefixes are unique (one canonical destination each)", () => {
  const ids = nav.FEATURES.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate feature ID");
  const routes = nav.FEATURES.filter((f) => f.route).map((f) => JSON.stringify(f.route));
  assert.deepEqual(routes.filter((r, i) => routes.indexOf(r) !== i), [], "two features share a route");
  const owned = nav.FEATURES.flatMap((f) => f.owns);
  assert.deepEqual(owned.filter((k, i) => owned.indexOf(k) !== i), [], "two features own the same screen");
  const links = nav.FEATURES.flatMap((f) => f.links ?? []);
  assert.deepEqual(links.filter((l, i) => links.indexOf(l) !== i), [], "duplicate deep-link prefix");
});

test("no unregistered screens: every screen kind main.tsx renders and every settings tab is in the registry", () => {
  const rendered = [...main.matchAll(/view\.kind === "([a-z]+)"/g)].map((m) => m[1]);
  const owned = new Set(nav.FEATURES.flatMap((f) => f.owns));
  for (const k of new Set(rendered)) assert.ok(owned.has(k) || (k === "settings" && nav.SETTINGS_PAGES.length), `screen "${k}" is not registered`);
  const tabs = JSON.parse(read("ui/src/settings.tsx").match(/export const SETTINGS_TABS = (\[[^\]]+\])/)[1]);
  assert.deepEqual(nav.SETTINGS_PAGES.map((p) => p.tab), tabs, "settings pages must match SETTINGS_TABS, in order");
  // Every Route kind in the type is owned by a feature (nothing unreachable by type).
  const kinds = [...read("ui/src/nav/registry.ts").matchAll(/\{ kind: "([a-z]+)"/g)].map((m) => m[1]);
  for (const k of new Set(kinds)) assert.ok(owned.has(k) || k === "settings", `route kind "${k}" has no owner`);
});

test("exactly three primary destinations, in a fixed order, each with a short label", () => {
  assert.ok(nav.PRIMARY.length === 3);
  assert.deepEqual(nav.PRIMARY.map((f) => f.tabLabel), ["Chat", "Tasks", "Yours"]);
  for (const f of nav.PRIMARY) assert.ok(f.tabLabel.length <= 8, `${f.tabLabel} is too long for the bar`);
  assert.match(main, /<PrimaryNav /, "the bottom bar is drawn from the registry");
  assert.doesNotMatch(main, /<nav class="signnav"/, "no hand-made bottom bar");
});

test("no unreachable screens: every listed feature has one home and is within three taps", () => {
  const groups = nav.directory(ctxAll);
  assert.deepEqual(groups.map((g) => [g.name, g.items.map((f) => f.name)]), [
    ["Your day", ["Today", "Morning Brief", "Journeys", "Weather", "Places", "Arrange a time"]],
    ["Money", ["Tracker"]],
    ["Saved and memory", ["Saved", "Memory", "Things to ask", "Things I've learned"]],
    ["Goals and routines", ["Goals", "Automations", "Ongoing jobs", "What I did", "Routines & alerts"]],
  ]);
  // One Settings page: every settings screen in exactly one group, nothing hidden behind "Advanced".
  assert.deepEqual(nav.settingsDirectory(ctxAll).map((g) => [g.name, g.items.map((f) => f.name)]), [
    ["Set up", ["AI", "Apps and skills", "Phone", "My details"]],
    ["Look and voice", ["Voice & assistant", "Appearance"].reverse()],
    ["Your bots", ["AI brain", "Memory settings"]],
    ["DanDroid itself", ["Website & devices", "Usage", "Improvements", "Indexers"]],
  ]);
  const settings = nav.settingsDirectory(ctxAll).flatMap((g) => g.items);
  for (const f of nav.FEATURES.filter((x) => x.parent === "settings-overview")) assert.ok(settings.includes(f), `${f.id} is missing from Settings`);
  for (const f of settings) assert.ok(nav.searchFeatures(f.name, ctxAll).slice(0, 8).includes(f), f.name);
  // Apps, skills and tools share one screen, opened from the top of every tab and by the word people use for them.
  const hub = nav.FEATURES.filter((f) => f.parent === "hub");
  assert.deepEqual(hub.map((f) => f.name), ["Connected apps", "Tools", "Skills"]);
  assert.equal(nav.searchFeatures("plugins", ctxAll)[0].id, "hub");
  const hubScreen = read("ui/src/hub.tsx");
  for (const f of hub) assert.ok(hubScreen.includes(`"${f.tab}"`), `${f.name} isn't opened from Apps and skills`);
  assert.deepEqual(nav.taskItems(ctxAll).map((f) => f.id), ["notifications", "reply-desk", "approvals"]);
  const entries = (ctx) => [...nav.directory(ctx).flatMap((g) => g.items), ...nav.taskItems(ctx), ...nav.offered(ctx).filter((f) => ["home", "hub", "settings-overview"].includes(f.parent))];
  const ids = entries(ctxAll).map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(nav.FEATURES.filter((f) => f.parent === "home").map((f) => f.id), ["talk", "new-bot", "hub", "settings-overview"]);
  for (const f of nav.FEATURES) {
    if (f.primary) continue;
    assert.ok(f.parent && nav.feature(f.parent), `${f.id} has no parent`);
    assert.ok(nav.taps(f) <= 3, `${f.id} takes ${nav.taps(f)} taps`);
    if (f.listed !== false) {
      assert.ok(f.route, `${f.id} is listed but has no route`);
      assert.ok(ids.includes(f.id), `${f.id} has no home`);
    }
  }
  // Hidden behind a switch means hidden, not broken.
  const off = new Set(entries(ctxNone).map((f) => f.id));
  assert.ok(!off.has("approvals") && off.has("reply-desk") && off.has("settings-routines"));
  // The lit tab for every screen is a primary destination.
  for (const f of nav.FEATURES.filter((x) => x.route)) assert.ok(nav.primaryFor(f.route).primary, f.id);
  assert.equal(nav.primaryFor({ kind: "journey", key: "x" }).id, "more");
  assert.equal(nav.primaryFor({ kind: "chat", botId: "b" }).id, "home");
  assert.equal(nav.primaryFor({ kind: "settings", tab: "Phone" }).id, "home");
});

test("no broken deep links: every link the engine and Android app send opens a screen", () => {
  const sent = new Set();
  for (const f of walk("engine/src", ".ts")) for (const m of read(f).matchAll(/link: [`"]([a-z-]+:?)([^`"$]*)/g)) sent.add(m[1] + m[2]);
  for (const f of walk("android/app/src/main/java", ".kt")) for (const m of read(f).matchAll(/putExtra\("link", "([a-z]+:)/g)) sent.add(m[1]);
  assert.ok(sent.has("settings:phone") && sent.has("improve:") && sent.has("call:"), [...sent].join(", "));
  for (const l of sent) assert.ok(nav.parseLink(l), `link "${l}" goes nowhere`);
  assert.deepEqual(nav.parseLink("settings:things-i-ve-learned"), { kind: "settings", tab: "Things I've learned" });
  assert.deepEqual(nav.parseLink("settings:phone"), { kind: "settings", tab: "Phone" });
  assert.deepEqual(nav.parseLink("settings:ai-brain"), { kind: "settings", tab: "AI brain" });
  assert.deepEqual(nav.parseLink("settings:routines-alerts"), { kind: "settings", tab: "Routines & alerts" });
  assert.deepEqual(nav.parseLink("journey:abc"), { kind: "journey", key: "abc" });
  assert.deepEqual(nav.parseLink("feature:tracker"), { kind: "payday" });
  assert.deepEqual(nav.parseLink("feature:for-you"), { kind: "tasks" }, "links saved under its old name still open");
  assert.equal(nav.parseLink("nonsense:1"), null);
  for (const f of nav.FEATURES.filter((x) => x.route)) assert.deepEqual(nav.parseLink(`feature:${f.id}`), f.route);
  assert.match(main, /parseLink\(link\)/, "main.tsx resolves links through the registry");
});

test("universal search finds features by the words people use, deterministically", () => {
  const top = (q) => nav.searchFeatures(q, ctxAll)[0]?.id;
  assert.equal(top("remind"), "settings-routines");
  assert.equal(top("text size"), "settings-appearance");
  assert.equal(top("bills"), "tracker");
  assert.equal(top("traffic"), "journeys");
  assert.equal(top("reply"), "reply-desk");
  assert.equal(top("phone"), "settings-phone");
  assert.deepEqual(nav.searchFeatures("zzqx", ctxAll), []);
  assert.deepEqual(nav.searchFeatures("remind", ctxAll), nav.searchFeatures("remind", ctxAll));
  assert.ok(!nav.searchFeatures("approve", ctxNone).some((f) => f.id === "approvals"), "switched-off features stay out of search");
});

test("clear labels: plain names and descriptions, no developer jargon", () => {
  const jargon = /\b(nebula|flag|api|json|config|mcp|composio|tsnet|llm|token|endpoint|webhook|cron|regex|stage [a-z])\b/i;
  for (const f of nav.FEATURES) {
    assert.doesNotMatch(f.name, jargon, f.id);
    assert.doesNotMatch(f.description, jargon, f.id);
    assert.ok(f.description.length >= 10 && f.description.length <= 90, `${f.id} description length`);
    assert.equal(f.name[0], f.name[0].toUpperCase(), `${f.id} name starts with a capital`);
  }
  const names = nav.FEATURES.filter((f) => f.listed !== false).map((f) => f.name.toLowerCase());
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], "two features with the same name");
});

test("accessibility: every icon-only button has an accessible name", () => {
  const bad = [];
  let checked = 0;
  for (const f of walk("ui/src", ".tsx")) {
    const src = read(f);
    for (const m of src.matchAll(/<button\b/g)) {
      // The opening tag ends at the first ">" outside {…} (attributes can hold arrow functions).
      let i = m.index, depth = 0;
      for (; i < src.length; i++) if (src[i] === "{") depth++; else if (src[i] === "}") depth--; else if (src[i] === ">" && depth === 0) break;
      const tag = src.slice(m.index, i);
      if (/class="icon-btn/.test(tag)) checked++;
      if (/class="icon-btn/.test(tag) && !/aria-label=/.test(tag)) bad.push(`${f}: ${tag.slice(0, 90)}`);
    }
  }
  assert.deepEqual(bad, []);
  assert.ok(checked > 20, `only ${checked} icon buttons found: the check is broken`);
});

test("touch targets: navigation controls are at least 48dp (3rem)", () => {
  const css = read("ui/public/app.css");
  const size = (sel, prop) => {
    const vals = [...css.matchAll(new RegExp(`(^|\\n)${sel.replace(/[.*]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[2].match(new RegExp(`(^|;)\\s*${prop}:\\s*([\\d.]+)rem`))?.[2]).filter(Boolean);
    return vals.length ? Number(vals.at(-1)) : 0;
  };
  assert.ok(size(".set-row", "min-height") >= 3, "settings, app and skill rows");
  assert.ok(size(".send", "height") >= 3, "message box buttons");
  assert.ok(size(".icon-btn", "height") >= 3, "icon buttons");
  assert.ok(size(".signnav button", "min-height") >= 3, "bottom bar");
  assert.ok(size(".sign-sq", "height") >= 3, "destination rows");
});

test("state: Yours keeps its search text and scroll; pins survive missing storage", () => {
  const more = read("ui/src/nav/more.tsx");
  assert.match(more, /const moreState = \{ q: "", scroll: 0 \}/);
  assert.match(more, /useState\(moreState\.q\)/);
  assert.doesNotMatch(more, /localStorage/, "Yours uses the shared readMemory / writeMemory");
  const c = read("ui/src/nav/components.tsx");
  assert.equal((c.match(/localStorage/g) ?? []).length, 2, "storage is read and written in one place each");
  assert.match(c, /try \{\s*const m = JSON\.parse\(localStorage/);
});

test("consistent back: every screen's Back goes to the previous screen, never a hard-coded one", () => {
  const backs = [...main.matchAll(/onBack=\{([^}]*\}?)\}/g)].map((m) => m[1]);
  assert.ok(backs.length >= 20, `found ${backs.length} onBack props`);
  for (const b of backs) assert.match(b, /^(goBack|\(\) => \(goBack\(\), void loadState\(\)\))$/, `onBack={${b}}`);
  assert.match(main, /const goBack = \(\) => \{\s*if \(depth\.current > 0\) history\.back\(\);\s*else setView\(\{ kind: "list" \}\);/);
  // The phone's Back gesture: one screen back, or leave the app from Home.
  assert.match(main, /mausdroidBack = \(\) => \{\s*if \(depth\.current > 0\) \{\s*history\.back\(\);\s*return true;/);
});

test("tabs swap in place and show the bar on Chat, Tasks and Yours", () => {
  assert.deepEqual(nav.PRIMARY.map((f) => f.route.kind), ["list", "tasks", "more"]);
  assert.match(main, /const TAB_HOMES = new Set\(PRIMARY.map/);
  assert.match(main, /depth\.current === 1\) replaceView\(f\.route, true\)/);
  assert.match(main, /TAB_HOMES\.has\(view\.kind\) \? "tab-home"/);
  assert.equal(main.match(/<PrimaryNav /g).length, 1);
  assert.match(read("ui/public/app.css"), /\.layout:not\(\.tab-home\) > \.signnav/);
});

test("state restoration: scroll positions are remembered on leaving and restored on Back and tab switches", () => {
  for (const re of [/const remember = \(\) =>/, /restoreFor\.current = viewKey\(v\);\s*setViewState\(v\)/, /el\.scrollTop = y/]) assert.match(main, re);
  // Every navigation path remembers first.
  for (const fn of ["setView", "replaceView"]) assert.match(main, new RegExp(`const ${fn} = \\(v: View[^)]*\\) => \\{\\s*remember\\(\\);`), fn);
});

test("Home gives the chats the screen: one scrolling column, no extra bar, Main first and other bots folded away", () => {
  assert.doesNotMatch(main, /<TabBar/, "no second bar on Chat");
  assert.match(main, /<div class="home-scroll">\s*<div class="list">/);
  assert.doesNotMatch(main, /<NextBand/);
  assert.doesNotMatch(read("ui/public/app.css"), /nextband/);
  assert.match(main, /document\.querySelector\("\.sidebar \.home-scroll"\)/, "Home's scroll position is the column's");
  assert.match(main, /Earlier chats/, "Main's earlier chats are listed to go back to");
  assert.match(main, /<details class="other-bots"/, "bots other than Main stay folded until opened");
  for (const id of ["approvals", "memory", "usage", "automations"]) assert.ok(nav.feature(id).route, `${id} is reachable from its parent`);
});


test("every tab has the same corners: chats on the left, apps and skills and Settings on the right; Main has no Back", () => {
  const header = read("ui/src/nav/header.tsx"), chat = read("ui/src/chat.tsx");
  assert.match(header, /export function TabHeader[\s\S]*aria-label="Chats and bots"[\s\S]*aria-label="Apps and skills"[\s\S]*aria-label="Settings"/);
  for (const f of ["ui/src/chat.tsx", "ui/src/tasks.tsx", "ui/src/nav/more.tsx"]) assert.match(read(f), /<TabHeader /, f);
  assert.match(chat, /\{tabs \? \([\s\S]*?<TabHeader [\s\S]*?\) : \([\s\S]*?aria-label="Back"/);
  assert.match(header, /onBack && <button/);
  assert.match(main, /v.botId === mainId.current\) v = \{ kind: "list" \}/);
  assert.match(main, /e.botId === visibleChat\(\)/);
  assert.match(main, /hideBotId=\{activeId\}/);
  assert.match(main, /mausdroidBack = [\s\S]*?return true;\s*\}\s*return false;/);
  assert.match(read("ui/public/app.css"), /\.chat-top \{[^}]*flex-wrap: nowrap/);
  assert.notEqual(nav.feature("more").icon, "more");
});

test("the Tasks count is only cards, replies and tasks", () => {
  assert.equal(nav.waitingCount(0, 0, 0), 0);
  assert.equal(nav.waitingCount(2, 3, 5), 10);
  assert.match(main, /tasks: waitingCount\(cards.length, pendingReplies, tasksNeedYou\)/);
});

test("Tasks keeps urgency order, existing actions, live updates and a single approval surface", () => {
  const feed = read("ui/src/tasks.tsx");
  const order = ["Needs your OK", "Important", "Suggested", "Heads-up", "Working on it", "Can wait"].map((t) => [t, feed.search(new RegExp(`title="${t}"|>${t}[ <{]`))]);
  let last = -1;
  for (const [title, at] of order) {
    assert.ok(at > last, `${title} is missing or out of order`);
    last = at;
  }
  for (const part of ["<CardView", "parseLink(", "alerts/read", "/stop", "dandroid-feed", "Discard", "Later"]) assert.ok(feed.includes(part), part);
  assert.match(main, /view.kind !== "tasks" && <ApprovalTray/);
  // The heads-up list leaves approvals out itself (tested in heads-up.test.mjs).
  assert.ok(read("engine/src/heads-up.ts").includes("|| a.cardId ||"));
  assert.doesNotMatch(feed, /setInterval|NextBand/);
});

test("Add to chat only writes the start of a message: nothing runs, sends or installs from it", () => {
  const add = read("ui/src/add-sheet.tsx");
  for (const part of ["Camera", "Photos", "Files", "Apps", "Skills"]) assert.ok(add.includes(`"${part}"`), part);
  assert.deepEqual([...add.matchAll(/api(?:<\w+>)?\(([^)]*)\)/g)].map((m) => m[1]), ['"connected-apps"'], "it only reads your apps");
});
