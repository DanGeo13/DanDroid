import fs from "node:fs";
import { paths as getPaths } from "./config.js";
import { execFileSync } from "node:child_process";
import { openUrl } from "./notify.js";
import { parseCurl, REWARDS_HOSTS } from "./session.js";
import { runJob } from "./scheduler.js";

/**
 * First-time setup for the Everyday Rewards session. It NEVER asks for, reads or stores a password.
 *   npm run login-once        -> creates an empty data/session.json and opens Everyday Rewards in Chrome
 *   npm run from-clipboard    -> reads a request you copied with "Copy as cURL" and keeps only the 3 values
 *   npm run check-session     -> tries one receipts run and tells you whether the session works
 */
const p = getPaths();
fs.mkdirSync(p.data, { recursive: true });

if (process.argv.includes("--from-clipboard")) {
  let text = "";
  try {
    text = execFileSync("termux-clipboard-get", { encoding: "utf8" });
  } catch {
    text = fs.existsSync(process.argv.at(-1)) ? fs.readFileSync(process.argv.at(-1), "utf8") : "";
  }
  const { url, session, body } = parseCurl(text);
  if (!url || !REWARDS_HOSTS.includes(new URL(url).hostname)) {
    console.log("The clipboard doesn't hold an Everyday Rewards request. In desktop Chrome: DevTools, Network, right-click the graphql request, Copy, Copy as cURL.");
    process.exit(1);
  }
  if (!session.client_id || !session.authorization) {
    console.log("That request has no client_id / authorization header. Pick a request to apigee-prod.api-wr.com (graphql).");
    process.exit(1);
  }
  fs.writeFileSync(p.session, JSON.stringify(session, null, 2) + "\n", { mode: 0o600 });
  fs.chmodSync(p.session, 0o600);
  console.log("Saved client_id, authorization and cookie_header to data/session.json (nothing else was kept).");
  if (body?.query && /graphql/.test(url) && /receipt/i.test(JSON.stringify(body)) && !/password|passwd|otp/i.test(JSON.stringify(body))) {
    const cur = fs.existsSync(p.endpoints) ? JSON.parse(fs.readFileSync(p.endpoints, "utf8")) : {};
    cur.receiptList = { ...(cur.receiptList ?? {}), url, body };
    fs.writeFileSync(p.endpoints, JSON.stringify(cur, null, 2) + "\n");
    console.log("Also saved that request's query to data/endpoints.json (so the receipt list matches the real site).");
  }
  try {
    execFileSync("termux-clipboard-set", [""]);
    console.log("Cleared the clipboard.");
  } catch {
    /* not in Termux */
  }
  console.log("Now run: npm run check-session");
} else if (process.argv.includes("--check")) {
  const s = await runJob("check-session", { root: p.root });
  if (s.status === "SESSION_EXPIRED") console.log("SESSION_EXPIRED: sign in to Everyday Rewards in Chrome, copy fresh values into data/session.json, then run this again.");
  else if (s.status === "failed") console.log(`The session works? Unknown. The run failed: ${s.errors.map((e) => e.error).join("; ")}`);
  else console.log(`Session works. New receipts: ${s.receipts_new}, already saved: ${s.receipts_skipped_as_duplicates}${s.errors.length ? `, problems: ${s.errors.length} (see logs/)` : ""}.`);
} else {
  if (!fs.existsSync(p.session)) {
    fs.writeFileSync(p.session, JSON.stringify({ client_id: "", authorization: "", cookie_header: "" }, null, 2) + "\n", { mode: 0o600 });
    console.log("Created data/session.json (empty, readable only by Termux).");
  }
  await openUrl("https://www.woolworthsrewards.com.au/");
  console.log(`
1. Chrome is opening Everyday Rewards. Sign in there once (Chrome fills in your saved login).
   DanDroid never asks for your password and never signs in by itself.
2. Copy three values from that signed-in session (see README, "Copy the session values"):
   client_id, authorization, cookie_header
3. Put them in data/session.json:   nano data/session.json
4. Check it works:                  npm run check-session
`);
}
