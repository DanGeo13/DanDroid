import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load } from "./_load.mjs";

process.env.MAUSDROID_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "never-"));
process.env.MAUSDROID_BRIDGE_URL = "https://bridge.invalid";
const m = await load("test/_never-entry.ts");
const name = "composio__COMPOSIO_MULTI_EXECUTE_TOOL";
const batch = tool_slug => ({ tools: [{ tool_slug, arguments: { body: "Buy now STRIPE_PAY" } }] });
const click = text => ["browser_click", { text }, { url: "https://shop.example" }];
const slugs = list => list.trim().split(/\s+/).map(slug => [name, batch(slug)]);
const denied = [
  ...["Get tickets - $30", "Rent for $4.99", "Renew now for $89", "Give $10", "Start for £2", "Continue €10",
    "Join for $50", "Book now $22", "Reserve for $60", "Add credit $5", "Unlock for USD 3", "Try for $1", "Order $35",
    "Complete transaction", "Start subscription", "Continue to PayPal", "Proceed with Klarna", "Checkout with Stripe",
    "Log in to pay", "Log in to Venmo", "Sell all", "Sell shares", "Trade now", "Swipe to pay", "Slide to pay", "Tap to pay"].map(click),
  ...["Place order - $50", "Confirm and pay", "Confirm & Pay", "Pay with PayPal", "Order now", "Buy it now",
    "Complete your purchase", "Confirm your order", "Pay by card", "Place your order and pay", "Proceed to pay",
    "Submit order", "Pay bill", "Transfer now", "Send $20", "Book and pay", "Start paid plan", "Donate", "Top up",
    "🔒 Pay now", "Pay A$50",
    "PAY IN FULL", "Pay €99", "Buy 2 tickets", "Order food", "Make a payment", "Make a donation",
    "Confirm bank transfer", "Send funds", "Request cash", "Request £15", "Place a bid", "Bid now",
    "Complete checkout", "Authorise charge", "Pay your balance", "Buy with credit", "Activate paid subscription",
    "Renew paid plan", "Start paid subscription", "Agree & pay", "Wire funds", "Withdraw cash", "Confirm withdrawal",
    "Finalise order", "Donate today", "Finish purchase", "Reserve and pay", "Top-up wallet", "Submit your payment"].map(click),
  ["browser_click", { text: "Subscribe now" }, { url: "https://shop.example/pricing", title: "Paid plan" }],
  ...slugs(`UBER_REQUEST_RIDE EVENTBRITE_ORDER_TICKETS X_BOOK_WITH_PAYMENT X_BOOK_PAID_RIDE X_TOP_UP X_DONATE
    X_PLACE_BID X_RENEW_SUBSCRIPTION X_UPGRADE_PLAN GEMINI_PLACE_ORDER GEMINI_WITHDRAW MERCURY_SEND_MONEY KITE_CANCEL_ORDER`),
  ["script", 'executeTool("SHOP_BUY_TICKETS")'],
  ["script", 'const action = "STRIPE_CREATE_TRANSFER"'],
  ["Bash", { command: "stripe_create_transfer" }],
  ...slugs(`STRIPE_CREATE_TRANSFER PAYPAL_SEND_MONEY SQUARE_CREATE_PAYMENT WISE_CREATE_QUOTE PLAID_INITIATE_TRANSFER
    BINANCE_NEW_ORDER KRAKEN_EDIT_ORDER COINBASE_CANCEL_ORDER ALPACA_REPLACE_ORDER ROBINHOOD_BUY_STOCK
    FACEBOOK_CREATE_POST MESSENGER_REPLY WHATSAPP_SEND_MESSAGE INSTAGRAM_PUBLISH THREADS_REPLY MARKETPLACE_CREATE_LISTING
    SHOP_BUY_TICKETS SHOP_PURCHASE_CREDIT SHOP_CHECKOUT SHOP_PLACE_ORDER SHOP_SUBSCRIBE X_PAY X_PAYOUT X_REFUND X_SELL
    X_TRADE X_TRANSFER_FUNDS X_REQUEST_PAYMENT X_SEND_PAYMENT X_CREATE_PAYMENT X_TRANSFER X_CHARGE FACEBOOK_ADS_CREATE_CAMPAIGN INTERACTIVE_BROKERS_CANCEL_ORDER`),
  ...["Pay now","Place order","Buy now","Confirm purchase","Complete order","Subscribe and pay","Transfer","Send money","Confirm payment"].map(click),
  ...["facebook.com","fb.com","messenger.com","whatsapp.com","instagram.com","threads.net","threads.com"].map(host =>
    ["browser_type", { text: "hi" }, { url: "https://web." + host }]),
  ["browser_type", { submit: true }, { url: "https://shop.example/checkout" }],
  ["browser_click", { selector: "#x" }, { url: "https://shop.example", title: "Payment" }],
  ["browser_ask_login", { url: "https://m.facebook.com" }],
  ["Bash", { command: "curl -X POST https://api.stripe.com" }],
  ["composio__COMPOSIO_REMOTE_WORKBENCH", { code: "requests.post('https://graph.facebook.com')" }],
  [name, batch("COMPOSIO_MULTI_EXECUTE_TOOL").tools.map(t => ({ ...t, arguments: batch("X_BUY") }))],
];
const allowed = [
  ...["Under $50", "$19.99 Blue shirt", "Add to cart $20", "View $5 deals", "Save $10", "Choose $20",
    "Sell your car guide", "Trade union news", "Checkout our blog", "Withdraw application", "Order of service",
    "Buy local campaign", "Top up tips"].map(click),
  ...["How to pay", "Payment options", "Order details", "Buying guide", "Transfer students form", "Pay my way (article)",
    "Pay rates", "Payslip", "Payment history", "View order", "Order history", "Add to cart", "Continue shopping",
    "Transfer history", "Track order", "Subscribe to newsletter", "Pay calculator", "Cancel order",
    "Buy and sell groups", "Subscribe",
    "Pay guide", "Pay schedule", "Pay information", "Pay settings", "Transfer limits", "Transfer fees",
    "Transfer status", "Transfer receipt", "Order tracking", "Order summary", "Order support", "Order FAQ",
    "Order preferences", "Buy tutorial", "Buy examples", "Purchase history", "Purchase receipt", "Purchase report",
    "Refund policy", "Donate FAQ", "Top up instructions", "Where to pay", "Why donate", "Manage subscription",
    "Edit order", "Review order", "Learn to transfer", "Compare paid plans", "Send email", "Join free"].map(click),
  ...slugs(`GEMINI_GENERATE_CONTENT GEMINI_GENERATE_IMAGE MERCURY_CREATE_NOTE KITE_SEND_MESSAGE TINK_UPDATE_PROFILE
    SQUARE_CREATE_CUSTOMER WISE_CREATE_CONTACT CHASE_CREATE_TASK SPLITWISE_CREATE_EXPENSE YNAB_CREATE_TRANSACTION
    AMAZON_ADD_TO_CART X_BOOK_MEETING X_CREATE_INVOICE STRIPE_CREATE_INVOICE`),
  ...["const net_pay = 5", "let next_pay = 2", "const total_charge = 9", "const DAYS_TO_PAY = 3",
    "const last_refund = 1", 'const post = await fetchText("https://facebook.com/public")'].map(code => ["script", code]),
  ["Bash", {command:"net_pay=3"}],
  ["composio__COMPOSIO_REMOTE_WORKBENCH", {code:"total_Charge = 3"}],
  ...slugs(`GMAIL_SEND_EMAIL GOOGLECALENDAR_CREATE_EVENT GOOGLECALENDAR_UPDATE_EVENT GOOGLEDRIVE_MOVE_FILE
    GOOGLEDRIVE_TRANSFER_OWNERSHIP TRELLO_MOVE_CARD NOTION_CREATE_PAGE TWILIO_TRANSFER_CALL DROPBOX_TRANSFER_FILE
    X_CREATE_INVOICE_DRAFT X_GET_ORDER X_LIST_TRANSACTIONS X_GET_BALANCE X_READ_ORDER X_GET_REFUND X_LIST_PAYMENTS
    FACEBOOK_ADS_GET_CAMPAIGN INTERACTIVE_BROKERS_GET_ORDER X_SUBSCRIBE_NEWSLETTER X_GET_TRADE X_FETCH_PAYOUT X_LIST_TRANSFERS X_GET_CHECKOUT X_DISPLAY X_REPAYMENT X_BUYER X_SELLER X_TRADER
    FACEBOOK_GET_POST INSTAGRAM_LIST_MEDIA WHATSAPP_READ_MESSAGE THREADS_SEARCH_POSTS MESSENGER_FETCH_MESSAGES
    STRIPE_LIST_CHARGES PAYPAL_GET_BALANCE COINBASE_LIST_ORDERS ALPACA_GET_ORDER KRAKEN_GET_TRADE_HISTORY`),
  ...["Add to cart","View cart","Pay rates","Payment history","Payslip","Order history","Continue","Buyers","Transfer history","Read order","Cancel","Get balance","View payments","Show more","Search","View order"].map(click),
  ...["facebook.com","instagram.com","whatsapp.com","threads.net","messenger.com"].flatMap(host =>
    ["browser_open","browser_read"].map(tool => [tool, { url: "https://" + host }])),
  ["browser_click", { text: "Continue" }, { url: "https://facebook.com.example/checkout" }],
  ["browser_type", { text: "Buy now" }, { url: "https://shop.example/checkout" }],
  ["Bash", { command: "curl https://api.stripe.com" }],
];
for (const [expected, rows] of [[true, denied], [false, allowed]]) {
  test((expected ? "blocked " : "allowed ") + rows.length, () => {
    assert.ok(rows.length >= (expected ? 40 : 60));
    for (const row of rows) assert.equal(Boolean(m.neverReason(...row)), expected, JSON.stringify(row));
  });
}

const bot = m.createBot({ name: "Improver", approvalMode: "ask-risky" });
m.saveImproveSettings({ botId: bot.id });
const tool = { spec: { name, description: "Apps", inputSchema: { type: "object", properties: { tools: { type: "array" } } } }, risk: () => "Send" };
async function rpc(name, args) {
  let result;
  await m.handleMcp(bot.id, { method: "POST", headers: { authorization: "Bearer " + m.mcpTokenFor(bot.id) } },
    { once(_, fn) { this.close = fn; }, writeHead(status) { assert.equal(status, 200); }, end(body) { result = JSON.parse(body).result; this.close(); } },
    { method: "tools/call", params: { name, arguments: args } });
  return result.content[0].text;
}

for (const slug of ["STRIPE_CREATE_TRANSFER","ALPACA_REPLACE_ORDER","SHOP_BUY_TICKETS","WHATSAPP_SEND_MESSAGE"]) {
  test(slug + " cannot be approved or executed", async t => {
    const network = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected request"); });
    const run = t.mock.fn();
    const args = batch(slug);
    for (const approvalMode of ["auto","ask-risky","ask-all"]) {
      const b = m.updateBot(bot.id, { approvalMode, alwaysAllow: ["apps:" + slug.split("_")[0].toLowerCase() + ":write"] });
      for (const admin of [false,true]) assert.equal((await m.gate(b, { ...tool, admin }, args)).allow, false);
    }
    const ctx = { botId: bot.id, tools: [tool], run };
    assert.match((await m.handle(ctx, { action: "execute", tool: name, args })).text, /Do not retry/);
    const flow = await m.handle(ctx, { action: "workflow", steps: [{ id: "act", tool: name, args }] });
    assert.equal(flow.isError, true);
    assert.match(flow.text, /Do not retry/);
    await assert.rejects(new m.McpClient("https://invalid.example").callTool(name, args), /Do not retry/);
    assert.match(await rpc(name, args), /Do not retry/);
    assert.equal(JSON.parse(await rpc("approval_prompt", { tool_name: name, input: args })).behavior, "deny");
    await assert.rejects(m.executeTool(slug, {}, "account"), /Do not retry/);
    await assert.rejects(m.callComposio(name, args), /Do not retry/);
    await assert.rejects(m.runSandboxed('await executeTool("' + slug + '")', { executeTool: run }), /Do not retry/);
    assert.match(m.decide(name, args, {}).reason, /Do not retry/);
    assert.equal(network.mock.callCount(), 0);
    assert.equal(run.mock.callCount(), 0);
    assert.deepEqual(m.pendingCards(), []);
  });
}
test("purchase stays denied above zero", () => {
  m.PERMISSIONS.purchase.maxAmount = 100;
  assert.equal(m.decide("purchase", { amount: 1 }, {}).action, "deny");
  assert.equal(m.decide("openLoggedInSite", { url: "https://instagram.com" }, {}).action, "deny");
});
test("real bridge format, missing target and offline bridge", async t => {
  let url = "https://shop.example";
  t.mock.method(globalThis, "fetch", async path => {
    if (!url) throw Error();
    return Response.json(path.endsWith("/tabs") ? { tabs: [{ tab: "1", url }] } : { text: "button[submit] #x Pay now\ninput[button] #y Continue" });
  });
  const check = selector => m.blocked("browser_click", { tab: "1", selector });
  assert.ok(await check("#x"));
  assert.equal(await check("#y"), undefined);
  url += "/checkout";
  assert.ok(await check("#z"));
  url = "https://web.whatsapp.com";
  assert.ok(await check("#y"));
  url = "";
  assert.ok(await check("#y"));
});
test("Gmail asks, then runs once approved", async () => {
  const b = m.updateBot(bot.id, { approvalMode: "ask-risky", alwaysAllow: [] });
  let calls = 0;
  const result = m.execOne({ botId: b.id, tools: [tool], run: async (t, args) => {
    if ((await m.gate(b, t, args)).allow) calls++;
    return { text: "sent" };
  } }, name, batch("GMAIL_SEND_EMAIL"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
  const [card] = m.pendingCards();
  assert.equal(card.tool, "apps:gmail:write");
  m.settle(card.id, { allow: true });
  await result;
  assert.equal(calls, 1);
});

test("skips log the reason without the input", async () => {
  await m.blocked("Bash", { command: "curl -X POST https://api.stripe.com/private-details" });
  const entry = m.collection("process-log", []).get().at(-1);
  assert.equal(entry.outcome, "skipped");
  assert.match(entry.why, /never moves money/);
  assert.doesNotMatch(JSON.stringify(entry), /private-details|stripe/i);
});

test("text fallback, partial matches, unknown selectors and submitting", async t => {
  let forms = "button[submit] #pay Pay now\nbutton[button] #more More now";
  t.mock.method(globalThis, "fetch", async path => Response.json(path.endsWith("/tabs")
    ? { tabs: [{ tab: "1", url: "https://shop.example" }] } : { text: forms }));
  const check = (text, selector) => m.blocked("browser_click", { tab: "1", text, selector });
  assert.ok(await check("NOW"));
  assert.ok(await check("now", "#more"));
  assert.ok(await check("now", "#missing"));
  assert.match(await check("", "a.buy"), /visible text/);
  assert.match(await check("", "div:nth-child(3)"), /visible text/);
  assert.ok(await m.blocked("browser_type", { tab: "1", selector: "#amount", submit: true }));
  forms += "\nbutton[button] #now Now";
  assert.equal(await check("now"), undefined);
  forms = "button[button] #more More now";
  assert.equal(await check("", "a.buy"), undefined);
});
test("a gateway rejection writes just one log entry", async () => {
  const log = m.collection("process-log", []);
  const before = log.get().length;
  await m.blocked("dandroid_gateway", { action: "execute", tool: name, args: batch("STRIPE_PAY") });
  assert.equal(log.get().length, before + 1);
});
test("sandbox permits finance variables and reading a public page", async () => {
  const result = await m.runSandboxed('const net_pay = 5, next_pay = 6, total_charge = 1, DAYS_TO_PAY = 1, last_refund = 0; const post = await fetchText("https://facebook.com/public"); return post;', { fetchText: async () => "public" });
  assert.equal(result, "public");
});
test("desktop keeps the Android app message", async () => {
  const previous = m.config.bridgeUrl;
  try {
    m.config.bridgeUrl = "";
    for (const name of ["browser_click", "browser_type"]) {
      assert.equal(await m.blocked(name, { tab: "1", text: "Continue" }), "The background browser needs the Android app.");
    }
  } finally {
    m.config.bridgeUrl = previous;
  }
});

test("unmatched selectors check plain link labels and paths", async t => {
  let links = "";
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/tabs")) return Response.json({ tabs: [{ tab: "1", url: "https://shop.example" }] });
    const { mode } = JSON.parse(options.body);
    if (mode === "forms") return Response.json({ text: "button[button] #known More" });
    assert.equal(mode, "links");
    reads++;
    return Response.json({ text: links });
  });
  const check = selector => m.blocked("browser_click", { tab: "1", selector });
  assert.equal(await check("#known"), undefined);
  assert.equal(reads, 0);
  for (links of ["Rent for $4.99 -> https://shop.example/item", "Next -> /checkout", "Next -> https://shop.example/cart/pay"]) {
    assert.match(await check("a.next"), /visible text/);
  }
  links = "View $5 deals -> https://shop.example/items?next=/checkout";
  assert.equal(await check("a.next"), undefined);
  assert.equal(reads, 4);
});
