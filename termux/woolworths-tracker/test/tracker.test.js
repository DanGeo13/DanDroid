import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { paths, DEFAULTS } from "../src/config.js";
import { openDb } from "../src/db.js";
import { createRun } from "../src/log.js";
import { splitPackSize, productKey, money, isoDate } from "../src/products.js";
import { readSession, SessionExpired, rewardsHeaders } from "../src/session.js";
import { fetchReceipts, findReceipts, parseReceipt } from "../src/fetch-receipts.js";
import { fetchPrices, findVariants, searchProducts, parseProduct } from "../src/fetch-prices.js";
import { buildView, decideAction, lowCycle } from "../src/build-view.js";
import { runJob, pricesDue } from "../src/scheduler.js";
import { renderPage } from "../src/dashboard.js";
import { tempRoot, fakeFetch, fixture } from "./helpers.js";

const cfg = { ...DEFAULTS, prices: { ...DEFAULTS.prices, delayMs: 0 } };
const rewardsRoutes = (url, init) => {
  if (url === DEFAULTS.receiptList.url) return { body: fixture("receipt-list.json") };
  if (url === DEFAULTS.receiptDetails.url) {
    const id = JSON.parse(init.body).receiptKey;
    return { body: fixture(`receipt-${id}.json`) };
  }
};

test("pack size, keys, money, dates", () => {
  assert.deepEqual(splitPackSize("Woolworths Full Cream Milk 2L"), { name: "Woolworths Full Cream Milk", pack_size: "2L" });
  assert.deepEqual(splitPackSize("Coca-Cola Classic 10x375ml"), { name: "Coca-Cola Classic", pack_size: "10x375ML" });
  assert.equal(splitPackSize("Bananas Cavendish per kg").pack_size, "per kg");
  assert.equal(productKey("9300633603409", "x"), "bc:9300633603409");
  assert.equal(productKey("12345", "x"), "sc:12345");
  assert.equal(productKey(null, "Bananas Cavendish per kg"), "name:bananas cavendish");
  assert.equal(money("$4.50"), 4.5);
  assert.equal(money("-1.00"), -1);
  assert.equal(isoDate("18/11/2026"), "2026-11-18");
});

test("session.json: only the three values; a password is refused; never sent to other hosts", () => {
  const root = tempRoot();
  const p = paths(root);
  assert.equal(readSession(p.session).client_id, "test-client");
  fs.writeFileSync(p.session, JSON.stringify({ client_id: "a", authorization: "b", password: "x" }));
  assert.throws(() => readSession(p.session), /Never store a password/);
  fs.writeFileSync(p.session, JSON.stringify({ client_id: "", authorization: "" }));
  assert.throws(() => readSession(p.session), SessionExpired);
  assert.throws(() => rewardsHeaders({ client_id: "a", authorization: "b" }, "https://evil.example.com/"), /Refusing/);
});

test("receipts: raw JSON saved unchanged, purchases parsed, duplicates skipped on the next run", async () => {
  const root = tempRoot();
  const p = paths(root);
  const db = openDb(p.db);
  const f = fakeFetch(rewardsRoutes);
  const run = createRun("receipts", p.logs);
  await fetchReceipts({ db, paths: p, cfg, run, fetchImpl: f });
  assert.equal(run.stats.receipts_new, 2);
  assert.equal(fs.readFileSync(path.join(p.raw, "R-1001.json"), "utf8"), fixture("receipt-R-1001.json"));
  const rows = db.prepare("SELECT * FROM purchases WHERE receipt_id = 'R-1001' ORDER BY id").all();
  assert.equal(rows.length, 3, "subtotal line is not a product");
  assert.equal(rows[0].product_key, "bc:9300633603409");
  assert.equal(rows[0].product_name, "Woolworths Full Cream Milk");
  assert.equal(rows[0].pack_size, "2L");
  assert.equal(rows[0].quantity, 2);
  assert.equal(rows[0].unit_price, 3.1);
  assert.equal(rows[1].sold_by_weight, 1);
  assert.equal(rows[2].promotion_text, "Was $40.00");
  assert.equal(rows[0].shop_date, "2026-11-04");
  assert.equal(db.prepare("SELECT count(*) n FROM tracking").get().n, 3);

  const run2 = createRun("receipts", p.logs);
  await fetchReceipts({ db, paths: p, cfg, run: run2, fetchImpl: f });
  assert.equal(run2.stats.receipts_new, 0);
  assert.equal(run2.stats.receipts_skipped_as_duplicates, 2);
  assert.equal(db.prepare("SELECT count(*) n FROM purchases").get().n, 5);
  // Every request carried the session headers, and only to Everyday Rewards hosts.
  assert.ok(f.calls.every((c) => c.init.headers.client_id === "test-client" && /api-wr\.com|woolworthsrewards\.com\.au/.test(c.url)));
});

test("receipts: signed out -> SESSION_EXPIRED, stops, logs it, and doesn't call again until session.json changes", async () => {
  const root = tempRoot();
  const f = fakeFetch(() => ({ status: 401, body: '{"message":"Unauthorized"}' }));
  const s = await runJob("receipts", { root, fetchImpl: f });
  assert.equal(s.status, "SESSION_EXPIRED");
  assert.equal(f.calls.length, 1);
  const s2 = await runJob("receipts", { root, fetchImpl: f });
  assert.equal(s2.status, "SESSION_EXPIRED");
  assert.equal(f.calls.length, 1, "no new call while waiting for a fresh sign-in");
  const log = fs.readdirSync(path.join(root, "logs")).map((n) => fs.readFileSync(path.join(root, "logs", n), "utf8")).join("");
  assert.match(log, /SESSION_EXPIRED/);
  assert.doesNotMatch(log, /test-token/, "the token is never logged");
});

test("receipts: a failed receipt is logged, kept for retry, and only that one is fetched next time", async () => {
  const root = tempRoot();
  const p = paths(root);
  const db = openDb(p.db);
  let fail = true;
  const f = fakeFetch((url, init) => (url === DEFAULTS.receiptDetails.url && JSON.parse(init.body).receiptKey === "R-1002" && fail ? { status: 500, body: "oops" } : rewardsRoutes(url, init)));
  const run = createRun("receipts", p.logs);
  await fetchReceipts({ db, paths: p, cfg, run, fetchImpl: f });
  assert.equal(run.stats.receipts_new, 1);
  assert.equal(run.stats.errors[0].id, "R-1002");
  fail = false;
  f.calls.length = 0;
  const run2 = createRun("receipts", p.logs);
  await fetchReceipts({ db, paths: p, cfg, run: run2, fetchImpl: f });
  assert.equal(run2.stats.receipts_new, 1);
  assert.equal(f.calls.filter((c) => c.url === DEFAULTS.receiptDetails.url).length, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM failures").get().n, 0);
});

test("parsers tolerate other shapes", () => {
  assert.deepEqual(findReceipts({ a: [{ date: "2026-10-01", x: { receiptKey: "K1" } }, { receiptKey: "K2" }] }).map((r) => r.receipt_id), ["K1", "K2"]);
  assert.equal(parseReceipt({ weird: true }).lines.length, 0);
});

test("prices: one row per product per date, append-only, other brands on special found", async () => {
  const root = tempRoot();
  const p = paths(root);
  const db = openDb(p.db);
  await fetchReceipts({ db, paths: p, cfg, run: createRun("r", p.logs), fetchImpl: fakeFetch(rewardsRoutes) });
  db.exec("UPDATE tracking SET active = 0 WHERE product_key != 'sc:12345'");
  const f = fakeFetch((url) => {
    if (url === DEFAULTS.prices.homeUrl) return { body: "<html>", headers: { "set-cookie": "ak=1; Path=/" } };
    if (url.endsWith("/product/detail/12345")) return { body: fixture("product-12345.json") };
    if (url === DEFAULTS.prices.searchUrl) return { body: fixture("search-coffee.json") };
  });
  const run = createRun("prices", p.logs);
  await fetchPrices({ db, cfg, run, fetchImpl: f, now: new Date("2026-12-02T20:00:00Z") });
  assert.equal(run.stats.prices_checked, 1);
  const ph = db.prepare("SELECT * FROM price_history").all();
  assert.equal(ph.length, 1);
  assert.deepEqual([ph[0].date, ph[0].shelf_price, ph[0].promo_price, ph[0].was_price_if_shown, ph[0].unit_price, ph[0].unit_measure], ["2026-12-03", 40, 28, 40, 2.8, "100G"]);
  assert.match(ph[0].promotion_text, /Save \$12\.00/);
  assert.equal(f.calls.find((c) => c.url.includes("detail")).init.headers.cookie, "ak=1", "site cookie is reused");
  const v = db.prepare("SELECT * FROM variant_offers").all();
  assert.deepEqual(v.map((x) => x.stockcode), ["22222"], "only the cheaper on-special similar item");
  assert.equal(db.prepare("SELECT shelf_stable FROM tracking WHERE product_key = 'sc:12345'").get().shelf_stable, 1);

  await fetchPrices({ db, cfg, run: createRun("prices", p.logs), fetchImpl: f, now: new Date("2026-12-03T01:00:00Z") });
  assert.equal(db.prepare("SELECT count(*) n FROM price_history").get().n, 1, "same date isn't fetched or overwritten");
  assert.throws(() => db.exec("UPDATE price_history SET shelf_price = 1"), /append-only/);
  assert.throws(() => db.exec("DELETE FROM price_history"), /append-only/);
});

test("prices: blocked site -> failure kept, last good price untouched, stops after 3 in a row", async () => {
  const root = tempRoot();
  const p = paths(root);
  const db = openDb(p.db);
  for (const c of ["1", "2", "3", "4"]) db.prepare("INSERT INTO tracking (product_key, product_name, stockcode, added_at) VALUES (?, ?, ?, 'x')").run(`sc:${c}`, `P${c}`, c);
  const f = fakeFetch((url) => (url.includes("detail") ? { status: 403, body: "<html>Access denied</html>" } : { body: "" }));
  const run = createRun("prices", p.logs);
  await fetchPrices({ db, cfg, run, fetchImpl: f });
  assert.equal(run.stats.prices_failed, 3);
  assert.equal(f.calls.filter((c) => c.url.includes("detail")).length, 3);
  assert.equal(db.prepare("SELECT count(*) n FROM failures WHERE kind = 'price'").get().n, 4);
  assert.equal(db.prepare("SELECT count(*) n FROM price_history").get().n, 0, "nothing invented");
});

test("variants need the same unit and enough word overlap", () => {
  const own = parseProduct(JSON.parse(fixture("product-12345.json")));
  const v = findVariants(own, searchProducts(JSON.parse(fixture("search-coffee.json"))));
  assert.deepEqual(v.map((x) => x.name), ["Lavazza Crema E Gusto Coffee Espresso Beans 1kg"]);
});

test("rules: buy_now / wait / buy_only_if_needed and the low-price window", () => {
  assert.equal(decideAction({ current: 10.4, lowest: 10, median: 12 }), "buy_now");
  const today = "2026-12-03";
  assert.equal(decideAction({ current: 14, lowest: 10, median: 12, stockDays: 20, windowFrom: "2026-12-10", windowTo: "2026-12-24", today }), "wait");
  assert.equal(decideAction({ current: 14, lowest: 10, median: 12, stockDays: 5, windowFrom: "2026-12-10", windowTo: "2026-12-24", today }), "buy_only_if_needed");
  assert.equal(decideAction({ current: 14, lowest: 10, median: 12, stockDays: 20, windowFrom: "2027-01-10", windowTo: "2027-01-24", today }), "buy_only_if_needed");
  assert.equal(decideAction({ current: null, lowest: null }), "buy_only_if_needed");
  const series = [
    { date: "2026-09-02", price: 10 },
    { date: "2026-09-09", price: 10 },
    { date: "2026-09-16", price: 14 },
    { date: "2026-09-30", price: 10 },
    { date: "2026-10-07", price: 14 },
    { date: "2026-10-28", price: 10 },
  ];
  const c = lowCycle(series, 10);
  assert.equal(c.typical_gap_days, 28);
  assert.equal(c.last_low_date, "2026-10-28");
  assert.deepEqual([c.from, c.to], ["2026-11-18", "2026-12-02"]);
});

test("view + dashboard: stats from real rows only, stock up, other brand shown", async () => {
  const root = tempRoot();
  const p = paths(root);
  const db = openDb(p.db);
  await fetchReceipts({ db, paths: p, cfg, run: createRun("r", p.logs), fetchImpl: fakeFetch(rewardsRoutes) });
  const add = db.prepare("INSERT INTO price_history (product_key, date, shelf_price, promo_price, unit_price, unit_measure, fetched_at) VALUES (?, ?, ?, ?, ?, ?, 'x')");
  add.run("sc:12345", "2026-11-19", 40, null, 4.0, "100G");
  add.run("sc:12345", "2026-11-26", 40, null, 4.0, "100G");
  add.run("sc:12345", "2026-12-03", 40, 28, 2.8, "100G");
  db.prepare("UPDATE tracking SET shelf_stable = 1 WHERE product_key = 'sc:12345'").run();
  db.prepare("INSERT INTO variant_offers (date, product_key, stockcode, name, brand, price, was_price, unit_price, unit_measure, promotion_text) VALUES ('2026-12-03', 'sc:12345', '22222', 'Lavazza Beans 1kg', 'Lavazza', 22, 36, 2.2, '100G', 'Save $14')").run();
  buildView({ db, cfg, now: new Date("2026-12-03T02:00:00Z") });

  const st = db.prepare("SELECT * FROM product_stats WHERE product_key = 'sc:12345'").get();
  assert.equal(st.times_bought, 2);
  assert.equal(st.total_spent, 70);
  assert.equal(st.lowest_paid_unit_price, 30);
  assert.equal(st.lowest_observed_price, 28);
  assert.equal(st.median_price, 40);
  assert.equal(st.discount_vs_median, 30);
  const row = db.prepare("SELECT * FROM buy_now_or_wait WHERE product_key = 'sc:12345'").get();
  assert.equal(row.action, "buy_now");
  assert.equal(row.stock_up, 1);
  assert.equal(JSON.parse(row.alternative).saving_pct, 21.43);
  const milk = db.prepare("SELECT * FROM buy_now_or_wait WHERE product_key = 'bc:9300633603409'").get();
  assert.equal(milk.action, "buy_only_if_needed");
  assert.equal(milk.current_price, null, "no price is invented");
  assert.equal(milk.usual_weekly_need, 1, "2 bought, lasted 14 days");
  assert.match(milk.note, /no price recorded yet/);

  const html = renderPage(db.prepare("SELECT * FROM buy_now_or_wait").all());
  assert.match(html, /STOCK UP/);
  assert.match(html, /Lavazza Beans 1kg/);
  assert.match(html, /Only if you need it \(2\)/);
  assert.doesNotMatch(renderPage([{ product: "<script>", action: "buy_now", updated_at: "x" }]), /<script>/);
});

test("Wednesday 07:00 catch-up", () => {
  const tz = "Australia/Sydney";
  // Wed 2 Dec 2026 08:00 Sydney = 1 Dec 21:00 UTC
  assert.equal(pricesDue(null, new Date("2026-12-01T21:00:00Z"), tz), true);
  assert.equal(pricesDue("2026-12-01T20:05:00Z", new Date("2026-12-01T21:00:00Z"), tz), false, "ran at 07:05 Wed");
  assert.equal(pricesDue("2026-11-24T20:05:00Z", new Date("2026-12-01T21:00:00Z"), tz), true, "last week's run");
  assert.equal(pricesDue("2026-11-24T20:05:00Z", new Date("2026-12-01T19:00:00Z"), tz), false, "Wed 06:00: not yet");
  assert.equal(pricesDue("2026-12-01T20:05:00Z", new Date("2026-12-03T02:00:00Z"), tz), false, "Thursday after Wednesday's run");
});

test("Copy as cURL: keeps only the three session values and the query", async () => {
  const { parseCurl } = await import("../src/session.js");
  const curl = `curl 'https://apigee-prod.api-wr.com/wx/v1/bff/graphql' \\
  -H 'accept: application/json' \\
  -H 'authorization: Bearer abc.def' \\
  -H 'client_id: cid123' \\
  -b 'wr_session=xyz; other=1' \\
  -H 'user-agent: Mozilla' \\
  --data-raw '{"operationName":"Feed","variables":{},"query":"query Feed { receipts { receiptId } }"}'`;
  const r = parseCurl(curl);
  assert.equal(r.url, "https://apigee-prod.api-wr.com/wx/v1/bff/graphql");
  assert.deepEqual(r.session, { client_id: "cid123", authorization: "Bearer abc.def", cookie_header: "wr_session=xyz; other=1" });
  assert.equal(r.body.operationName, "Feed");
});
