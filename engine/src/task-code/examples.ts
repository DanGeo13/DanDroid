/**
 * Worked examples of task code: repeating jobs done by saved code instead of asking the AI every time.
 *
 * Each example is real TypeScript, type-checked against `Helpers` (the only things a saved script can use), and
 * each one is run in the real sandbox by engine/test/task-code.test.mjs with fake helpers, so they're known to work.
 * When DanDroid writes code for a routine, it's given the rules in docs/TASK-CODE.md (TASK_CODE_RULES below) and the
 * one or two examples closest to that routine, and told to follow their shape.
 *
 * The shape every script follows (see the README for why):
 *   1. read what it needs (fetch, calendar, a file, its own saved state);
 *   2. check the data looks right, and THROW with a plain reason if it doesn't (a thrown error makes the run fall
 *      back to the AI once and counts toward rewriting the script, so a broken script is fixed, not hidden);
 *   3. decide with plain code (numbers, dates, text matching), never by guessing;
 *   4. tell the person only when something is worth it (notify), and save state so the next run knows what changed;
 *   5. return one or two plain sentences saying what it did.
 */
import type { Helpers } from "./helpers.ts";

export interface Example {
  id: string;
  title: string;
  /** What kind of routine it fits, in words that appear in routine titles and instructions. */
  fits: RegExp;
  run: (h: Helpers) => Promise<string>;
}

/** Watch a web page for a change (a price, a status, "in stock"), and say only when it changes. */
const pageWatch: Example = {
  id: "page-watch",
  title: "Watch a web page for a change",
  fits: /\b(watch|price|stock|available|availability|status|changes?|track|page|listing|website)\b/i,
  run: async ({ fetchText, loadState, saveState, notify }) => {
    const url = "https://example.com/product/123";
    const html = await fetchText(url);
    // The value we care about, found by a pattern that must match; no match means the page changed shape.
    const m = html.match(/class="price"[^>]*>\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]{2})?)/i);
    if (!m) throw new Error("couldn't find the price on the page (the page layout may have changed)");
    const price = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(price) || price <= 0) throw new Error(`the price "${m[1]}" isn't a number`);
    const before = (await loadState<{ price: number }>())?.price;
    await saveState({ price });
    if (before === undefined) return `Started watching: the price is $${price.toFixed(2)}.`;
    if (price === before) return `No change: still $${price.toFixed(2)}.`;
    await notify("Price changed", `Now $${price.toFixed(2)} (was $${before.toFixed(2)}). ${url}`);
    return `The price changed from $${before.toFixed(2)} to $${price.toFixed(2)}; told the person.`;
  },
};

/** Check a number from a JSON service against a limit (rain chance, temperature, a level), once a day at most. */
const thresholdAlert: Example = {
  id: "threshold-alert",
  title: "Alert when a number crosses a limit",
  fits: /\b(weather|rain|temperature|forecast|uv|wind|level|limit|above|below|over|under|threshold)\b/i,
  run: async ({ fetchJson, loadState, saveState, notify, localParts }) => {
    const data = await fetchJson<{ daily?: { precipitation_probability_max?: number[]; time?: string[] } }>(
      "https://api.open-meteo.com/v1/forecast?latitude=-33.81&longitude=151.00&daily=precipitation_probability_max&timezone=auto&forecast_days=1",
    );
    const chance = data.daily?.precipitation_probability_max?.[0];
    if (typeof chance !== "number") throw new Error("the forecast didn't include today's rain chance");
    const today = (await localParts()).ymd;
    const last = await loadState<{ told: string }>();
    if (chance < 60) return `Rain chance today is ${chance}%; nothing to say.`;
    if (last?.told === today) return `Rain chance is ${chance}%, already told the person today.`;
    await notify("Rain likely today", `${chance}% chance of rain. Take an umbrella.`);
    await saveState({ told: today });
    return `Rain chance is ${chance}%; told the person.`;
  },
};

/** Look at the calendar for a time window and warn about a clash (school hours, an appointment). */
const calendarCheck: Example = {
  id: "calendar-check",
  title: "Check the calendar for a busy time",
  fits: /\b(calendar|busy|free|clash|conflict|appointment|meeting|event|schedule|timetable|class|lesson)\b/i,
  run: async ({ calendarBusy, localParts, notify }) => {
    const { ymd, wd } = await localParts();
    if (wd === 0 || wd === 6) return "Weekend: no school-hours check.";
    const from = new Date(`${ymd}T15:30:00`);
    const to = new Date(`${ymd}T17:00:00`);
    if (Number.isNaN(from.getTime())) throw new Error(`couldn't read today's date (${ymd})`);
    const r = await calendarBusy(from.toISOString(), to.toISOString());
    if (r.error) throw new Error(`couldn't read the calendar: ${r.error}`);
    if (!r.busy) return "Nothing booked between 3:30 and 5pm today.";
    await notify("After-school clash", `${r.event ?? "Something"} is booked between 3:30 and 5pm today.`);
    return `Found ${r.event ?? "an event"} after school today; told the person.`;
  },
};

/** A reminder that only fires on certain days or under a condition plain code can check. */
const conditionalReminder: Example = {
  id: "conditional-reminder",
  title: "Remind only on certain days",
  fits: /\b(remind|reminder|every|weekday|monday|tuesday|wednesday|thursday|friday|fortnight|bin|bins|payday|bill)\b/i,
  run: async ({ localParts, notify }) => {
    const { wd, ymd } = await localParts();
    // Every second Tuesday from a known first one: count whole weeks since then.
    const first = Date.UTC(2026, 0, 6);
    const [y, m, d] = ymd.split("-").map(Number);
    const weeks = Math.round((Date.UTC(y, m - 1, d) - first) / (7 * 86_400_000));
    if (wd !== 2) return "Not Tuesday: no reminder.";
    if (weeks % 2 !== 0) return "Tuesday, but not the recycling week.";
    await notify("Recycling bin tonight", "It's recycling week: put the yellow bin out.");
    return "Recycling week: reminded the person.";
  },
};

/** Read a file DanDroid already holds and report a count or a total (a list, a CSV of expenses). */
const fileDigest: Example = {
  id: "file-digest",
  title: "Summarise numbers from a saved file",
  fits: /\b(file|csv|spreadsheet|list|total|count|sum|expenses?|tally|document)\b/i,
  run: async ({ readFile }) => {
    const text = await readFile("file_123");
    const rows = text.split(/\r?\n/).filter((l) => l.trim());
    if (rows.length < 2) throw new Error("the file has no data rows");
    const header = rows[0].split(",").map((c) => c.trim().toLowerCase());
    const col = header.indexOf("amount");
    if (col < 0) throw new Error('the file has no "amount" column');
    let total = 0;
    let bad = 0;
    for (const row of rows.slice(1)) {
      const n = Number(row.split(",")[col]?.replace(/[$\s]/g, ""));
      if (Number.isFinite(n)) total += n;
      else bad++;
    }
    return `${rows.length - 1} rows, total $${total.toFixed(2)}${bad ? ` (${bad} row${bad === 1 ? "" : "s"} without a number were left out)` : ""}.`;
  },
};

export const EXAMPLES: Example[] = [pageWatch, thresholdAlert, calendarCheck, conditionalReminder, fileDigest];

/** The example's code as text (TypeScript types are removed when DanDroid is built, so this is plain JavaScript). */
export const exampleSource = (e: Example) => e.run.toString();

/** A saved-script body that runs an example in the sandbox (helpers are the sandbox's globals). */
export const exampleBody = (e: Example) => `return await (${exampleSource(e)})(globalThis);`;

/** The examples closest to a routine (by the words in its title and instructions), best first; always at least one. */
export function pickExamples(text: string, n = 2): Example[] {
  const scored = EXAMPLES.map((e) => ({ e, score: (text.match(new RegExp(e.fits.source, "gi")) ?? []).length })).sort((a, b) => b.score - a.score);
  const hits = scored.filter((s) => s.score > 0).slice(0, n).map((s) => s.e);
  return hits.length ? hits : [EXAMPLES[0]];
}
