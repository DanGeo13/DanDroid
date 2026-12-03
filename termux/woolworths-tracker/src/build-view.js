import { tx, setMeta } from "./db.js";
import { localDate } from "./config.js";

/**
 * Analysis per product (product_stats) and the buy_now_or_wait list the dashboard reads.
 * Uses only recorded purchases and recorded prices: if there isn't enough data, the field is empty.
 *
 * Rules:
 *   buy_now            current price within 5% of the lowest observed price
 *   wait               above the median AND stock covers > 14 days AND the next low window starts within 14 days
 *   buy_only_if_needed everything else
 *   stock_up flag      shelf-stable or freezable, and the current price equals the lowest observed
 */

const DAY = 86_400_000;
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const addDays = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const r2 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);

export function median(xs) {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The price compared over time: unit price (per kg / 100g / L) for variable-weight items, else the price paid at the shelf. */
export function comparable(row, soldByWeight) {
  if (soldByWeight && row.unit_price != null) return { price: row.unit_price, measure: row.unit_measure ?? "unit" };
  return { price: row.promo_price ?? row.shelf_price, measure: "each" };
}

/**
 * Low-price dates = observations within 5% of the lowest. Observations less than 8 days apart are the same "low".
 * typical_gap_days = median gap between the starts of those lows (needs 2 or more lows).
 */
export function lowCycle(series, lowest) {
  const lows = series.filter((s) => s.price <= lowest * 1.05).map((s) => s.date).sort();
  const starts = [];
  for (const d of lows) if (!starts.length || days(lows[lows.indexOf(d) - 1] ?? starts.at(-1), d) >= 8) starts.push(d);
  const gaps = starts.slice(1).map((d, i) => days(starts[i], d));
  const typical = median(gaps);
  const last = lows.at(-1) ?? null;
  if (!typical || !last) return { typical_gap_days: typical, last_low_date: last, from: null, to: null };
  const centre = addDays(starts.at(-1), typical);
  return { typical_gap_days: typical, last_low_date: last, from: addDays(centre, -7), to: addDays(centre, 7) };
}

export function decideAction({ current, lowest, median: med, stockDays, windowFrom, windowTo, today }) {
  if (current == null || lowest == null) return "buy_only_if_needed";
  if (current <= lowest * 1.05) return "buy_now";
  const windowSoon = windowFrom && windowTo && days(today, windowFrom) <= 14 && days(today, windowTo) >= 0;
  if (med != null && current > med && stockDays != null && stockDays > 14 && windowSoon) return "wait";
  return "buy_only_if_needed";
}

export function buildView({ db, cfg, now = new Date() }) {
  const today = localDate(now, cfg.timezone);
  const stamp = now.toISOString();
  const tracked = db.prepare("SELECT * FROM tracking").all();
  const purchasesOf = db.prepare("SELECT shop_date, receipt_id, quantity, unit_price, line_total, product_name FROM purchases WHERE product_key = ? AND shop_date IS NOT NULL ORDER BY shop_date");
  const pricesOf = db.prepare("SELECT * FROM price_history WHERE product_key = ? ORDER BY date");
  const variantOf = db.prepare("SELECT * FROM variant_offers WHERE product_key = ? AND date = ? ORDER BY unit_price LIMIT 1");
  const stats = [];
  const view = [];

  for (const t of tracked) {
    const buys = purchasesOf.all(t.product_key);
    const paid = buys.map((b) => b.unit_price ?? (b.line_total != null && b.quantity ? b.line_total / b.quantity : null)).filter((x) => x != null);
    const lastBuy = buys.at(-1);
    const series = pricesOf.all(t.product_key).map((r) => ({ date: r.date, ...comparable(r, t.sold_by_weight) })).filter((s) => s.price != null);
    const prices = series.map((s) => s.price);
    const lowest = prices.length ? Math.min(...prices) : null;
    const highest = prices.length ? Math.max(...prices) : null;
    const med = median(prices);
    const cur = series.at(-1) ?? null;
    const cycle = lowest != null ? lowCycle(series, lowest) : { typical_gap_days: null, last_low_date: null, from: null, to: null };

    // Usual need: quantity bought before the last shop, spread over the time it lasted.
    const dates = [...new Set(buys.map((b) => b.shop_date))];
    let weekly = null;
    let stock = null;
    if (dates.length >= 2) {
      const before = buys.filter((b) => b.shop_date !== lastBuy.shop_date).reduce((s, b) => s + (b.quantity ?? 1), 0);
      const span = days(dates[0], lastBuy.shop_date);
      if (span > 0) weekly = (before / span) * 7;
    }
    const sinceLast = lastBuy ? days(lastBuy.shop_date, today) : null;
    if (weekly && lastBuy) {
      const lastQty = buys.filter((b) => b.shop_date === lastBuy.shop_date).reduce((s, b) => s + (b.quantity ?? 1), 0);
      stock = Math.max(0, lastQty - (weekly / 7) * sinceLast);
    }
    const stockDays = weekly && stock != null ? stock / (weekly / 7) : null;

    const name = lastBuy?.product_name ?? t.product_name;
    const label = t.pack_size && t.pack_size !== "per kg" ? `${name} ${t.pack_size}` : name;
    stats.push({
      product_key: t.product_key,
      product: label,
      times_bought: new Set(buys.map((b) => b.receipt_id)).size,
      total_spent: r2(buys.reduce((s, b) => s + (b.line_total ?? 0), 0)),
      average_paid_unit_price: r2(paid.length ? paid.reduce((a, b) => a + b, 0) / paid.length : null),
      lowest_paid_unit_price: r2(paid.length ? Math.min(...paid) : null),
      highest_paid_unit_price: r2(paid.length ? Math.max(...paid) : null),
      last_paid_unit_price: r2(paid.at(-1) ?? null),
      days_since_last_purchase: sinceLast,
      lowest_observed_price: r2(lowest),
      lowest_observed_date: lowest != null ? series.find((s) => s.price === lowest).date : null,
      median_price: r2(med),
      highest_observed_price: r2(highest),
      current_price: r2(cur?.price ?? null),
      current_price_date: cur?.date ?? null,
      price_measure: cur?.measure ?? null,
      discount_vs_median: cur && med ? r2(((med - cur.price) / med) * 100) : null,
      discount_vs_highest: cur && highest ? r2(((highest - cur.price) / highest) * 100) : null,
      typical_gap_days: cycle.typical_gap_days,
      last_low_date: cycle.last_low_date,
      next_low_from: cycle.from,
      next_low_to: cycle.to,
      updated_at: stamp,
    });

    if (!t.active) continue;
    const action = decideAction({ current: cur?.price, lowest, median: med, stockDays, windowFrom: cycle.from, windowTo: cycle.to, today });
    const atLowest = cur && lowest != null && Math.abs(cur.price - lowest) < 0.005;
    const v = cur ? variantOf.get(t.product_key, cur.date) : null;
    const notes = [];
    if (!cur) notes.push("no price recorded yet");
    else if (days(cur.date, today) > 8) notes.push(`price last checked ${cur.date}`);
    if (t.matched_by === "name-search") notes.push("matched to the Woolworths product by name: check it's the right one");
    view.push({
      product_key: t.product_key,
      product: label,
      usual_weekly_need: r2(weekly),
      stock_on_hand_estimate: stock == null ? null : Math.round(stock * 10) / 10,
      current_price: r2(cur?.price ?? null),
      lowest_price: r2(lowest),
      saving_if_waiting: cur && lowest != null ? r2(Math.max(0, cur.price - lowest)) : null,
      next_expected_low_window: cycle.from ? `${cycle.from} to ${cycle.to} (estimate)` : null,
      action,
      stock_up: atLowest && (t.shelf_stable || t.freezable) ? 1 : 0,
      price_measure: cur?.measure ?? null,
      current_price_date: cur?.date ?? null,
      alternative: v ? JSON.stringify({ name: v.name, brand: v.brand, price: v.price, unit_price: v.unit_price, unit_measure: v.unit_measure, promotion_text: v.promotion_text }) : null,
      note: notes.join("; ") || null,
      updated_at: stamp,
    });
  }

  // Fix the alternative's saving against our own unit price.
  const unitNow = db.prepare("SELECT unit_price FROM price_history WHERE product_key = ? ORDER BY date DESC LIMIT 1");
  for (const row of view) {
    if (!row.alternative) continue;
    const a = JSON.parse(row.alternative);
    const own = unitNow.get(row.product_key)?.unit_price;
    a.saving_pct = own ? r2(((own - a.unit_price) / own) * 100) : null;
    row.alternative = JSON.stringify(a);
  }

  tx(db, () => {
    db.exec("DELETE FROM product_stats; DELETE FROM buy_now_or_wait;");
    const ins = (table, rows) => {
      if (!rows.length) return;
      const cols = Object.keys(rows[0]);
      const st = db.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
      for (const r of rows) st.run(...cols.map((c) => r[c]));
    };
    ins("product_stats", stats);
    ins("buy_now_or_wait", view);
    setMeta(db, "last_view_build", stamp);
  });
  return { products: stats.length, listed: view.length };
}
