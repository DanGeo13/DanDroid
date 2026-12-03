import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Where everything lives. TRACKER_HOME overrides it (the tests use this). */
export const ROOT = process.env.TRACKER_HOME || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function paths(root = ROOT) {
  const data = path.join(root, "data");
  return {
    root,
    data,
    db: path.join(data, "tracker.db"),
    session: path.join(data, "session.json"),
    endpoints: path.join(data, "endpoints.json"),
    raw: path.join(data, "receipts-raw"),
    pid: path.join(data, "scheduler.pid"),
    logs: path.join(root, "logs"),
  };
}

/**
 * Request shapes. The Everyday Rewards ones are NOT public and may change: if a run logs
 * "unexpected response", copy the real request body from Chrome DevTools into data/endpoints.json
 * (same keys as below; only the keys you set are replaced). Never put passwords or tokens in that file.
 */
export const DEFAULTS = {
  timezone: "Australia/Sydney",
  receiptList: {
    url: "https://apigee-prod.api-wr.com/wx/v1/bff/graphql",
    // Best guess at the Everyday Rewards activity-feed query. Replace with the body DevTools shows if it fails.
    body: {
      operationName: "RewardsActivityFeed",
      variables: { input: { pageToken: null } },
      query:
        "query RewardsActivityFeed($input: RewardsActivityFeedInput) { rtlRewardsActivityFeed(input: $input) { list { groups { ... on RewardsActivityFeedGroup { id title items { id displayDate description receipt { receiptId } transaction { origin amountAsDollars } } } } nextPageToken } } }",
    },
    /** Where the page token goes in the body, as a dot path. */
    pageTokenPath: "variables.input.pageToken",
    maxPages: 10,
  },
  receiptDetails: {
    url: "https://api.woolworthsrewards.com.au/wx/v1/rewards/member/ereceipts/transactions/details",
    body: { receiptKey: "{{receipt_id}}" },
  },
  prices: {
    homeUrl: "https://www.woolworths.com.au/",
    detailUrl: "https://www.woolworths.com.au/apis/ui/product/detail/{{stockcode}}",
    searchUrl: "https://www.woolworths.com.au/apis/ui/Search/products",
    delayMs: 1500,
    variantsPerProduct: 3,
    /** Stop a run after this many "blocked" answers in a row, so the site isn't hammered. */
    maxBlockedInARow: 3,
  },
  schedule: { receipts: "0 */6 * * *", prices: "0 7 * * 3" },
  dashboard: { host: "127.0.0.1", port: 8377 },
};

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
function merge(base, over) {
  if (!isObj(over)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj(base[k]) && k !== "body" ? merge(base[k], v) : v;
  return out;
}

export function loadConfig(root = ROOT) {
  const p = paths(root).endpoints;
  if (!fs.existsSync(p)) return DEFAULTS;
  const over = JSON.parse(fs.readFileSync(p, "utf8"));
  if (/password|passwd|otp/i.test(JSON.stringify(over))) throw new Error("data/endpoints.json must not contain passwords or codes.");
  return merge(DEFAULTS, over);
}

/** Local calendar parts in the tracker's time zone (falls back to the phone's own clock). */
export function localParts(date, tz = DEFAULTS.timezone) {
  try {
    const f = new Intl.DateTimeFormat("en-AU", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" });
    const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
    const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
    return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), weekday: wd };
  } catch {
    const z = (n) => String(n).padStart(2, "0");
    return { date: `${date.getFullYear()}-${z(date.getMonth() + 1)}-${z(date.getDate())}`, hour: date.getHours(), minute: date.getMinutes(), weekday: date.getDay() };
  }
}

export const localDate = (date, tz) => localParts(date, tz).date;
