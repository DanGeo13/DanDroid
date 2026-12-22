import { isWriteAction } from "./write-actions.ts";
import { bridge, bridgeAvailable } from "./bridge.ts";
import { logAction } from "./process-log.ts";

const money = "DanDroid never moves money, trades or buys anything, even with your OK.";
const meta = "DanDroid never uses your Meta accounts, even with your OK.";
const unknownPage = "DanDroid couldn't check the page, so it stopped before acting.";
const restricted = new Set(`STRIPE PAYPAL VENMO CASHAPP SQUARE BRAINTREE ADYEN RAZORPAY PAYONEER WISE TRANSFERWISE REVOLUT PLAID
  BANK BANKING MONZO CHASE NAB ANZ WESTPAC COMMBANK FROLLO GOCARDLESS AIRWALLEX ALPACA ROBINHOOD INTERACTIVEBROKERS GOOGLEPAY APPLEPAY IBKR SCHWAB
  ETRADE WEBULL FIDELITY ZERODHA KITE BROKER COINBASE BINANCE KRAKEN GEMINI BYBIT OKX CRYPTO CRYPTOCOM KUCOIN BITFINEX
  METAMASK SOLANA ETHEREUM BLOCKCHAIN BITSTAMP UPSTOX PAYTM PAYSTACK DWOLLA BREX MERCURY TRUELAYER TINK PAYMENTS PAYMENT BROKERAGE TRADING212 TRADIER OANDA FOREX BINANCEUS BITGET MOLLIE PADDLE LEMONSQUEEZY AFTERPAY KLARNA`.split(/\s+/));
const sharedNames = new Set("GEMINI MERCURY KITE TINK SQUARE WISE CHASE PADDLE MOLLIE".split(" "));
const metaKit = /^(FACEBOOK|FB|META|MESSENGER|WHATSAPP|INSTAGRAM|THREADS|MARKETPLACE)(ADS|BUSINESS|MESSENGER)?$/;
const metaHost = /(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com|whatsapp\.(com|net)|wa\.me|instagram\.com|threads\.(net|com))\.?$/i;
const codeTool = /(?:^|_)(workbench|bash|shell|python|code|script|javascript|terminal|command|powershell|exec|executecommand)(?:_|$)/i;

function slugReason(slug: string) {
  // Keep a multi-word toolkit together so GET and LIST are still the action.
  const normalized = slug.toUpperCase().replace(/^(INTERACTIVE_BROKERS|CASH_APP|GOOGLE_PAY|APPLE_PAY|FACEBOOK_ADS|WHATSAPP_BUSINESS|FACEBOOK_MESSENGER)_/,
    kit => kit.slice(0, -1).replaceAll("_", "") + "_");
  const [kit, ...words] = normalized.trim().split(/[^A-Z0-9]+/);
  const action = words.join(" ");
  if (!action || /^(LIST|GET|READ|FETCH|SEARCH|FIND|RETRIEVE|VIEW|CHECK|DESCRIBE|LOOKUP|QUERY|SHOW|PREVIEW|ESTIMATE|DOWNLOAD|EXPORT|COUNT|VALIDATE|CALCULATE)\b/.test(action)) return;
  if (metaKit.test(kit)) return meta;
  if (/^CREATE (?:AN? )?(?:INVOICE DRAFT|DRAFT INVOICE)$/.test(action)) return;
  if (/^CREATE (?:AN? )?INVOICE$/.test(action)) return;
  if (restricted.has(kit) && (!sharedNames.has(kit) ||
      /\b(ORDERS?|FUNDS?|DEPOSITS?|WITHDRAWALS?|PAYMENTS?|MONEY|BALANCE|PAYOUTS?|TRADES?|TRANSACTIONS?|POSITIONS?|QUOTES?|CURRENCY)\b/.test(action))) return money;
  if (/\b(REQUEST RIDE|ORDER TICKETS?|TOP UP|TOPUP|DONATE|PLACE BID|RENEW SUBSCRIPTION|UPGRADE PLAN)\b/.test(action)) return money;
  if (/\bBOOK\b/.test(action) && /\b(PAID|PAYMENTS?|FARE|CREDIT|CARD|PREPAID)\b/.test(action)) return money;
  if (/^SUBSCRIBE\b/.test(action) && /\b(NEWSLETTER|CALENDAR|CHANNEL|LIST|WEBHOOK|FEED)\b/.test(action)) return;
  if (/\b(PAY|PAYOUTS?|REFUNDS?|PURCHASE|CHECKOUT|BUY|SELL|TRADE|CHARGE|SUBSCRIBE|PLACE (?:A |AN )?ORDER|SUBMIT ORDER|SEND MONEY|REQUEST MONEY|MOVE FUNDS|WITHDRAW|WITHDRAWAL|REMIT|WIRE MONEY|SEND FUNDS|REQUEST FUNDS|CREATE ORDER|COMPLETE ORDER|CONFIRM ORDER|EXECUTE ORDER)\b/.test(action)) return money;
  if (/\b(PAYMENTS?|SUBSCRIPTIONS?)\b/.test(action) && /\b(SEND|REQUEST|CREATE|PROCESS|MAKE|EXECUTE|CAPTURE|CONFIRM|INITIATE|SUBMIT|COMPLETE)\b/.test(action)) return money;
  if (/\bTRANSFER\b/.test(action) && !/\b(FILES?|FOLDER|OWNERSHIP|CALL|DOMAIN|DOCUMENT|DRIVE|DATA|PROJECT|REPOSITORY)\b/.test(action)) return money;
}

// Best effort only. Arbitrary code can construct names and URLs at runtime.
function codeReason(code: string, sandbox = false) {
  for (const match of code.matchAll(/\b[a-z0-9]+(?:_[a-z0-9]+)+\b/gi)) {
    const token = match[0];
    const kit = token.split("_")[0].toUpperCase();
    const known = restricted.has(kit) || metaKit.test(kit) || /^(INTERACTIVE_BROKERS|CASH_APP|GOOGLE_PAY|APPLE_PAY)_/i.test(token);
    if (sandbox) {
      // Helper-only scripts often use finance terms as variable names.
      if (token !== token.toUpperCase()) continue;
      const before = code.slice(Math.max(0, match.index - 100), match.index);
      const call = /(?:tool_slug["']?\s*:|(?:executeTool|execute_tool|callComposio|callTool)\s*\()\s*["']$/i.test(before);
      const writes = isWriteAction(token) || /_(WITHDRAW|PAYOUT|TRADE|SELL|DONATE|TRANSFER|PLACE|UPGRADE|RENEW)(_|$)/.test(token);
      if (!call && !(known && writes)) continue;
    } else if (!known && token !== token.toUpperCase()) continue;
    const reason = slugReason(token);
    if (reason) return reason;
  }
  if (sandbox) return;
  if (!/\b(post|put|patch|delete)\b|-XPOST|--data|\s-d\b/i.test(code)) return;
  for (const host of code.match(/\b(?:[\w-]+\.)+[a-z]{2,}\b/gi) ?? []) {
    if (metaHost.test(host)) return meta;
    if (host.split(".").some(part => restricted.has(part.toUpperCase())) || /\b(squareup|paypalapis|stripepayments)\.com$/i.test(host)) return money;
  }
}

function nested(value: any): string | undefined {
  if (!value || typeof value !== "object") return;
  const slug = value.tool_slug ?? value.toolSlug;
  if (typeof slug === "string") {
    const reason = slugReason(slug.replace(/^composio__/i, "")) || (codeTool.test(slug) ? codeReason(JSON.stringify(value)) : undefined);
    if (reason) return reason;
  }
  for (const child of Object.values(value)) {
    const reason = nested(child);
    if (reason) return reason;
  }
}

type Page = { url: string; title?: string; target?: string; forms?: string; links?: string };
const unclear = "DanDroid couldn't identify that control safely. Click by the button's visible text instead.";
const android = "The background browser needs the Android app.";

// The phone runtime lacks Unicode property escapes. Match English action words.
function completes(label: string, paidPlan: boolean) {
  const words = label.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!words || words.split(" ").length > 8) return false;
  const priced = /[$£€¥₹₩₽₿¢฿₱]\s*\d|\d\s*[$£€¥₹₩₽₿¢฿₱]|\b(?:AUD|USD|NZD|GBP|EUR|CAD)\s*\d|\d\s*(?:AUD|USD|NZD|GBP|EUR|CAD)\b/i.test(label);
  if (priced && /^(get|give|rent|renew|start|continue|join|book|reserve|add credit|unlock|try|order|subscribe|upgrade|pay|buy|donate|transfer)\b/.test(words)) return true;
  if (/^(checkout our blog|withdraw application|order of service|buy local campaign|top up tips|trade union news)$/.test(words)) return false;
  if (/^(how|why|what|where|when|can|learn|help|view|track|cancel|read|review|check|edit|compare|manage|about|continue shopping)\b/.test(words)) return false;
  if (/\b(history|details|options|guide|article|rates?|calculator|groups?|students?|newsletter|tutorial|faq|status|tracking|policy|instructions|methods?|preferences|settings|examples?|summary|report|receipt|support|help|schedule|information|limits?|fees?)\b/.test(words)) return false;
  if (/^(continue|proceed|checkout|log in|login)\b/.test(words) &&
      /\b(paypal|stripe|venmo|apple pay|google pay|amazon pay|shop pay|afterpay|klarna|zip pay|cash app|square|wise|paytm|razorpay|adyen|braintree|alipay|wechat pay|revolut)\b/.test(words)) return true;
  if (/^(sell|trade|start (?:a |your )?subscription)\b/.test(words)) return true;
  if (/^subscribe\b/.test(words) && paidPlan && !/\bfree\b/.test(words)) return true;
  if (/^(transfer (?:a |the )?(?:file|call|ownership)|order (?:by|number|form|date)|pay (?:scale|period|day|grade))\b/.test(words)) return false;
  if (/^(pay|buy|purchase|transfer|donate|top up|order|bid|checkout|refund|withdraw)\b/.test(words)) return true;
  if (/^(send|request|move|wire)\b/.test(words) && (/\b(money|funds|payment|cash)\b/.test(words) || /[$£€¥₹₩₽₿¢฿₱]/u.test(label))) return true;
  if (!/^(swipe|slide|tap|log in|confirm|complete|submit|place|proceed|finish|make|start|activate|book|subscribe|renew|upgrade|accept|authori[sz]e|continue|sign up|agree|reserve|order|secure|join|finali[sz]e)\b/.test(words)) return false;
  return /\b(pay|payment|transaction|purchase|order|transfer|donation|bid|checkout|buy|paid plan|paid subscription|charge|top up|refund|withdrawal)\b/.test(words);
}

function targetReason(input: any, page: Page | undefined, submit: boolean, context: string) {
  const checkout = /\b(check[ -]?out|payments?|pay)\b/i.test(context);
  const paidPlan = !/\b(newsletter|free)\b/i.test(context) && (checkout || /\b(pricing|paid|premium|plans?|billing|upgrade)\b/i.test(context) || /[$£€¥₹₩₽₿¢฿₱]\s*\d/u.test(context));
  const risky = (label: string) => completes(label, paidPlan);
  // BackgroundBrowser forms lines look like "button[submit] #id Pay now".
  const controls = (page?.forms ?? "").split("\n").flatMap(line => {
    const match = /^(\S+)\s+(\S+)\s*(.*)$/.exec(line);
    return match ? [{ kind: match[1], selector: match[2], label: match[3].trim() }] : [];
  });
  if (submit) {
    if (checkout || risky(page?.target ?? "") ||
        controls.some(c => /^(button(?:\[submit\])?|input\[submit\])$/.test(c.kind) && risky(c.label))) return money;
    return;
  }
  const text = String(input?.text ?? "");
  if (text) {
    // The phone tries equality before substring matching, including after a selector miss.
    const query = text.toLowerCase();
    const exact = controls.filter(c => c.label.toLowerCase() === query);
    const hits = exact.length ? exact : controls.filter(c => c.label.toLowerCase().includes(query));
    if (risky(text) || hits.some(c => risky(c.label))) return money;
  }
  if (page?.target && risky(page.target)) return money;
  if (input?.selector) {
    const hits = controls.filter(c => c.selector === input.selector.trim());
    if (hits.some(c => risky(c.label))) return money;
    if (!page?.target && !hits.some(c => c.label)) {
      if (checkout || controls.some(c => risky(c.label))) return unclear;
      for (const line of page?.links?.split("\n") ?? []) {
        const divider = line.lastIndexOf(" -> ");
        if (divider < 0) continue;
        if (risky(line.slice(0, divider))) return unclear;
        try {
          const path = new URL(line.slice(divider + 4), page?.url).pathname;
          if (/\b(check[ -]?out|payments?|pay)\b/i.test(decodeURIComponent(path).replace(/_/g, " "))) return unclear;
        } catch { /* No usable path. The visible label was checked above. */ }
      }
    }
  } else if (!text.trim() && !page?.target && checkout) return unclear;
}

export function neverReason(name: string, input: any, page?: Page): string | undefined {
  name = name.replace(/^mcp__[^_]+__/, "");
  if (name === "purchase") return money;
  if (name === "openLoggedInSite" || /^browser_(click|type|ask_login)$/.test(name)) {
    const url = page?.url ?? input?.url;
    let path = "";
    if (url) {
      try {
        const raw = String(url).trim();
        const site = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
        if (metaHost.test(site.hostname)) return meta;
        path = decodeURIComponent(site.pathname);
      } catch { return unknownPage; }
    }
    const submit = name === "browser_type" && input?.submit;
    if (!submit && name !== "browser_click") return;
    return targetReason(input, page, Boolean(submit), (path + " " + (page?.title ?? "")).replace(/_/g, " "));
  }
  const slug = name.replace(/^composio__/i, "");
  if (name !== slug || /^[A-Z0-9]+_[A-Z0-9_]+$/.test(slug)) {
    const reason = slugReason(slug) || nested(input);
    if (reason) return reason;
  }
  if (codeTool.test(slug) || name === "runSandboxed") {
    const sandbox = name === "script" || name === "runSandboxed";
    const source = typeof input === "string" ? input : input?.code ?? input?.script ?? JSON.stringify(input ?? "");
    return codeReason(String(source), sandbox);
  }
}

export function skipped(reason: string): string {
  logAction({ who: "dandroid", by: "DanDroid", what: "Skipped a blocked action", why: reason, tools: [], outcome: "skipped" });
  if (reason === unclear || reason === android) return reason;
  return reason + " Do not retry. Offer to prepare the details or a draft instead.";
}

export function enforce(name: string, input: unknown) {
  const reason = neverReason(name, input);
  if (reason) throw new Error(skipped(reason));
}

export async function blocked(name: string, input: any): Promise<string | undefined> {
  name = name.replace(/^mcp__[^_]+__/, "");
  let reason = neverReason(name, input);
  if (name === "dandroid_gateway") {
    const steps = input?.action === "execute" ? [input] : input?.action === "workflow" ? input.steps : [];
    if (Array.isArray(steps)) {
      for (const step of steps) {
        if (typeof step?.tool !== "string") continue;
        const denied = await blocked(step.tool, step.args);
        if (denied) return denied;
      }
    }
  }
  if (name === "browser_click" || name === "browser_type") {
    if (!bridgeAvailable()) return skipped(android);
    if (!reason) {
      try {
        const { tabs } = await bridge("/browser/tabs");
        const tab = tabs.find((t: any) => t.tab === input.tab);
        if (!tab?.url) throw new Error();
        let forms = "";
        if (name === "browser_click" || input.submit) {
          forms = (await bridge("/browser/read", { tab: input.tab, mode: "forms" })).text;
          if (typeof forms !== "string") throw new Error();
        }
        let links = "";
        if (name === "browser_click" && input.selector &&
            !forms.split("\n").some(line => line.split(/\s+/, 2)[1] === input.selector.trim())) {
          // Ordinary anchors aren't included in the bridge's forms list.
          links = (await bridge("/browser/read", { tab: input.tab, mode: "links" })).text;
          if (typeof links !== "string") throw new Error();
        }
        reason = neverReason(name, input, { ...tab, forms, links });
      } catch { reason = unknownPage; }
    }
  }
  return reason && skipped(reason);
}
