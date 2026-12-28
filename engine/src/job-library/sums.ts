import type { Field, How } from "./types.ts";
import { cents, column, dayNumber, dollars, JobInputError, lines, need, num, table, tidy } from "./read.ts";

/** Jobs worked out here in plain code. Money is added up in whole cents. */
const sum = (fields: Field[], run: Extract<How, { kind: "sum" }>["run"]): How => ({ kind: "sum", fields, run });
const n = (id: string, label: string, value?: string): Field => ({ id, label, type: "number", ...(value ? { value } : {}) });
const long = (id: string, label: string): Field => ({ id, label, type: "long" });
const date = (id: string, label: string): Field => ({ id, label, type: "date" });
const pick = (id: string, label: string, choices: string[]): Field => ({ id, label, type: "choice", choices, value: choices[0] });
const plural = (x: number, w: string) => `${tidy(x)} ${w}${x === 1 ? "" : "s"}`;

/** + - * / and brackets, "x% of y" and "x% off y". Never runs code. */
export function calculate(text: string): number {
  const pc = text.toLowerCase().replace(/[$,]/g, "").trim().match(/^(\d*\.?\d+)\s*%\s*(of|off)\s*(\d*\.?\d+)$/);
  if (pc) return pc[2] === "of" ? (+pc[1] / 100) * +pc[3] : +pc[3] * (1 - +pc[1] / 100);
  const s = text.replace(/[$,\s]/g, "").replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-");
  const no = (): never => { throw new JobInputError('Type a sum like "12.5 * (3 + 4)" or "15% of 80".'); };
  if (!s || s.length > 200 || /[^\d.+\-*/()]/.test(s)) return no();
  let i = 0;
  const atom = (): number => {
    if (s[i] === "-") { i++; return -atom(); }
    if (s[i] === "(") { i++; const v = add(); if (s[i++] !== ")") no(); return v; }
    const m = s.slice(i).match(/^\d*\.?\d+/);
    if (!m) return no();
    i += m[0].length;
    return Number(m[0]);
  };
  const mul = (): number => {
    let v = atom();
    while (s[i] === "*" || s[i] === "/") {
      const op = s[i++], r = atom();
      if (op === "/" && r === 0) throw new JobInputError("A number can't be divided by zero.");
      v = op === "*" ? v * r : v / r;
    }
    return v;
  };
  const add = (): number => { let v = mul(); while (s[i] === "+" || s[i] === "-") v = s[i++] === "+" ? v + mul() : v - mul(); return v; };
  const v = add();
  return i === s.length ? v : no();
}

/** Australian metric cups and spoons. Grams depend on the food, so only listed foods convert between weight and volume. */
const ML: Record<string, number> = { "teaspoons": 5, "tablespoons": 20, "cups": 250, "millilitres": 1, "litres": 1000 };
const CUP_GRAMS: Record<string, number> = { "Water or milk": 250, "Plain flour": 150, "White sugar": 220, "Brown sugar (packed)": 200, "Butter": 250, "Rolled oats": 100, "White rice": 200 };

const AU: Record<string, string> = {
  color: "colour", favorite: "favourite", flavor: "flavour", neighbor: "neighbour", behavior: "behaviour", honor: "honour", labor: "labour", humor: "humour", center: "centre", theater: "theatre",
  liter: "litre", fiber: "fibre", gray: "grey", organize: "organise", realize: "realise", recognize: "recognise", apologize: "apologise", analyze: "analyse", organization: "organisation",
  traveled: "travelled", traveling: "travelling", canceled: "cancelled", canceling: "cancelling", modeling: "modelling", labeled: "labelled", jewelry: "jewellery", mom: "mum", catalog: "catalogue",
  dialog: "dialogue", defense: "defence", offense: "offence", pajamas: "pyjamas", aluminum: "aluminium", skeptical: "sceptical", fulfill: "fulfil", enrollment: "enrolment", plow: "plough",
};
export function australian(text: string): { text: string; changed: number } {
  let changed = 0;
  const out = text.replace(/[A-Za-z]+/g, (w) => {
    const low = w.toLowerCase();
    const end = AU[low] ? "" : low.endsWith("s") && AU[low.slice(0, -1)] ? "s" : low.endsWith("d") && low.endsWith("ed") && AU[low.slice(0, -1)] ? "d" : low.endsWith("ed") && AU[low.slice(0, -2)] ? "ed" : null;
    if (end === null) return w;
    const to = AU[end ? low.slice(0, -end.length) : low] + end;
    changed++;
    return w === w.toUpperCase() && w.length > 1 ? to.toUpperCase() : w[0] !== w[0].toLowerCase() ? to[0].toUpperCase() + to.slice(1) : to;
  });
  return { text: out, changed };
}

/** What a loan costs with equal monthly payments. */
export function loan(cents: number, yearlyPercent: number, months: number) {
  const r = yearlyPercent / 1200;
  const pay = Math.ceil(r ? (cents * r) / (1 - (1 + r) ** -months) : cents / months);
  // Pay it off month by month in whole cents, so the last payment is right.
  let left = cents, total = 0;
  for (let i = 0; i < months && left > 0; i++) {
    const owed = left + Math.round(left * r);
    const p = Math.min(pay, owed);
    total += p;
    left = owed - p;
  }
  return { pay, total, interest: total - cents };
}

const compareLines = (a: string, b: string) => {
  const A = lines(a), B = lines(b);
  const left = [...B];
  const gone = A.filter((l) => { const i = left.indexOf(l); if (i < 0) return true; left.splice(i, 1); return false; });
  if (!gone.length && !left.length) return "Both versions have the same lines.";
  return [gone.length ? `Only in the first:\n${gone.map((l) => `- ${l}`).join("\n")}` : "", left.length ? `Only in the second:\n${left.map((l) => `- ${l}`).join("\n")}` : ""].filter(Boolean).join("\n\n");
};
const PASTE = "Paste the table (from a CSV file or a spreadsheet)";
const csv = [long("table", PASTE), { id: "column", label: "Which column?" } as Field];
const overColumn = (f: (c: ReturnType<typeof column>, name: string) => string) => sum(csv, (v) => {
  const c = column(need(v, "table", PASTE), need(v, "column", "Which column?"));
  return f(c, c.head[c.at]) + (c.skipped ? `\n${plural(c.skipped, "row")} had no number there and ${c.skipped === 1 ? "was" : "were"} left out.` : "");
});
const PERIODS: Record<string, number> = { week: 52, fortnight: 26, month: 12, quarter: 4, year: 1 };
const perYear = (v: Record<string, string>) => PERIODS[v.every] ?? 12;

export const arithmetic = sum([{ id: "sum", label: 'The sum, like "3 * 12.50" or "15% of 80"' }], (v) => `${need(v, "sum", "The sum")} = ${tidy(calculate(v.sum), 6)}`);
export const kitchen = sum([n("amount", "How much?"), pick("from", "From", [...Object.keys(ML), "grams"]), pick("to", "To", ["millilitres", "grams", "cups", "tablespoons", "teaspoons", "litres"]), pick("food", "Of what? (only matters for grams)", Object.keys(CUP_GRAMS))], (v) => {
  const amount = num(v, "amount", "How much?");
  const perMl = (CUP_GRAMS[v.food] ?? 250) / 250;
  const ml = v.from === "grams" ? amount / perMl : amount * (ML[v.from] ?? 1);
  const out = v.to === "grams" ? ml * perMl : ml / (ML[v.to] ?? 1);
  const grams = v.from === "grams" || v.to === "grams";
  return `${tidy(amount)} ${v.from}${grams ? ` of ${v.food.toLowerCase()}` : ""} is about ${tidy(out)} ${v.to}.\nThis uses Australian measures: a 250 ml cup and a 20 ml tablespoon.`;
});
export const discount = sum([n("price", "Full price ($)"), n("off", "Percent off")], (v) => {
  const p = cents(v, "price", "Full price"), off = Math.round((p * num(v, "off", "Percent off", 0, 100)) / 100);
  return `You pay ${dollars(p - off)} and save ${dollars(off)}.`;
});
export const splitBill = sum([n("total", "Total ($)"), n("people", "How many people?", "2"), n("tip", "Tip, in percent", "0")], (v) => {
  const people = num(v, "people", "How many people?", 1, 200);
  if (!Number.isInteger(people)) throw new JobInputError("Enter a whole number of people.");
  const total = Math.round(cents(v, "total", "Total") * (1 + num(v, "tip", "Tip", 0, 100) / 100));
  const each = Math.floor(total / people), extra = total - each * people;
  return `The total is ${dollars(total)}. Each person pays ${dollars(each)}.${extra ? ` ${extra === 1 ? "One person pays" : `${extra} people pay`} 1 cent more, so it adds up.` : ""}`;
});
export const daysUntil = sum([date("date", "Which date?")], (v, now) => {
  const d = dayNumber(v, "date", "Which date?") - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000;
  if (!d) return "That's today.";
  const weeks = Math.floor(Math.abs(d) / 7), rest = Math.abs(d) % 7;
  return `${d > 0 ? `${plural(d, "day")} to go` : `That was ${plural(-d, "day")} ago`}${weeks ? ` (${plural(weeks, "week")}${rest ? ` and ${plural(rest, "day")}` : ""})` : ""}.`;
});
export const ageOn = sum([date("born", "Date of birth"), date("on", "On which date?")], (v) => {
  if (dayNumber(v, "on", "On which date?") < dayNumber(v, "born", "Date of birth")) throw new JobInputError("The second date is before the date of birth.");
  const [y, m, d] = v.born.split("-").map(Number), [Y, M, D] = v.on.split("-").map(Number);
  return `They'll be ${plural(Y - y - (M < m || (M === m && D < d) ? 1 : 0), "year")} old on that date.`;
});
export const area = sum([n("length", "Length in metres"), n("width", "Width in metres"), pick("what", "What for?", ["Paint", "Turf", "Tiles"]), n("coats", "Coats of paint", "2")], (v) => {
  const m2 = num(v, "length", "Length", 0, 10_000) * num(v, "width", "Width", 0, 10_000);
  if (v.what === "Paint") return `${tidy(m2)} m². For ${plural(num(v, "coats", "Coats", 1, 10), "coat")} you need about ${tidy(Math.ceil((m2 * Number(v.coats)) / 1.4) / 10, 1)} litres.\nThis allows 14 m² a litre. Check the tin, because paints differ.`;
  return `${tidy(m2)} m². Buy about ${tidy(m2 * 1.1)} m² of ${v.what.toLowerCase()}, which allows 10% for cuts and breakages.`;
});
export const fuel = sum([n("km", "Distance in km"), n("use", "Litres used per 100 km", "8"), n("price", "Price per litre ($)")], (v) => {
  const l = (num(v, "km", "Distance", 0, 100_000) * num(v, "use", "Litres per 100 km", 0, 100)) / 100;
  return `About ${tidy(l, 1)} litres, costing ${dollars(l * num(v, "price", "Price per litre", 0, 100) * 100)}.`;
});
export const unitPrice = sum([n("p1", "First pack: price ($)"), n("s1", "First pack: size"), n("p2", "Second pack: price ($)"), n("s2", "Second pack: size, in the same unit")], (v) => {
  const a = cents(v, "p1", "First price") / num(v, "s1", "First size", 0.0001), b = cents(v, "p2", "Second price") / num(v, "s2", "Second size", 0.0001);
  if (Math.abs(a - b) < 1e-9) return "Both cost the same for each unit.";
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return `The ${a < b ? "first" : "second"} pack is better value: ${tidy((1 - lo / hi) * 100, 1)}% cheaper for each unit (${dollars(lo * 100)} against ${dollars(hi * 100)} per 100 units).`;
});
export const scaleRecipe = sum([n("from", "The recipe feeds"), n("to", "You want to feed"), long("list", "Ingredients, one on each line")], (v) => {
  const k = num(v, "to", "You want to feed", 0.1, 1000) / num(v, "from", "The recipe feeds", 0.1, 1000);
  // Only the amount at the start of a line changes ("2 cups", "1 1/2 cups", "1/2 tsp"), never "180 degrees" later on.
  const out = lines(need(v, "list", "Ingredients")).map((l) => l.replace(/^(-?\s*)(?:(\d+)\s+)?(\d+)\/(\d+)|^(-?\s*)(\d*\.?\d+)/, (all, d1, whole, a, b, d2, x) => {
    if (b !== undefined && !+b) return all;
    return (d1 ?? d2 ?? "") + tidy((x !== undefined ? +x : +(whole ?? 0) + +a / +b) * k);
  }));
  return `${out.join("\n")}\n\nCooking time may change too, so check it as it cooks.`;
});
export const loanCost = sum([n("amount", "Amount borrowed ($)"), n("rate", "Interest rate a year (%)"), n("years", "Years")], (v) => {
  const months = Math.round(num(v, "years", "Years", 1 / 12, 50) * 12);
  const l = loan(cents(v, "amount", "Amount"), num(v, "rate", "Interest rate", 0, 100), months);
  return `About ${dollars(l.pay)} a month. In total you'd repay ${dollars(l.total)}, of which ${dollars(l.interest)} is interest.\nThis is an estimate without fees. Check the lender's own figures.`;
});
export const savingsInterest = sum([n("amount", "Starting amount ($)"), n("add", "Added each month ($)", "0"), n("rate", "Interest rate a year (%)"), n("years", "Years")], (v) => {
  const r = num(v, "rate", "Interest rate", 0, 100) / 1200, months = Math.round(num(v, "years", "Years", 1 / 12, 60) * 12), add = cents(v, "add", "Added each month");
  const start = cents(v, "amount", "Starting amount");
  let c = start;
  for (let i = 0; i < months; i++) c += Math.round(c * r) + add;
  return `You'd have about ${dollars(c)}. ${dollars(c - start - add * months)} of that is interest, before tax.`;
});
const COSTS = "Costs, one on each line, like: Rent 450";
const costLines = (text: string) => lines(text).map((l) => {
  const m = l.match(/^(.*?)[\s:]*\$?\s*(-?\d[\d,]*(?:\.\d+)?)\s*$/);
  if (!m) throw new JobInputError(`This line has no amount at the end: "${l.slice(0, 60)}"`);
  return { name: m[1].trim() || "Item", c: Math.round(Number(m[2].replace(/,/g, "")) * 100) };
});
export const budget = sum([n("pay", "Pay each time ($)"), long("costs", `${COSTS} (for the same period as your pay)`)], (v) => {
  const list = costLines(need(v, "costs", "Costs")), total = list.reduce((s, x) => s + x.c, 0), pay = cents(v, "pay", "Pay");
  return `${list.map((x) => `- ${x.name}: ${dollars(x.c)}`).join("\n")}\n\nCosts: ${dollars(total)}\n${total <= pay ? `Left over: ${dollars(pay - total)}` : `Short by: ${dollars(total - pay)}`}`;
});
export const afterRise = sum([n("pay", "Pay now ($)"), n("rise", "Rise (%)")], (v) => {
  const p = cents(v, "pay", "Pay now"), up = Math.round((p * num(v, "rise", "Rise", 0, 1000)) / 100);
  return `Your pay before tax would be ${dollars(p + up)}, which is ${dollars(up)} more.`;
});
const yearly = (what: string) => sum([n("cost", "Cost ($)"), pick("every", "How often?", ["month", "week", "fortnight", "quarter", "year"])], (v) => {
  const c = cents(v, "cost", "Cost");
  return `${what} costs ${dollars(c * perYear(v))} a year.`;
});
export const subscriptionYear = yearly("That subscription");
export const coffeeYear = sum([n("cost", "Cost each ($)"), n("days", "Days a week", "5"), n("weeks", "Weeks a year", "48")], (v) => {
  const c = Math.round(cents(v, "cost", "Cost each") * num(v, "days", "Days a week", 0, 7) * num(v, "weeks", "Weeks a year", 0, 53));
  return `That's ${dollars(c)} a year, or about ${dollars(c / 12)} a month.`;
});
export const myShare = sum([n("total", "Total ($)"), n("percent", "Your share (%)", "50")], (v) => `Your share is ${dollars((cents(v, "total", "Total") * num(v, "percent", "Your share", 0, 100)) / 100)}.`);
export const applianceCost = sum([n("watts", "Watts"), n("hours", "Hours used a day"), n("rate", "Electricity price (cents per kWh)")], (v) => {
  const day = (num(v, "watts", "Watts", 0, 100_000) / 1000) * num(v, "hours", "Hours", 0, 24) * num(v, "rate", "Price", 0, 1000);
  return `About ${dollars(day)} a day, or ${dollars(day * 365)} a year.`;
});
export const savingTime = sum([n("goal", "Goal ($)"), n("have", "Saved so far ($)", "0"), n("add", "Amount you'll save each time ($)"), pick("every", "How often?", ["fortnight", "week", "month"])], (v) => {
  const left = Math.max(0, cents(v, "goal", "Goal") - cents(v, "have", "Saved so far")), add = cents(v, "add", "Amount");
  if (!left) return "You already have enough.";
  if (!add) throw new JobInputError("Enter an amount above zero to save each time.");
  const times = Math.ceil(left / add), months = Math.ceil((times * 12) / perYear(v));
  return `${plural(times, v.every ?? "month")} to save the last ${dollars(left)}${v.every === "month" ? "" : `, which is about ${plural(months, "month")}`}.`;
});
export const afford = sum([n("price", "Price ($)"), n("have", "Money you have ($)"), long("costs", `Still to pay from it. ${COSTS}`)], (v) => {
  const list = v.costs?.trim() ? costLines(v.costs) : [], left = cents(v, "have", "Money you have") - list.reduce((s, x) => s + x.c, 0) - cents(v, "price", "Price");
  return left >= 0 ? `Yes, on these figures. You'd have ${dollars(left)} left.` : `Not on these figures. You'd be ${dollars(-left)} short.`;
});
export const payYearly = sum([n("month", "Price each month ($)"), n("year", "Price for a year ($)")], (v) => {
  const m = cents(v, "month", "Price each month") * 12, y = cents(v, "year", "Price for a year");
  return m === y ? `Both cost ${dollars(m)} a year.` : `Paying ${y < m ? "yearly" : "monthly"} is cheaper by ${dollars(Math.abs(m - y))} a year (${dollars(m)} monthly, ${dollars(y)} yearly).`;
});
export const rentOrBuy = sum([n("rent", "Rental price each time ($)"), n("times", "Times you'd use it"), n("buy", "Price to buy ($)"), n("sell", "What you could sell it for later ($)", "0")], (v) => {
  const rent = cents(v, "rent", "Rental price"), r = Math.round(rent * num(v, "times", "Times", 0, 100_000)), b = cents(v, "buy", "Price to buy") - cents(v, "sell", "Sale price");
  return `Renting costs ${dollars(r)} and buying costs ${dollars(b)}. ${r === b ? "They cost the same." : `${r < b ? "Renting" : "Buying"} is cheaper by ${dollars(Math.abs(r - b))}.`}${rent > 0 && b > 0 ? ` Buying pays off after ${plural(Math.ceil(b / rent), "use")}.` : ""}`;
});
export const receipts = sum([long("costs", "Receipts, one on each line, like: Bakery 12.40")], (v) => {
  const list = costLines(need(v, "costs", "Receipts"));
  return `${plural(list.length, "receipt")}, ${dollars(list.reduce((s, x) => s + x.c, 0))} in total.`;
});
export const australianSpelling = sum([long("text", "Text to change")], (v) => {
  const r = australian(need(v, "text", "Text to change"));
  return r.changed ? `${r.text}\n\n(${plural(r.changed, "word")} changed, from a list of common ones. Names and quotes may need changing back.)` : "I found none of the common American spellings I know. Main can check it more fully.";
});
export const listToTable = sum([long("list", "Your list, with commas between the parts and headings on the first line")], (v) => {
  const t = table(need(v, "list", "Your list")), row = (r: string[]) => `| ${t.head.map((_h, i) => (r[i] ?? "").replace(/\|/g, "/")).join(" | ")} |`;
  return [row(t.head), row(t.head.map(() => "---")), ...t.rows.map(row)].join("\n");
});
export const total = overColumn((c, name) => `Total of ${name}: ${tidy(c.found.reduce((s, x) => s + Math.round(x.n * 1e6), 0) / 1e6, 4)} (${plural(c.found.length, "row")}).`);
export const average = overColumn((c, name) => `Average of ${name}: ${tidy(c.found.reduce((s, x) => s + x.n, 0) / c.found.length, 4)} (${plural(c.found.length, "row")}).`);
export const extremes = overColumn((c, name) => {
  const by = [...c.found].sort((a, b) => a.n - b.n), show = (x: (typeof by)[number]) => `${tidy(x.n, 4)} (${x.row.join(", ")})`;
  return `Smallest ${name}: ${show(by[0])}\nBiggest ${name}: ${show(by[by.length - 1])}`;
});
export const unusual = overColumn((c, name) => {
  if (c.found.length < 5) throw new JobInputError("Paste at least 5 rows, so there's something to compare with.");
  const sizes = c.found.map((x) => Math.abs(x.n)).sort((a, b) => a - b), mid = sizes[Math.floor(sizes.length / 2)];
  const big = c.found.filter((x) => Math.abs(x.n) > mid * 3), seen = new Set<string>(), twice = c.found.filter((x) => { const k = x.row.join("|").toLowerCase(); if (seen.has(k)) return true; seen.add(k); return false; });
  if (!big.length && !twice.length) return "Nothing stands out: no repeated rows, and nothing more than 3 times the middle amount.";
  return [big.length ? `More than 3 times the middle ${name} (${tidy(mid)}):\n${big.map((x) => `- ${x.row.join(", ")}`).join("\n")}` : "", twice.length ? `The same row more than once:\n${twice.map((x) => `- ${x.row.join(", ")}`).join("\n")}` : ""].filter(Boolean).join("\n\n");
});
const amountIn = (l: string) => Number((l.match(/-?\d[\d,]*(?:\.\d+)?/)?.[0] ?? "").replace(/,/g, "") || NaN);
/** 2026-12-05, 5/12/2026 (day first) as a number to sort by. */
const dateIn = (l: string) => {
  const iso = l.match(/\b(\d{4})-(\d{2})-(\d{2})\b/), au = l.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  return iso ? +`${iso[1]}${iso[2]}${iso[3]}` : au ? +`${au[3]}${au[2].padStart(2, "0")}${au[1].padStart(2, "0")}` : NaN;
};
export const sortList = sum([long("list", "Your list, one on each line"), pick("by", "Sort by", ["Name, A to Z", "Size, smallest first", "Size, biggest first", "Date, earliest first"])], (v) => {
  const key = v.by?.startsWith("Date") ? dateIn : v.by?.startsWith("Size") ? amountIn : null, dir = v.by?.includes("biggest") ? -1 : 1;
  const all = lines(need(v, "list", "Your list"));
  if (!key) return all.sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0)).join("\n");
  const ok = all.filter((l) => Number.isFinite(key(l))), rest = all.filter((l) => !Number.isFinite(key(l)));
  if (!ok.length) throw new JobInputError(key === dateIn ? "I need dates like 5/12/2026 or 2026-12-05 in the lines." : "I need a number in each line to sort by size.");
  return [...ok.sort((a, b) => (key(a) - key(b)) * dir), ...(rest.length ? ["", `Without a ${key === dateIn ? "date" : "number"}:`, ...rest] : [])].join("\n");
});
export const removeRepeats = sum([long("list", "Your list, one on each line")], (v) => {
  const seen = new Set<string>(), all = lines(need(v, "list", "Your list")), out = all.filter((l) => { const k = l.toLowerCase(); return seen.has(k) ? false : (seen.add(k), true); });
  return `${out.join("\n")}\n\n(${plural(all.length - out.length, "repeat")} removed.)`;
});
export const findInText = sum([long("text", "The text"), { id: "word", label: "Find what?" }], (v) => {
  const want = need(v, "word", "Find what?").toLowerCase();
  const hits = need(v, "text", "The text").split(/\r?\n/).map((l, i) => [i + 1, l.trim()] as const).filter(([, l]) => l.toLowerCase().includes(want));
  return hits.length ? `Found on ${plural(hits.length, "line")}:\n${hits.slice(0, 40).map(([i, l]) => `- Line ${i}: ${l.slice(0, 200)}`).join("\n")}${hits.length > 40 ? `\n… and ${hits.length - 40} more` : ""}` : "It isn't in that text.";
});
export const compareTexts = sum([long("a", "First version"), long("b", "Second version")], (v) => compareLines(need(v, "a", "First version"), need(v, "b", "Second version")));
