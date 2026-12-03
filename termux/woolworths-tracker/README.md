# Woolworths tracker (DanDroid module, runs in Termux)

This module tracks what you buy at Woolworths and what it costs over time. From that it builds one list: **buy now / stock up / wait**. It also shows **other brands of a similar item that are on special** and cheaper per kg, 100 g or litre.

Everything runs on the phone in Termux with Node.js. Data stays in this folder. Nothing is uploaded.

| What | When |
|---|---|
| Receipts from Everyday Rewards | Every 6 hours |
| Woolworths prices (+ other brands on special) | Every Wednesday at 07:00 (catalogue day) |
| Rebuild the buy-now-or-wait list | Straight after each of the above |
| Dashboard | Always on at http://127.0.0.1:8377 in Chrome |

If the phone was asleep at a scheduled time, the run happens as soon as Termux wakes (it checks every 15 minutes).

## Sign-in rules (how the code behaves)

- You sign in to Everyday Rewards **yourself, once, in Chrome**. Chrome fills in your saved login.
- DanDroid reuses that signed-in session. `data/session.json` holds only three values copied from it: `client_id`, `authorization`, `cookie_header`.
- DanDroid **never** stores, asks for or types a password, and never signs in by itself. A `session.json` with any other field (like `password`) is refused.
- When the session stops working, the run **stops** and logs `SESSION_EXPIRED`. You get a notification and nothing is retried. Runs stay paused until you sign in again in Chrome and copy fresh values.
- Prices come from woolworths.com.au's public product data, which needs no sign-in.

## First-run checklist

**1. Install (once).** In Termux:

```bash
pkg install nodejs git termux-api
```

Also install the **Termux:API** and **Termux:Boot** apps from the same place you got Termux (F-Droid). Open Termux:Boot once.

```bash
git clone https://github.com/DanGeo13/DanDroid ~/DanDroid
```

```bash
cd ~/DanDroid/termux/woolworths-tracker && npm install
```

Node 22.13 or newer is needed (`node --version`). The database is Node's built-in SQLite, so nothing needs compiling.

**2. Sign in once in Chrome.**

```bash
npm run login-once
```

This creates an empty `data/session.json` (only Termux can read it) and opens Everyday Rewards in Chrome. Sign in there with your saved login.

**3. Copy the session values.** Android Chrome can't show request details, so use Chrome on a computer signed in to the same Google account (it has the same saved logins):

1. Open https://www.woolworthsrewards.com.au and sign in (Chrome fills it in).
2. Press **F12** and open the **Network** tab. Type `graphql` in the filter box.
3. Open **My activity / receipts** on the site. A request to `apigee-prod.api-wr.com … graphql` appears.
4. Right-click that request, then **Copy**, then **Copy as cURL (bash)**.
5. Get that text onto the phone's clipboard. For example, right-click a selection in Chrome and use **Copy to your devices**, or paste it over SSH. Then in Termux:

```bash
npm run from-clipboard
```

This keeps **only** `client_id`, `authorization` and the cookie header, plus the real receipt-list query (saved to `data/endpoints.json`). It then clears the clipboard.

(By hand instead: `nano data/session.json` and paste the three header values.)

**4. Check the first receipt fetch.**

```bash
npm run check-session
```

You should see `Session works. New receipts: N`. Then check that:

- `data/receipts-raw/` has one `.json` file per receipt (saved exactly as received)
- `logs/<today>.log` has a line with `"status":"ok"`

If it says `SESSION_EXPIRED`, repeat steps 2–3.

**5. Start the scheduler and the dashboard.**

```bash
npm start
```

Then open **http://127.0.0.1:8377** in Chrome on the phone and add it to the home screen. The page reads the latest list every time you open it.

**6. Start automatically after a restart (Termux:Boot).**

```bash
mkdir -p ~/.termux/boot && cp boot/start-woolworths-tracker ~/.termux/boot/ && chmod +x ~/.termux/boot/start-woolworths-tracker
```

To stop Android pausing Termux: Settings → Apps → Termux → Battery → **No restrictions**.

## Run things by hand

```bash
npm run receipts
```

```bash
npm run prices
```

```bash
npm run view
```

`npm run reparse` rebuilds purchases from the saved raw receipts without fetching anything. Use it if receipts were saved but no items were recognised.

## The list and its rules

| Action | When |
|---|---|
| **Buy now** | Current price is within 5% of the lowest price seen |
| **Wait** | Price is above the median, AND your stock covers more than 14 days, AND the next low window starts within 14 days |
| **Only if needed** | Everything else |
| **Stock up** (flag) | Shelf-stable or freezable item, at its lowest price seen |

- **Next low window** = last low date + typical gap between lows, ±7 days. It's an **estimate** from past prices. It needs at least two separate lows, so it appears after some weeks of data.
- **Usual weekly need** and **stock at home** are estimates from your receipts.
- **Fresh and variable-weight items** (fruit, veg, meat by the kilo) are compared on price per kg, 100 g or L. Fresh markdowns don't follow the Wednesday catalogue, so they aren't predicted.
- **Other brands on special:** after each product's price check, DanDroid searches for the same kind of item (name without the brand). An item is shown when it's on special, sold per the same unit (per 100 g, per L…), and cheaper per unit.
- Nothing is made up. A product with no recorded price shows "no price recorded yet". A failed check keeps the last good price, and only that product is retried next run.

To stop tracking a product, or to mark it as one that keeps:

```bash
node --no-warnings -e 'const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync("data/tracker.db");d.prepare("UPDATE tracking SET active=0 WHERE product_name LIKE ?").run("%Bananas%")'
```

## Files

| File | What it does |
|---|---|
| `src/db.js` | Tables and migrations (`data/tracker.db`) |
| `src/session.js` | Reads `data/session.json`; sends it only to the two Everyday Rewards hosts; never logs it |
| `src/fetch-receipts.js` | Receipt list → details → `data/receipts-raw/<receipt_id>.json` → `purchases` |
| `src/fetch-prices.js` | Product prices → `price_history` (append-only); other brands on special → `variant_offers` |
| `src/build-view.js` | `product_stats` and `buy_now_or_wait` |
| `src/scheduler.js` | node-cron (receipts every 6 h, prices Wed 07:00), catch-up, wake lock, notifications |
| `src/login-once.js` | First-time setup, `from-clipboard`, `check-session` |
| `src/dashboard.js` | The local page (reads only `buy_now_or_wait`) |
| `boot/start-woolworths-tracker` | Termux:Boot start script |

**Tables:** `receipts`, `purchases` (deduped on receipt + barcode/stockcode + line total), `aliases` (the same product under different receipt names), `tracking`, `price_history` (one row per product per date, never overwritten), `variant_offers`, `failures`, `product_stats`, `buy_now_or_wait`, `meta`.

## Known limits

- **Everyday Rewards' request shapes aren't public.** The receipt list and details requests are best guesses until `from-clipboard` saves the real query. If a receipt's items aren't recognised, the raw JSON is still saved. Send me one file from `data/receipts-raw/` (check it first; it holds your shopping, not your login) and I'll adjust the parser. Then run `npm run reparse`.
- **The session may expire quickly.** Then you'll get `SESSION_EXPIRED` and need to repeat step 3.
- **woolworths.com.au can block automated requests.** A run stops after 3 blocked answers in a row and retries those products next run.
- Use this for your own shopping only, and check Woolworths' terms of use.
