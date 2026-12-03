import fs from "node:fs";
import path from "node:path";
import { tx, recordFailure, clearFailure, failedItems } from "./db.js";
import { readSession, rewardsHeaders, looksExpired, SessionExpired, redact } from "./session.js";
import { splitPackSize, productKey, normName, codeKind, money, isoDate } from "./products.js";

/**
 * Receipts: list (Everyday Rewards GraphQL) -> details for each new receipt -> raw JSON saved unchanged
 * to data/receipts-raw/<receipt_id>.json -> purchases rows. Already-saved receipts are skipped.
 * Signed out -> SessionExpired is thrown and the run stops (no retry, no automatic sign-in).
 */

const fill = (v, vars) =>
  typeof v === "string" ? v.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "") : Array.isArray(v) ? v.map((x) => fill(x, vars)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, vars)])) : v;

function setPath(obj, dotted, value) {
  const keys = dotted.split(".");
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] && typeof o[k] === "object" ? o[k] : (o[k] = {});
  o[keys.at(-1)] = value;
}

export const safeId = (id) => String(id).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);

async function postJson(fetchImpl, url, session, body) {
  const res = await fetchImpl(url, { method: "POST", headers: rewardsHeaders(session, url), body: JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (looksExpired(res.status, json)) throw new SessionExpired(`Everyday Rewards answered ${res.status}: signed out.`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${redact(text.slice(0, 120))}`);
  if (json == null) throw new Error("unexpected response (not JSON)");
  return { text, json };
}

const RECEIPT_ID_KEYS = /^(receiptKey|receiptId|eReceiptKey|ereceiptKey|eReceiptId)$/;
const DATE_KEYS = ["transactionDate", "purchaseDate", "shopDate", "displayDate", "date", "dateTime", "transactionDateTime"];

/** Find every receipt id in a list response, whatever its exact shape, with the nearest date. */
export function findReceipts(json) {
  const out = new Map();
  const walk = (node, date) => {
    if (Array.isArray(node)) return node.forEach((n) => walk(n, date));
    if (!node || typeof node !== "object") return;
    const here = DATE_KEYS.map((k) => node[k]).find((v) => typeof v === "string" && isoDate(v)) ?? date;
    for (const [k, v] of Object.entries(node)) {
      if (RECEIPT_ID_KEYS.test(k) && (typeof v === "string" || typeof v === "number") && String(v).trim()) {
        if (!out.has(String(v))) out.set(String(v), { receipt_id: String(v), date: isoDate(here) });
      } else walk(v, here);
    }
  };
  walk(json, null);
  return [...out.values()];
}

const findKey = (node, key) => {
  if (!node || typeof node !== "object") return undefined;
  if (!Array.isArray(node) && key in node && node[key]) return node[key];
  for (const v of Object.values(node)) {
    const r = findKey(v, key);
    if (r !== undefined) return r;
  }
  return undefined;
};

const pick = (o, keys) => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k];
  return undefined;
};
const NAME = ["description", "itemDescription", "productName", "name", "title", "displayName"];
const CODE = ["barcode", "gtin", "ean", "articleNumber", "stockcode", "stockCode", "articleId", "productCode", "sku"];
const TOTAL = ["lineTotal", "totalPrice", "amount", "total", "value", "price"];
const UNIT = ["unitPrice", "pricePerUnit", "itemPrice", "unitAmount"];
const QTY = ["quantity", "qty", "units", "count"];
const WEIGHT = ["weight", "weightKg", "netWeight"];
const PROMO = ["promotionText", "promotion", "promotionDescription", "promoDescription", "discountDescription", "offerDescription", "savingsDescription"];
const NOT_A_PRODUCT = /^(sub ?total|total|gst|eftpos|visa|mastercard|amex|cash|change|rounding|balance|points|everyday rewards|savings|you saved|card|tax invoice|abn)\b/i;

const asText = (v) => (typeof v === "string" ? v : Array.isArray(v) ? v.map(asText).filter(Boolean).join("; ") : v && typeof v === "object" ? asText(pick(v, ["description", "text", "name", "title"])) : "");

/** Turn one receipt-details response into purchase lines. Unknown shapes give zero lines (raw JSON is kept). */
export function parseReceipt(json, fallbackDate = null) {
  const shop_date = isoDate(findKey(json, "transactionDate") ?? findKey(json, "purchaseDate") ?? findKey(json, "date") ?? findKey(json, "displayDate")) ?? fallbackDate;
  const storeVal = findKey(json, "storeName") ?? findKey(json, "store") ?? findKey(json, "storeNo");
  const store = typeof storeVal === "string" || typeof storeVal === "number" ? String(storeVal) : asText(storeVal) || null;
  const lines = [];
  const seen = new Set();
  const walk = (node) => {
    if (Array.isArray(node)) {
      const rows = node.filter((x) => x && typeof x === "object" && !Array.isArray(x) && typeof pick(x, NAME) === "string" && money(pick(x, TOTAL)) !== null);
      if (rows.length && rows.length >= node.length / 2) {
        for (const r of rows) {
          const raw = String(pick(r, NAME)).trim();
          if (!raw || NOT_A_PRODUCT.test(raw) || seen.has(r)) continue;
          seen.add(r);
          const code = pick(r, CODE);
          const weight = Number(pick(r, WEIGHT));
          const qtyRaw = Number(pick(r, QTY));
          const sold_by_weight = Number.isFinite(weight) && weight > 0 ? 1 : Number.isFinite(qtyRaw) && qtyRaw % 1 !== 0 ? 1 : /per\s*kg|\/\s*kg|nett?\s*kg/i.test(raw) ? 1 : 0;
          const quantity = sold_by_weight && Number.isFinite(weight) && weight > 0 ? weight : Number.isFinite(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1;
          const line_total = money(pick(r, TOTAL));
          const unit = money(pick(r, UNIT));
          const { name, pack_size } = splitPackSize(raw);
          lines.push({
            product_name: name,
            raw_name: raw,
            barcode_or_stockcode: codeKind(code) ? String(code).trim() : null,
            pack_size: sold_by_weight && !pack_size ? "per kg" : pack_size,
            quantity,
            unit_price: unit ?? (line_total !== null && quantity ? Math.round((line_total / quantity) * 100) / 100 : null),
            line_total,
            promotion_text: asText(pick(r, PROMO)) || asText(r.discounts) || null,
            sold_by_weight,
          });
        }
        return;
      }
    }
    if (node && typeof node === "object") for (const v of Object.values(node)) walk(v);
  };
  walk(json);
  return { shop_date, store, lines };
}

/** Save one parsed receipt (receipt row + purchases) in a single transaction. */
export function ingestReceipt(db, receipt_id, parsed, rawPath) {
  const alias = db.prepare("SELECT product_key FROM aliases WHERE alias_name = ?");
  const ins = db.prepare(
    `INSERT OR IGNORE INTO purchases (receipt_id, shop_date, store, product_key, product_name, barcode_or_stockcode, pack_size, quantity, unit_price, line_total, promotion_text, sold_by_weight)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const addAlias = db.prepare("INSERT OR IGNORE INTO aliases (alias_name, product_key, source, created_at) VALUES (?, ?, 'receipt', ?)");
  return tx(db, () => {
    let added = 0;
    const now = new Date().toISOString();
    for (const l of parsed.lines) {
      const nm = normName(l.product_name);
      const key = l.barcode_or_stockcode ? productKey(l.barcode_or_stockcode, l.product_name) : alias.get(nm)?.product_key ?? productKey(null, l.product_name);
      // Remember this receipt name for this product, so the same name without a code maps to it later.
      if (nm) addAlias.run(nm, key, now);
      added += Number(ins.run(receipt_id, parsed.shop_date, parsed.store, key, l.product_name, l.barcode_or_stockcode, l.pack_size, l.quantity, l.unit_price, l.line_total, l.promotion_text, l.sold_by_weight).changes);
    }
    db.prepare("INSERT OR IGNORE INTO receipts (receipt_id, shop_date, store, raw_path, line_count, fetched_at) VALUES (?, ?, ?, ?, ?, ?)").run(receipt_id, parsed.shop_date, parsed.store, rawPath, parsed.lines.length, now);
    return added;
  });
}

/** Add every purchased product to the tracking list (new ones only). */
export function fillTracking(db) {
  db.exec(`
    INSERT OR IGNORE INTO tracking (product_key, product_name, pack_size, stockcode, sold_by_weight, added_at)
    SELECT p.product_key, p.product_name, p.pack_size,
           CASE WHEN p.product_key LIKE 'sc:%' THEN substr(p.product_key, 4) END,
           max(p.sold_by_weight), datetime('now')
    FROM purchases p GROUP BY p.product_key`);
}

export async function fetchReceipts({ db, paths, cfg, run, fetchImpl = fetch }) {
  const session = readSession(paths.session);
  fs.mkdirSync(paths.raw, { recursive: true });
  const known = db.prepare("SELECT 1 FROM receipts WHERE receipt_id = ?");

  // 1. List receipts, page by page, until a page has nothing new.
  const found = new Map();
  let token = null;
  for (let page = 0; page < cfg.receiptList.maxPages; page++) {
    const body = structuredClone(cfg.receiptList.body);
    if (token && cfg.receiptList.pageTokenPath) setPath(body, cfg.receiptList.pageTokenPath, token);
    const { json } = await postJson(fetchImpl, cfg.receiptList.url, session, body);
    if (Array.isArray(json.errors) && json.errors.length && !findReceipts(json).length) throw new Error(`receipt list: ${redact(json.errors[0]?.message ?? "GraphQL error")} (check data/endpoints.json)`);
    const items = findReceipts(json);
    let fresh = 0;
    for (const it of items) {
      if (!found.has(it.receipt_id)) found.set(it.receipt_id, it);
      if (!known.get(it.receipt_id)) fresh++;
    }
    token = findKey(json, "nextPageToken");
    if (!fresh || !token) break;
  }
  // Items that failed last time are retried too.
  for (const id of failedItems(db, "receipt")) if (!found.has(id)) found.set(id, { receipt_id: id, date: null });

  // 2. Details for each new receipt.
  for (const { receipt_id, date } of found.values()) {
    if (known.get(receipt_id)) {
      run.stats.receipts_skipped_as_duplicates++;
      clearFailure(db, "receipt", receipt_id);
      continue;
    }
    const rawPath = path.join(paths.raw, `${safeId(receipt_id)}.json`);
    try {
      let text;
      if (fs.existsSync(rawPath)) text = fs.readFileSync(rawPath, "utf8"); // saved before a crash; don't fetch again
      else {
        ({ text } = await postJson(fetchImpl, cfg.receiptDetails.url, session, fill(cfg.receiptDetails.body, { receipt_id })));
        fs.writeFileSync(rawPath, text); // exactly as received
      }
      const parsed = parseReceipt(JSON.parse(text), date);
      ingestReceipt(db, receipt_id, parsed, path.relative(paths.root, rawPath));
      if (!parsed.lines.length) run.error(receipt_id, "saved, but no item lines recognised (raw JSON kept; run npm run reparse after a parser fix)");
      run.stats.receipts_new++;
      clearFailure(db, "receipt", receipt_id);
    } catch (e) {
      if (e instanceof SessionExpired) throw e;
      recordFailure(db, "receipt", receipt_id, e.message);
      run.error(receipt_id, e.message);
    }
  }
  fillTracking(db);
  return run.stats;
}

/** Rebuild purchases from the saved raw files (after a parser change). Never fetches anything. */
export function reparseAll({ db, paths }) {
  let lines = 0;
  for (const r of db.prepare("SELECT receipt_id, shop_date, raw_path FROM receipts").all()) {
    const file = path.join(paths.root, r.raw_path);
    if (!fs.existsSync(file)) continue;
    const parsed = parseReceipt(JSON.parse(fs.readFileSync(file, "utf8")), r.shop_date);
    lines += ingestReceipt(db, r.receipt_id, parsed, r.raw_path);
    db.prepare("UPDATE receipts SET line_count = ? WHERE receipt_id = ?").run(parsed.lines.length, r.receipt_id);
  }
  fillTracking(db);
  return lines;
}
