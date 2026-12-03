import { recordFailure, clearFailure, failedItems, tx } from "./db.js";
import { localDate } from "./config.js";
import { splitPackSize, normName, money, wordOverlap, keepFlags, stockcodeOf } from "./products.js";
import { redact } from "./session.js";

/**
 * Prices: for each tracked product, read woolworths.com.au's public product data (no sign-in needed)
 * and append ONE row per product per date to price_history. Also looks for other brands of a similar
 * item that are on special with a lower unit price (variant_offers).
 * A failed product keeps its last good price and is retried on the next run. Nothing is ever guessed.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stripHtml = (s) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

export class Blocked extends Error {}

/** A small client with its own cookie jar (the site sets cookies on the first visit). */
export function wwClient(fetchImpl, cfg) {
  const jar = new Map();
  let warmed = false;
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const keep = (res) => {
    const list = typeof res.headers?.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const c of list) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  };
  const headers = (json) => ({
    accept: json ? "application/json, text/plain, */*" : "text/html",
    "accept-language": "en-AU,en;q=0.9",
    "user-agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
    ...(jar.size ? { cookie: cookie() } : {}),
  });
  async function call(url, init = {}) {
    if (!warmed) {
      warmed = true;
      try {
        keep(await fetchImpl(cfg.prices.homeUrl, { headers: headers(false) }));
      } catch {
        /* the product call will say what's wrong */
      }
    }
    const res = await fetchImpl(url, { ...init, headers: { ...headers(true), ...(init.body ? { "content-type": "application/json" } : {}) } });
    keep(res);
    const text = await res.text();
    if (res.status === 403 || res.status === 429) throw new Blocked(`blocked by the Woolworths website (HTTP ${res.status})`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Blocked("the Woolworths website sent a page instead of data (likely bot protection)");
    }
  }
  return {
    detail: (stockcode) => call(cfg.prices.detailUrl.replace("{{stockcode}}", encodeURIComponent(stockcode))),
    search: (term) =>
      call(cfg.prices.searchUrl, {
        method: "POST",
        body: JSON.stringify({ SearchTerm: term, PageSize: 24, PageNumber: 1, SortType: "TraderRelevance", Location: `/shop/search/products?searchTerm=${encodeURIComponent(term)}`, Filters: [] }),
      }),
  };
}

/** Woolworths product data -> one price_history row. Returns null when the site shows no price. */
export function parseProduct(json) {
  const p = json?.Product ?? json;
  if (!p || typeof p !== "object") return null;
  const price = money(p.Price ?? p.InstorePrice);
  if (price === null) return null;
  const was = money(p.WasPrice ?? p.InstoreWasPrice);
  const special = Boolean(p.IsOnSpecial ?? p.InstoreIsOnSpecial) || (was !== null && was > price);
  const promo = [p.IsHalfPrice ? "Half price" : "", stripHtml(p.CentreTag?.TagContent), stripHtml(p.HeaderTag?.Content), stripHtml(p.PromotionDescription), p.MultiBuyPrice ? `Multi-buy ${p.MultiBuyPrice}` : ""].filter(Boolean);
  let department = null;
  const a = json?.AdditionalAttributes ?? p.AdditionalAttributes ?? {};
  try {
    department = [].concat(JSON.parse(a.piesdepartmentnamesjson ?? "[]")).join(", ") || a.sapdepartmentname || null;
  } catch {
    department = a.sapdepartmentname || null;
  }
  return {
    stockcode: p.Stockcode != null ? String(p.Stockcode) : null,
    name: String(p.DisplayName ?? p.Name ?? ""),
    brand: p.Brand ?? null,
    shelf_price: special && was !== null && was > price ? was : price,
    promo_price: special ? price : null,
    unit_price: money(p.CupPrice ?? p.InstoreCupPrice),
    unit_measure: p.CupMeasure ?? p.InstoreCupMeasure ?? null,
    was_price_if_shown: was !== null && was > price ? was : null,
    promotion_text: [...new Set(promo)].join("; ") || null,
    sold_by_weight: p.IsSoldByWeight === true || /^kg$/i.test(String(p.Unit ?? "")) ? 1 : 0,
    package_size: p.PackageSize ?? null,
    department,
    available: p.IsAvailable !== false,
  };
}

/** Search answers come as { Products: [ { Products: [ ... ] } ] }. */
export const searchProducts = (json) => (json?.Products ?? []).flatMap((g) => (Array.isArray(g?.Products) ? g.Products : [g])).filter((x) => x && typeof x === "object" && x.Stockcode != null);

const sameMeasure = (a, b) => String(a ?? "").replace(/\s/g, "").toUpperCase() === String(b ?? "").replace(/\s/g, "").toUpperCase();

/** Other brands of a similar item, on special now, with a lower unit price than ours. Best first. */
export function findVariants(own, results, limit = 3) {
  const term = generic(own);
  if (!own.unit_price || !own.unit_measure) return [];
  const ownNow = own.unit_price;
  return results
    .map(parseProduct)
    .filter((v) => v && v.stockcode !== own.stockcode && v.available && v.promo_price !== null && v.unit_price !== null && sameMeasure(v.unit_measure, own.unit_measure) && v.unit_price < ownNow && wordOverlap(term, v.name) >= 0.5)
    .sort((a, b) => a.unit_price - b.unit_price)
    .slice(0, limit);
}

/** "Woolworths Full Cream Milk 2L" with brand "Woolworths" -> "full cream milk" (what to search other brands for). */
export function generic(p) {
  let n = splitPackSize(p.name).name;
  if (p.brand) n = n.replace(new RegExp(`^${String(p.brand).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`, "i"), "");
  return normName(n);
}

/** Name-only products (no code on the receipt): find the matching Woolworths product by search. */
async function resolveByName(client, db, item) {
  const results = searchProducts(await client.search(item.product_name)).map(parseProduct).filter(Boolean);
  const best = results.find((r) => wordOverlap(item.product_name, r.name) >= 0.75 && wordOverlap(r.name.replace(new RegExp(`^${r.brand ?? ""}`, "i"), ""), item.product_name) >= 0.5 && (!item.pack_size || !r.package_size || normName(r.package_size).replace(/\s/g, "") === normName(item.pack_size).replace(/\s/g, "")));
  if (!best?.stockcode) return null;
  const newKey = `sc:${best.stockcode}`;
  tx(db, () => {
    const now = new Date().toISOString();
    db.prepare("INSERT OR REPLACE INTO aliases (alias_name, product_key, source, created_at) VALUES (?, ?, 'name-search', ?)").run(normName(item.product_name), newKey, now);
    db.prepare("UPDATE aliases SET product_key = ? WHERE product_key = ?").run(newKey, item.product_key);
    db.prepare("UPDATE OR IGNORE purchases SET product_key = ? WHERE product_key = ?").run(newKey, item.product_key);
    const exists = db.prepare("SELECT 1 FROM tracking WHERE product_key = ?").get(newKey);
    if (exists) db.prepare("DELETE FROM tracking WHERE product_key = ?").run(item.product_key);
    else db.prepare("UPDATE tracking SET product_key = ?, stockcode = ?, matched_by = 'name-search' WHERE product_key = ?").run(newKey, best.stockcode, item.product_key);
  });
  return { ...item, product_key: newKey, stockcode: best.stockcode, matched_by: "name-search" };
}

export async function fetchPrices({ db, cfg, run, fetchImpl = fetch, onlyFailed = false, maxAttempts = 1e9, now = new Date() }) {
  const today = localDate(now, cfg.timezone);
  const client = wwClient(fetchImpl, cfg);
  const failed = new Set(failedItems(db, "price", maxAttempts));
  let items = db.prepare("SELECT * FROM tracking WHERE active = 1 ORDER BY product_name").all();
  if (onlyFailed) items = items.filter((i) => failed.has(i.product_key));
  const haveToday = db.prepare("SELECT 1 FROM price_history WHERE product_key = ? AND date = ?");
  const addPrice = db.prepare(
    `INSERT OR IGNORE INTO price_history (product_key, date, shelf_price, promo_price, unit_price, unit_measure, was_price_if_shown, promotion_text, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const addVariant = db.prepare(
    `INSERT OR IGNORE INTO variant_offers (date, product_key, stockcode, name, brand, price, was_price, unit_price, unit_measure, promotion_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let blockedInARow = 0;

  for (let item of items) {
    if (haveToday.get(item.product_key, today)) continue; // one row per product per date
    try {
      if (!item.stockcode) item = (await resolveByName(client, db, item)) ?? item;
      const code = item.stockcode ?? stockcodeOf(item.product_key);
      if (!code) throw new Error("no Woolworths stockcode for this receipt name yet");
      const row = parseProduct(await client.detail(code));
      if (!row) throw new Error("no price shown on the Woolworths site");
      if (!row.available) throw new Error("not available right now (no price recorded)");
      addPrice.run(item.product_key, today, row.shelf_price, row.promo_price, row.unit_price, row.unit_measure, row.was_price_if_shown, row.promotion_text, new Date().toISOString());
      const flags = keepFlags(row.department);
      db.prepare(
        `UPDATE tracking SET department = coalesce(department, ?), shelf_stable = coalesce(shelf_stable, ?), freezable = coalesce(freezable, ?), sold_by_weight = max(sold_by_weight, ?) WHERE product_key = ?`,
      ).run(row.department, flags.shelf_stable, flags.freezable, row.sold_by_weight, item.product_key);
      run.stats.prices_checked++;
      clearFailure(db, "price", item.product_key);
      blockedInARow = 0;

      // Other brands on special (a failure here never affects the price row above).
      try {
        await sleep(cfg.prices.delayMs);
        const term = generic(row);
        if (term) for (const v of findVariants(row, searchProducts(await client.search(term)), cfg.prices.variantsPerProduct)) {
          run.stats.variants_found += Number(addVariant.run(today, item.product_key, v.stockcode, v.name, v.brand, v.promo_price, v.was_price_if_shown, v.unit_price, v.unit_measure, v.promotion_text).changes);
        }
      } catch (e) {
        run.error(`${item.product_key} (brands)`, e.message);
      }
    } catch (e) {
      run.stats.prices_failed++;
      recordFailure(db, "price", item.product_key, e.message);
      run.error(item.product_key, redact(e.message));
      if (e instanceof Blocked && ++blockedInARow >= cfg.prices.maxBlockedInARow) {
        run.error("prices", `stopped early: the Woolworths website is blocking requests. The rest are retried next run.`);
        for (const rest of items.slice(items.indexOf(item) + 1)) if (!haveToday.get(rest.product_key, today)) recordFailure(db, "price", rest.product_key, "not tried: website was blocking");
        break;
      }
    }
    await sleep(cfg.prices.delayMs);
  }
  return run.stats;
}
