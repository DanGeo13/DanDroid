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

// ---------------- Jobs from the process logs ----------------
// The repeating jobs people ask an assistant to keep doing (watch for a deadline, a reply, a security notice, a failed
// automation, a missed call, an unanswered message, a timetable that drifted from the calendar), written as plain code.
// All names and addresses below are made-up examples.

/** Warn about due dates in emails (an invoice, a "last day to reply" notice): once a few days before, once on the day. */
const deadlineWatch: Example = {
  id: "deadline-watch",
  title: "Warn before a due date in an email",
  fits: /\b(due|deadline|invoice|bill|overdue|last day|object|objection|expires?|expiry|renewal|payment)\b/i,
  run: async ({ emailSearch, localParts, loadState, saveState, notify }) => {
    const found = await emailSearch('newer_than:45d ("due date" OR "payment due" OR "due by" OR "last day" OR "must be received by")', 15);
    if (!found.messages.length && found.problems.length) throw new Error(`couldn't search email: ${found.problems[0]}`);
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    // "15 December 2026", "December 15, 2026" or "15/12/2026", soon after words like "due" or "by".
    const dateIn = (text: string): string | null => {
      const lead = String.raw`\b(?:due|by|before|until|on)\b[^.\n]{0,25}?\b`;
      let day = 0, month = 0, year = 0;
      const a = text.match(new RegExp(lead + String.raw`(\d{1,2})\s+([a-z]{3,9})\.?,?\s+(20\d\d)\b`, "i"));
      const b = text.match(new RegExp(lead + String.raw`([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(20\d\d)\b`, "i"));
      const c = text.match(new RegExp(lead + String.raw`(\d{1,2})\/(\d{1,2})\/(20\d\d)\b`, "i"));
      if (a) [day, month, year] = [Number(a[1]), months.indexOf(a[2].slice(0, 3).toLowerCase()) + 1, Number(a[3])];
      else if (b) [day, month, year] = [Number(b[2]), months.indexOf(b[1].slice(0, 3).toLowerCase()) + 1, Number(b[3])];
      else if (c) [day, month, year] = [Number(c[1]), Number(c[2]), Number(c[3])];
      if (month < 1 || month > 12 || day < 1 || day > 31) return null;
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    };
    const today = (await localParts()).ymd;
    const daysTo = (ymd: string) => Math.round((Date.parse(`${ymd}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    const told = (await loadState<Record<string, string>>()) ?? {};
    const notes: string[] = [];
    for (const e of found.messages) {
      const due = dateIn(`${e.subject}\n${e.text}`);
      if (!due) continue;
      const left = daysTo(due);
      const stage = left === 0 ? "today" : left > 0 && left <= 3 ? "soon" : null;
      if (!stage || told[e.id] === stage || (stage === "soon" && told[e.id] === "today")) continue;
      told[e.id] = stage;
      notes.push(`${e.subject || "An email"}: due ${stage === "today" ? "TODAY" : `in ${left} day${left === 1 ? "" : "s"} (${due})`}`);
    }
    // Forget emails whose dates have passed, so the saved state stays small.
    for (const id of Object.keys(told)) if (!found.messages.some((e) => e.id === id)) delete told[id];
    await saveState(told);
    if (!notes.length) return `Checked ${found.messages.length} emails: nothing due in the next 3 days that I haven't mentioned.`;
    await notify(notes.length === 1 ? "Due date coming up" : `${notes.length} due dates coming up`, notes.slice(0, 4).join("\n"));
    return `Warned about ${notes.length} due date${notes.length === 1 ? "" : "s"}.`;
  },
};

/** Watch the inbox for an answer from one sender (or a bounce) until an end date; say once when it arrives. */
const replyWatch: Example = {
  id: "reply-watch",
  title: "Watch for an answer from someone",
  fits: /\b(hear back|heard back|answer|answered|replied|response|bounce|bounced|undeliverable|waiting for|until)\b/i,
  run: async ({ emailSearch, localParts, loadState, saveState, notify }) => {
    const from = "support@shop.example";
    const endsOn = "2026-12-31";
    const sentOn = "2026/12/10";
    if ((await localParts()).ymd > endsOn) return `The watch ended on ${endsOn}; nothing more to check.`;
    const state = await loadState<{ done?: boolean }>();
    if (state?.done) return "Already told the person about the answer; nothing more to do.";
    const answer = await emailSearch(`from:${from} after:${sentOn}`, 5);
    const bounce = await emailSearch(`from:mailer-daemon after:${sentOn} "${from}"`, 3);
    if (answer.problems.length && !answer.messages.length) throw new Error(`couldn't search email: ${answer.problems[0]}`);
    if (bounce.messages.length) {
      await notify("Your email bounced", `The email to ${from} didn't arrive: "${bounce.messages[0].subject}". Check the address.`);
      await saveState({ done: true });
      return `Found a bounce for ${from}; told the person.`;
    }
    if (!answer.messages.length) return `No answer from ${from} yet; still watching until ${endsOn}.`;
    const first = answer.messages[answer.messages.length - 1];
    await notify(`${from} answered`, `"${first.subject}": ${first.text.slice(0, 200)}`);
    await saveState({ done: true });
    return `${from} answered; told the person.`;
  },
};

/** Messages from chosen people that have waited too long for an answer: one nudge per conversation, and a task. */
const waitingOnYou: Example = {
  id: "waiting-on-you",
  title: "Nudge about messages waiting too long",
  fits: /\b(waiting|unanswered|unread|hours?|nudge|follow[- ]?up|priority|important people|people)\b/i,
  run: async ({ messages, loadState, saveState, notify, suggestTask }) => {
    const people = ["Alex Example", "Sam Sample"];
    const waitHours = 6;
    const list = await messages({ needsReply: true, sinceHours: 72 });
    const old = Date.now() - waitHours * 3600_000;
    const nudged = (await loadState<string[]>()) ?? [];
    const waiting = list.filter((m) => people.some((p) => m.sender.toLowerCase().includes(p.toLowerCase())) && Date.parse(m.at) < old && !nudged.includes(m.id));
    if (!waiting.length) return `No message from ${people.join(" or ")} has waited more than ${waitHours} hours.`;
    for (const m of waiting.slice(0, 3)) await suggestTask(`Answer ${m.sender}`, `Their ${m.service} message has waited more than ${waitHours} hours.`);
    await notify(waiting.length === 1 ? `${waiting[0].sender} is waiting` : `${waiting.length} people are waiting`, waiting.slice(0, 3).map((m) => `${m.sender} (${m.service}): ${m.text.slice(0, 80)}`).join("\n"));
    await saveState([...nudged, ...waiting.map((m) => m.id)].slice(-100));
    return `Nudged about ${waiting.length} waiting message${waiting.length === 1 ? "" : "s"} and suggested answering.`;
  },
};

/** A security notice (a breach, a key to rotate, a new sign-in) gets one alert and a "check it" task, never twice. */
const securityNotice: Example = {
  id: "security-notice",
  title: "Flag security notices once",
  fits: /\b(security|breach|leak|compromised|rotate|rotation|sign[- ]in|login|suspicious|keys?|password)\b/i,
  run: async ({ emailSearch, loadState, saveState, notify, suggestTask }) => {
    const found = await emailSearch('newer_than:3d ("data breach" OR "security incident" OR "rotate your" OR "new sign-in" OR "suspicious activity" OR "compromised")', 10);
    if (!found.messages.length && found.problems.length) throw new Error(`couldn't search email: ${found.problems[0]}`);
    const seen = (await loadState<string[]>()) ?? [];
    const fresh = found.messages.filter((e) => !seen.includes(e.id));
    if (!fresh.length) return `No new security notices (${found.messages.length} already seen).`;
    for (const e of fresh.slice(0, 3)) await suggestTask(`Check security notice: ${e.subject.slice(0, 60)}`, `From ${e.from}. Rotate any key or password it names, using the service's own site.`);
    await notify("Security notice", fresh.slice(0, 3).map((e) => `${e.from}: ${e.subject}`).join("\n"));
    await saveState([...seen, ...fresh.map((e) => e.id)].slice(-100));
    return `Flagged ${fresh.length} new security notice${fresh.length === 1 ? "" : "s"}.`;
  },
};

/** An automation that failed (a scheduled script, a build, a release) is reported once; a failed release says "don't approve". */
const automationFailure: Example = {
  id: "automation-failure",
  title: "Report a failed automation once",
  fits: /\b(failed|failure|failures|broken|error|build|release|workflow|trigger|script|automation|run)\b/i,
  run: async ({ emailSearch, loadState, saveState, notify }) => {
    const found = await emailSearch('newer_than:2d ("run failed" OR "summary of failures" OR "workflow failed" OR "build failed" OR "job failed")', 10);
    if (!found.messages.length && found.problems.length) throw new Error(`couldn't search email: ${found.problems[0]}`);
    const seen = (await loadState<string[]>()) ?? [];
    const fresh = found.messages.filter((e) => !seen.includes(e.id));
    if (!fresh.length) return "No new automation failures.";
    const release = fresh.some((e) => /\b(release|sign|signing|deploy)\b/i.test(e.subject));
    await notify(release ? "Release failed: don't approve it yet" : "An automation failed", fresh.slice(0, 3).map((e) => e.subject).join("\n") + (release ? "\nWait until it's fixed before approving." : ""));
    await saveState([...seen, ...fresh.map((e) => e.id)].slice(-100));
    return `Reported ${fresh.length} failure${fresh.length === 1 ? "" : "s"}${release ? " (one is a release: told not to approve yet)" : ""}.`;
  },
};

/** A missed call: say who, whether they also messaged, and suggest calling back. Once per call. */
const missedCall: Example = {
  id: "missed-call",
  title: "Follow up a missed call",
  fits: /\b(missed|call|calls|calling|rang|phone|ring|voicemail|call back|callback)\b/i,
  run: async ({ phoneNotifications, messages, loadState, saveState, notify, suggestTask }) => {
    const notes = await phoneNotifications(6);
    const calls = notes.filter((n) => /missed call/i.test(`${n.title} ${n.text}`));
    const seen = (await loadState<string[]>()) ?? [];
    const fresh = calls.filter((c) => !seen.includes(c.id));
    if (!fresh.length) return `No new missed calls in the last 6 hours (${calls.length} already handled).`;
    const recent = await messages({ sinceHours: 24 });
    const lines: string[] = [];
    for (const c of fresh.slice(0, 3)) {
      // The caller's name is usually the title ("Alex Example") or after "from" in the text.
      const who = (c.text.match(/missed call from\s+(.+)/i)?.[1] ?? c.title.replace(/missed call/i, "")).trim() || "Someone";
      const said = recent.find((m) => m.sender.toLowerCase().includes(who.toLowerCase()));
      lines.push(said ? `${who} called and messaged (${said.service}): ${said.text.slice(0, 80)}` : `${who} called`);
      await suggestTask(`Call back ${who}`, said ? `Missed call; they also sent a ${said.service} message.` : "Missed call.");
    }
    await notify(fresh.length === 1 ? "Missed call" : `${fresh.length} missed calls`, lines.join("\n"));
    await saveState([...seen, ...fresh.map((c) => c.id)].slice(-100));
    return `Followed up ${fresh.length} missed call${fresh.length === 1 ? "" : "s"}.`;
  },
};

/** Compare a view-only timetable with the main calendar: list what's missing, never change either one. */
const timetableCheck: Example = {
  id: "timetable-check",
  title: "Check the timetable against the calendar",
  fits: /\b(timetable|school|classes|periods?|compare|missing|differences?|out of date|matches?|sync)\b/i,
  run: async ({ calendarEvents, localParts, notify }) => {
    const { ymd, wd } = await localParts();
    if (wd === 0 || wd === 6) return "Weekend: no timetable to check.";
    const from = new Date(`${ymd}T00:00:00`).toISOString();
    const to = new Date(`${ymd}T23:59:00`).toISOString();
    const source = await calendarEvents(from, to, "Timetable");
    if (source.problems.length && !source.events.length) throw new Error(`couldn't read the timetable: ${source.problems[0]}`);
    const all = await calendarEvents(from, to);
    const mine = all.events.filter((e) => !/timetable/i.test(e.calendar));
    const at = (iso: string) => new Date(iso).getTime();
    const missing = source.events.filter((t) => !t.allDay && !mine.some((m) => Math.abs(at(m.start) - at(t.start)) < 60_000 && m.title.trim().toLowerCase() === t.title.trim().toLowerCase()));
    if (!source.events.length) return "No classes on the timetable today.";
    if (!missing.length) return `All ${source.events.length} timetable entries are on the calendar today.`;
    const hm = (iso: string) => new Date(iso).toTimeString().slice(0, 5);
    await notify("Timetable and calendar differ", missing.slice(0, 5).map((t) => `${hm(t.start)} ${t.title}`).join("\n") + "\nThese are on the timetable but not your calendar. Nothing was changed.");
    return `${missing.length} of ${source.events.length} timetable entries aren't on the calendar today; told the person (changed nothing).`;
  },
};

/** The facts for a day in one note: events, to-dos and bills due, and the weather. Lists them as they are; no advice. */
const daySummary: Example = {
  id: "day-summary",
  title: "Sum up a day: calendar, to-dos, bills and weather",
  fits: /\b(summary|summari[sz]e|tomorrow|my day|agenda|to-?dos?|tasks?|calendar|weather)\b/i,
  run: async ({ localParts, calendarEvents, tasks, bills, forecast, notify }) => {
    const { ymd } = await localParts();
    // The next calendar date, worked out on the date itself so daylight saving can't skip or repeat a day.
    const day = new Date(Date.parse(`${ymd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const cal = await calendarEvents(new Date(`${day}T00:00:00`).toISOString(), new Date(`${day}T23:59:00`).toISOString());
    if (cal.problems.length && !cal.events.length) throw new Error(`couldn't read the calendar: ${cal.problems[0]}`);
    const events = cal.events.slice().sort((a, b) => (a.allDay ? 0 : Date.parse(a.start)) - (b.allDay ? 0 : Date.parse(b.start)));
    const times: string[] = [];
    for (const e of events.slice(0, 6)) times.push(e.allDay ? e.title : `${(await localParts(e.start)).hm} ${e.title}`);
    const due: string[] = [];
    for (const t of await tasks()) if (t.due && t.group !== "suggested" && (await localParts(t.due)).ymd <= day) due.push(t.title);
    const owing = (await bills(1)).bills;
    const cents = owing.reduce((sum, b) => sum + b.amountCents, 0);
    const w = await forecast("tomorrow");
    const lines = [
      events.length ? `Calendar (${events.length}): ${times.join(", ")}` : "Calendar: nothing on",
      due.length ? `To do (${due.length}): ${due.slice(0, 5).join(", ")}` : "To do: nothing due",
      owing.length ? `Bills due: ${owing.map((b) => b.title).join(", ")}, $${(cents / 100).toFixed(2)} in all` : "",
      `Weather: ${w.summary ? `${w.summary}, ` : ""}${Math.round(w.min)} to ${Math.round(w.max)}°C${w.rainChance === null ? "" : `, ${Math.round(w.rainChance)}% chance of rain`}`,
      cal.problems.length ? `(One calendar couldn't be read: ${cal.problems[0]})` : "",
    ].filter(Boolean);
    await notify("Tomorrow", lines.join("\n"));
    return `Sent tomorrow's summary: ${events.length} event${events.length === 1 ? "" : "s"}, ${due.length} to do, ${owing.length} bill${owing.length === 1 ? "" : "s"}.`;
  },
};

/** Bills coming up, with the total. Whole cents all the way, and each bill is mentioned once. */
const billsAhead: Example = {
  id: "bills-ahead",
  title: "List the bills coming up and the total",
  fits: /\b(bills?|due|payday|owing|owe|money|pay)\b/i,
  run: async ({ bills, loadState, saveState, notify }) => {
    const { bills: due } = await bills(7);
    const told = (await loadState<string[]>()) ?? [];
    const key = (b: { title: string; dueDate: string }) => `${b.title}|${b.dueDate}`;
    const fresh = due.filter((b) => !told.includes(key(b)));
    // Only bills still unpaid are remembered, so the saved state stays small.
    await saveState(due.map(key).slice(0, 40));
    if (!fresh.length) return due.length ? `No new bills in the next 7 days (${due.length} already mentioned).` : "No bills due in the next 7 days.";
    const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
    const total = fresh.reduce((sum, b) => sum + b.amountCents, 0);
    await notify(`Bills due: ${dollars(total)}`, fresh.slice(0, 6).map((b) => `${b.dueDate} ${b.title} ${dollars(b.amountCents)}`).join("\n"));
    return `Told the person about ${fresh.length} bill${fresh.length === 1 ? "" : "s"}, ${dollars(total)} in all.`;
  },
};

export const EXAMPLES: Example[] = [pageWatch, billsAhead, daySummary, thresholdAlert, calendarCheck, conditionalReminder, fileDigest, deadlineWatch, replyWatch, waitingOnYou, securityNotice, automationFailure, missedCall, timetableCheck];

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
