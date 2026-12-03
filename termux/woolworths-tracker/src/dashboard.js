import http from "node:http";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { openDb } from "./db.js";
import { paths, loadConfig } from "./config.js";

/**
 * The local dashboard: http://127.0.0.1:8377 in Chrome on the phone.
 * Reads ONLY the buy_now_or_wait table, fresh on every page load, so there's nothing to re-run.
 * Listens on 127.0.0.1 only: nothing else on the network can see it.
 */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const $ = (n) => (n == null ? "–" : `$${Number(n).toFixed(2)}`);
const per = (m) => (!m || m === "each" ? "" : ` / ${String(m).toLowerCase()}`);
const shortDate = (iso) => {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-AU", { day: "numeric", month: "short" });
};
const windowText = (w) => {
  const m = String(w ?? "").match(/^(\S+) to (\S+)/);
  return m ? `about ${shortDate(m[1])} – ${shortDate(m[2])} (estimate)` : "";
};

function card(r) {
  const alt = r.alternative ? JSON.parse(r.alternative) : null;
  const bits = [
    `Now <b>${$(r.current_price)}${per(r.price_measure)}</b> · lowest seen ${$(r.lowest_price)}`,
    r.action === "wait" && r.saving_if_waiting ? `Save about ${$(r.saving_if_waiting)} by waiting` : "",
    r.action === "wait" ? `Next low ${windowText(r.next_expected_low_window)}` : "",
    r.stock_on_hand_estimate != null ? `At home (estimate): ${r.stock_on_hand_estimate}${r.usual_weekly_need ? ` · you use about ${r.usual_weekly_need}/week` : ""}` : "",
  ].filter(Boolean);
  const altLine = alt
    ? `<div class="alt">On special instead: <b>${esc(alt.name)}</b> ${$(alt.price)} (${$(alt.unit_price)}${per(alt.unit_measure)}${alt.saving_pct ? `, ${Math.round(alt.saving_pct)}% cheaper per ${esc(String(alt.unit_measure ?? "unit").toLowerCase())}` : ""})${alt.promotion_text ? ` · ${esc(alt.promotion_text)}` : ""}</div>`
    : "";
  return `<li><div class="name">${esc(r.product)}${r.stock_up ? ' <span class="tag">STOCK UP</span>' : ""}</div>${bits.map((b) => `<div>${b}</div>`).join("")}${altLine}${r.note ? `<div class="note">${esc(r.note)}</div>` : ""}</li>`;
}

export function renderPage(rows) {
  const group = (f) => rows.filter(f);
  const sections = [
    ["Buy now", "Within 5% of the lowest price seen", group((r) => r.action === "buy_now" && !r.stock_up)],
    ["Stock up", "At the lowest price seen, and it keeps", group((r) => r.stock_up)],
    ["Wait", "Dearer than usual, you have enough, and a low is due soon", group((r) => r.action === "wait")],
  ];
  const others = group((r) => r.action === "buy_only_if_needed" && !r.stock_up);
  const updated = rows.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), "");
  const body = sections
    .map(([t, sub, list]) => `<section><h2>${t} <span class="n">${list.length}</span></h2><p class="sub">${sub}</p>${list.length ? `<ul>${list.map(card).join("")}</ul>` : '<p class="empty">Nothing right now.</p>'}</section>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Buy now or wait</title>
<style>
:root{--bg:#0f1115;--fg:#f4f1e8;--mut:#a3a69f;--card:#1a1d23;--acc:#ffc23d;--ok:#5fd18b}
@media (prefers-color-scheme: light){:root{--bg:#f6f4ee;--fg:#16181c;--mut:#5d6067;--card:#fff;--acc:#a86b00;--ok:#1d7d45}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.45 system-ui,sans-serif}
main{max-width:640px;margin:0 auto;padding:16px}
h1{font-size:1.4rem;letter-spacing:.06em;text-transform:uppercase;margin:.2em 0}
h2{font-size:1.05rem;letter-spacing:.08em;text-transform:uppercase;color:var(--acc);margin:1.4em 0 .1em}
.n{color:var(--mut);font-weight:400}.sub,.meta,.empty,.note{color:var(--mut);font-size:.9rem;margin:.2em 0}
ul{list-style:none;padding:0;margin:.5em 0}li{background:var(--card);border-radius:10px;padding:12px 14px;margin:0 0 10px}
.name{font-weight:600;margin-bottom:2px}.tag{background:var(--ok);color:#000;border-radius:4px;font-size:.72rem;padding:1px 6px;letter-spacing:.06em}
.alt{margin-top:6px;padding-top:6px;border-top:1px solid #8883;font-size:.92rem}
details{margin-top:1.4em}summary{color:var(--mut)}
</style></head><body><main>
<h1>Woolworths: buy now or wait</h1>
<p class="meta">${updated ? `Updated ${esc(new Date(updated).toLocaleString("en-AU"))}` : "No data yet. The first receipts run fills this in."} · Low-price windows are estimates from past prices.</p>
${body}
<details><summary>Only if you need it (${others.length})</summary><ul>${others.map(card).join("")}</ul></details>
</main></body></html>`;
}

export function readRows(dbFile) {
  if (!fs.existsSync(dbFile)) return [];
  const db = openDb(dbFile, { readOnly: true });
  try {
    return db.prepare("SELECT * FROM buy_now_or_wait ORDER BY product").all();
  } finally {
    db.close();
  }
}

export function startDashboard({ dbFile = paths().db, host, port } = {}) {
  const cfg = loadConfig();
  const server = http.createServer((req, res) => {
    try {
      const page = renderPage(readRows(dbFile));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(page);
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(`Couldn't read the list: ${e.message}`);
    }
  });
  server.listen(port ?? cfg.dashboard.port, host ?? cfg.dashboard.host);
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const s = startDashboard();
  s.on("listening", () => console.log(`Dashboard: http://127.0.0.1:${s.address().port}/`));
}
