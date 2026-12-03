import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * data/tracker.db (SQLite, built into Node 22.13+; nothing to compile in Termux).
 * Migrations run in order and are recorded in PRAGMA user_version.
 */
const MIGRATIONS = [
  `
  CREATE TABLE receipts (
    receipt_id TEXT PRIMARY KEY,
    shop_date TEXT,
    store TEXT,
    raw_path TEXT NOT NULL,
    line_count INTEGER NOT NULL DEFAULT 0,
    fetched_at TEXT NOT NULL
  );

  CREATE TABLE purchases (
    id INTEGER PRIMARY KEY,
    receipt_id TEXT NOT NULL,
    shop_date TEXT,
    store TEXT,
    product_key TEXT NOT NULL,
    product_name TEXT NOT NULL,
    barcode_or_stockcode TEXT,
    pack_size TEXT,
    quantity REAL,
    unit_price REAL,
    line_total REAL,
    promotion_text TEXT,
    sold_by_weight INTEGER NOT NULL DEFAULT 0
  );
  -- Dedupe on receipt_id + barcode_or_stockcode + line_total (the name stands in when a line has no code).
  CREATE UNIQUE INDEX purchases_dedupe ON purchases (receipt_id, ifnull(barcode_or_stockcode, product_name), line_total);
  CREATE INDEX purchases_key ON purchases (product_key, shop_date);

  -- The same product under different receipt names.
  CREATE TABLE aliases (
    alias_name TEXT PRIMARY KEY,
    product_key TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  -- What to price-check. Filled from purchases automatically; set active = 0 to stop tracking one.
  CREATE TABLE tracking (
    product_key TEXT PRIMARY KEY,
    product_name TEXT NOT NULL,
    pack_size TEXT,
    stockcode TEXT,
    matched_by TEXT,
    department TEXT,
    shelf_stable INTEGER,
    freezable INTEGER,
    sold_by_weight INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    added_at TEXT NOT NULL
  );

  -- One row per product per date. Append-only (the triggers below refuse changes).
  CREATE TABLE price_history (
    product_key TEXT NOT NULL,
    date TEXT NOT NULL,
    shelf_price REAL,
    promo_price REAL,
    unit_price REAL,
    unit_measure TEXT,
    was_price_if_shown REAL,
    promotion_text TEXT,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (product_key, date)
  );
  CREATE TRIGGER price_history_no_update BEFORE UPDATE ON price_history BEGIN SELECT RAISE(ABORT, 'price_history is append-only'); END;
  CREATE TRIGGER price_history_no_delete BEFORE DELETE ON price_history BEGIN SELECT RAISE(ABORT, 'price_history is append-only'); END;

  -- Other brands of a similar item that were on special, with a lower unit price, on that date.
  CREATE TABLE variant_offers (
    date TEXT NOT NULL,
    product_key TEXT NOT NULL,
    stockcode TEXT NOT NULL,
    name TEXT NOT NULL,
    brand TEXT,
    price REAL,
    was_price REAL,
    unit_price REAL,
    unit_measure TEXT,
    promotion_text TEXT,
    PRIMARY KEY (date, product_key, stockcode)
  );

  -- Items that failed; only these are retried on the next run.
  CREATE TABLE failures (
    kind TEXT NOT NULL,
    item_id TEXT NOT NULL,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 1,
    first_failed TEXT NOT NULL,
    last_failed TEXT NOT NULL,
    PRIMARY KEY (kind, item_id)
  );

  CREATE TABLE product_stats (
    product_key TEXT PRIMARY KEY,
    product TEXT,
    times_bought INTEGER,
    total_spent REAL,
    average_paid_unit_price REAL,
    lowest_paid_unit_price REAL,
    highest_paid_unit_price REAL,
    last_paid_unit_price REAL,
    days_since_last_purchase INTEGER,
    lowest_observed_price REAL,
    lowest_observed_date TEXT,
    median_price REAL,
    highest_observed_price REAL,
    current_price REAL,
    current_price_date TEXT,
    price_measure TEXT,
    discount_vs_median REAL,
    discount_vs_highest REAL,
    typical_gap_days REAL,
    last_low_date TEXT,
    next_low_from TEXT,
    next_low_to TEXT,
    updated_at TEXT
  );

  -- What the dashboard reads (rebuilt after every fetch).
  CREATE TABLE buy_now_or_wait (
    product_key TEXT PRIMARY KEY,
    product TEXT NOT NULL,
    usual_weekly_need REAL,
    stock_on_hand_estimate REAL,
    current_price REAL,
    lowest_price REAL,
    saving_if_waiting REAL,
    next_expected_low_window TEXT,
    action TEXT NOT NULL CHECK (action IN ('buy_now', 'wait', 'buy_only_if_needed')),
    stock_up INTEGER NOT NULL DEFAULT 0,
    price_measure TEXT,
    current_price_date TEXT,
    alternative TEXT,
    note TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
  `,
];

export function openDb(file, { readOnly = false } = {}) {
  if (!readOnly) fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file, readOnly ? { readOnly: true } : {});
  db.exec("PRAGMA busy_timeout = 5000");
  if (readOnly) return db;
  db.exec("PRAGMA journal_mode = WAL");
  const have = db.prepare("PRAGMA user_version").get().user_version;
  for (let v = have; v < MIGRATIONS.length; v++) {
    tx(db, () => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return db;
}

/** Run fn inside one transaction. */
export function tx(db, fn) {
  db.exec("BEGIN");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export const getMeta = (db, key) => db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null;
export const setMeta = (db, key, value) => db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value == null ? null : String(value));

export function recordFailure(db, kind, itemId, error, now = new Date().toISOString()) {
  db.prepare(
    `INSERT INTO failures (kind, item_id, error, attempts, first_failed, last_failed) VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT(kind, item_id) DO UPDATE SET error = excluded.error, attempts = attempts + 1, last_failed = excluded.last_failed`,
  ).run(kind, String(itemId), String(error).slice(0, 300), now, now);
}
export const clearFailure = (db, kind, itemId) => db.prepare("DELETE FROM failures WHERE kind = ? AND item_id = ?").run(kind, String(itemId));
export const failedItems = (db, kind, maxAttempts = 1e9) => db.prepare("SELECT item_id FROM failures WHERE kind = ? AND attempts < ? ORDER BY last_failed").all(kind, maxAttempts).map((r) => r.item_id);
