import type { Values } from "./types.ts";

/** A mistake the person can fix: shown as it is. */
export class JobInputError extends Error {}
const bad = (m: string): never => { throw new JobInputError(m); };

/** A number from what was typed: "$1,250.50" and "12%" are fine. */
export function num(v: Values, id: string, label: string, min = 0, max = 1e9): number {
  const raw = (v[id] ?? "").replace(/[$,%\s]/g, "");
  const n = /^-?\d*\.?\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return bad(`Enter a number for "${label}".`);
  if (n < min || n > max) return bad(`"${label}" must be between ${min} and ${max}.`);
  return n;
}
/** Money typed in dollars, as whole cents. */
export const cents = (v: Values, id: string, label: string) => Math.round(num(v, id, label) * 100);
export function dollars(c: number): string {
  const n = Math.round(Math.abs(c));
  const s = String(Math.floor(n / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${c < 0 && n ? "-" : ""}$${s}.${String(n % 100).padStart(2, "0")}`;
}
/** Up to `d` decimals, without trailing zeros. */
export const tidy = (n: number, d = 2) => String(Number(n.toFixed(d)));

/** YYYY-MM-DD as a UTC day number, so daylight saving never moves a count. */
export function dayNumber(v: Values, id: string, label: string): number {
  const m = (v[id] ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const t = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
  if (!m || !Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== v[id]) return bad(`Choose a date for "${label}".`);
  return t / 86_400_000;
}
export const lines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
export function need(v: Values, id: string, label: string): string {
  const s = (v[id] ?? "").trim();
  return s || bad(`Fill in "${label}".`);
}

/** One CSV or tab-separated row (quotes allowed). */
function cells(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c;
    } else if (c === '"' && !cur.trim()) { quoted = true; cur = ""; }
    else if (c === sep) { out.push(cur.trim()); cur = ""; }
    else cur += c;
  }
  if (quoted) bad("A quotation mark in the table is never closed.");
  out.push(cur.trim());
  return out;
}
/** A pasted table: the first row is the headings. */
export function table(text: string): { head: string[]; rows: string[][] } {
  const all = lines(text);
  if (all.length < 2) bad("Paste a table with headings on the first line and at least one row under them.");
  const sep = all[0].includes("\t") ? "\t" : ",";
  const [head, ...rows] = all.map((l) => cells(l, sep));
  return { head, rows };
}
/** The numbers in one named column, and how many rows had none. */
export function column(text: string, name: string) {
  const t = table(text);
  const at = t.head.findIndex((h) => h.toLowerCase() === name.trim().toLowerCase());
  if (at < 0) return bad(`There's no column called "${name.trim()}". Columns: ${t.head.join(", ")}.`);
  const found: { n: number; row: string[] }[] = [];
  for (const row of t.rows) {
    let raw = (row[at] ?? "").replace(/[$,\s]/g, "");
    // Accountants' style: (12.50) is minus 12.50.
    if (/^\(.*\)$/.test(raw)) raw = `-${raw.slice(1, -1)}`;
    if (/^-?\d*\.?\d+$/.test(raw)) found.push({ n: Number(raw), row });
  }
  if (!found.length) bad(`The column "${t.head[at]}" has no numbers in it.`);
  return { head: t.head, at, found, skipped: t.rows.length - found.length };
}
