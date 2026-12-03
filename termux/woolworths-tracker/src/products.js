/** Product names, pack sizes, keys and money parsing. Pure functions (no I/O). */

const PACK =
  /\s*(?:\b(\d+\s*x\s*\d+(?:\.\d+)?\s*(?:kg|g|ml|l|lt|litre|litres)\b)|\b(\d+(?:\.\d+)?\s*(?:kg|g|gm|ml|l|lt|litre|litres|pk|pack|ea|each|sheets?|rolls?|tabs?|capsules?)\b)|\b(per\s*kg|kg\s*price|\/\s*kg)\b)/i;

/** "Woolworths Full Cream Milk 2L" -> { name: "Woolworths Full Cream Milk", pack_size: "2L" } */
export function splitPackSize(raw) {
  const name = String(raw ?? "").replace(/\s+/g, " ").trim();
  const m = name.match(PACK);
  if (!m) return { name, pack_size: null };
  const pack = (m[1] || m[2] || m[3]).replace(/\s+/g, "").replace(/^\/kg$/i, "perkg");
  const rest = (name.slice(0, m.index) + " " + name.slice(m.index + m[0].length)).replace(/\s+/g, " ").replace(/[\s,-]+$/, "").trim();
  return { name: rest || name, pack_size: /^perkg$|^kgprice$/i.test(pack) ? "per kg" : pack.toUpperCase().replace(/X/g, "x") };
}

/** Lower-case, no punctuation, single spaces: used to match the same product under different receipt names. */
export const normName = (s) => String(s ?? "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/** Barcodes are 8, 12, 13 or 14 digits; Woolworths stockcodes are shorter numbers. */
export function codeKind(code) {
  const c = String(code ?? "").trim();
  if (!/^\d{3,14}$/.test(c)) return null;
  return [8, 12, 13, 14].includes(c.length) ? "bc" : "sc";
}

/** Product key: barcode/stockcode first, else the cleaned name. */
export function productKey(code, name) {
  const kind = codeKind(code);
  if (kind) return `${kind}:${String(code).trim()}`;
  return `name:${normName(splitPackSize(name).name)}`;
}

export const stockcodeOf = (key) => (String(key).startsWith("sc:") ? String(key).slice(3) : null);

/** "$4.50", "4.5", "-1.00", 450 (cents is never assumed) -> 4.5; anything else -> null. */
export function money(v) {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  if (typeof v !== "string") return null;
  const m = v.replace(/,/g, "").match(/-?\$?\s*-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(/[$\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** Share of the words in `a` that also appear in `b` (0..1). */
export function wordOverlap(a, b) {
  const stop = new Set(["the", "and", "of", "with", "in", "a", "woolworths", "ww", "essentials", "macro", "select"]);
  const wa = normName(a).split(" ").filter((w) => w.length > 1 && !stop.has(w) && !/^\d/.test(w));
  const wb = new Set(normName(b).split(" "));
  if (!wa.length) return 0;
  return wa.filter((w) => wb.has(w)).length / wa.length;
}

/** Calendar date YYYY-MM-DD from ISO strings, dd/mm/yyyy or "Wed 12 Nov 2026"; null if unknown. */
export function isoDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Departments that keep without a fridge, or freeze well. Used for the stock_up flag. */
const SHELF_STABLE = /pantry|drinks|cleaning|household|health|beauty|baby|pet|snacks|confectionery|liquor|freezer/i;
const FREEZABLE = /freezer|frozen|meat|seafood|poultry|bakery|bread/i;
export function keepFlags(department) {
  const d = String(department ?? "");
  if (!d) return { shelf_stable: null, freezable: null };
  return { shelf_stable: SHELF_STABLE.test(d) ? 1 : 0, freezable: FREEZABLE.test(d) ? 1 : 0 };
}
