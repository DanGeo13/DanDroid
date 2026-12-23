/**
 * Written text → the words a person in Australia would say, before any voice sees it.
 * Voices guess at "$3.50/kg", "5/1", "9:05am" or "2.5km" and often guess wrong ("dollar three point five zero"), so
 * nothing is left to guess: prices, dates, times, amounts, phone numbers and shorthand are written out in full.
 * Plain code, spoken text only; what's on the screen never changes.
 */
const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "  twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const MONTHS = "January February March April May June July August September October November December".split(" ");
const MON = "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";
const monthOf = (m: string) => MONTHS.find((x) => x.toLowerCase().startsWith(m.slice(0, 3).toLowerCase()))!;

/** 1299 → "one thousand two hundred and ninety-nine". */
export function numberWords(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` and ${numberWords(n % 100)}` : ""}`;
  for (const [size, name] of [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]] as const) {
    if (n < size) continue;
    const rest = n % size;
    return `${numberWords(Math.floor(n / size))} ${name}${rest ? (rest < 100 ? " and " : " ") + numberWords(rest) : ""}`;
  }
  return String(n);
}
const digits = (s: string) => [...s].map((d) => ONES[Number(d)]).join(" ");
/** "1,299", "12.5", "007" → words. Long runs with no commas are numbers to read out, not amounts. */
export function amountWords(s: string): string {
  const t = s.replace(/,/g, "");
  const [whole, part] = t.split(".");
  if (part === undefined && !s.includes(",") && (whole.length > 6 || (/^0\d/.test(whole)))) return digits(whole);
  return numberWords(Number(whole || 0)) + (part ? ` point ${digits(part)}` : "");
}
const IRREGULAR: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
export function ordinalWords(n: number): string {
  const w = numberWords(n);
  const [, head, last] = /^(.*?)([a-z]+)$/.exec(w)!;
  return head + (IRREGULAR[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`));
}
export function yearWords(y: number): string {
  if (y >= 2000 && y < 2010) return numberWords(y);
  const a = Math.floor(y / 100), b = y % 100;
  return `${numberWords(a)} ${b === 0 ? "hundred" : b < 10 ? `oh ${ONES[b]}` : numberWords(b)}`;
}
const dateWords = (d: number, m: number, y?: number) => `the ${ordinalWords(d)} of ${MONTHS[m - 1]}${y ? `, ${yearWords(y < 100 ? 2000 + y : y)}` : ""}`;
const realDate = (d: number, m: number) => d >= 1 && d <= 31 && m >= 1 && m <= 12;

const BIG: Record<string, string> = { k: "thousand", m: "million", mil: "million", b: "billion", bn: "billion", t: "trillion", thousand: "thousand", million: "million", billion: "billion", trillion: "trillion" };
const CURRENCY: Record<string, [string, string, string, string]> = {
  $: ["dollar", "dollars", "cent", "cents"], "£": ["pound", "pounds", "penny", "pence"], "€": ["euro", "euros", "cent", "cents"],
};
const COUNTRY: Record<string, string> = { A: "", AU: "", US: "US ", NZ: "New Zealand ", CA: "Canadian ", HK: "Hong Kong ", S: "Singapore " };
/** $1,299 / $3.50 / $0.99 / $1.2m, said the way a shop assistant would. */
export function moneyWords(sign: string, amount: string, big = "", country = ""): string {
  const [one, many, cent, cents] = CURRENCY[sign] ?? CURRENCY.$;
  const c = COUNTRY[country.toUpperCase()] ?? "";
  if (big) return `${amountWords(amount)} ${BIG[big.toLowerCase()]} ${c}${many}`;
  const [w, p = ""] = amount.replace(/,/g, "").split(".");
  const whole = Number(w || 0);
  if (p.length > 2) return `${amountWords(amount)} ${c}${many}`;
  const part = Number(p.padEnd(2, "0"));
  if (!whole && part) return `${numberWords(part)} ${part === 1 ? cent : cents}`;
  const d = `${numberWords(whole)} ${c}${whole === 1 ? one : many}`;
  // "three dollars fifty", but "three dollars and five cents", and cents are said for big amounts.
  return !part ? d : part < 10 || whole >= 100 ? `${d} and ${numberWords(part)} ${part === 1 ? cent : cents}` : `${d} ${numberWords(part)}`;
}

const UNITS: Record<string, [string, string]> = {
  kg: ["kilo", "kilos"], g: ["gram", "grams"], mg: ["milligram", "milligrams"], t: ["tonne", "tonnes"],
  km: ["kilometre", "kilometres"], m: ["metre", "metres"], cm: ["centimetre", "centimetres"], mm: ["millimetre", "millimetres"],
  "km/h": ["kilometre an hour", "kilometres an hour"], kph: ["kilometre an hour", "kilometres an hour"], kmh: ["kilometre an hour", "kilometres an hour"],
  l: ["litre", "litres"], ml: ["mil", "mils"], "m²": ["square metre", "square metres"], m2: ["square metre", "square metres"], sqm: ["square metre", "square metres"], "m³": ["cubic metre", "cubic metres"],
  ha: ["hectare", "hectares"], kwh: ["kilowatt hour", "kilowatt hours"], kw: ["kilowatt", "kilowatts"], w: ["watt", "watts"], v: ["volt", "volts"], mah: ["milliamp hour", "milliamp hours"],
  gb: ["gig", "gigs"], mb: ["megabyte", "megabytes"], tb: ["terabyte", "terabytes"], kb: ["kilobyte", "kilobytes"], mbps: ["megabit a second", "megabits a second"], hz: ["hertz", "hertz"], ghz: ["gigahertz", "gigahertz"],
  kj: ["kilojoule", "kilojoules"], cal: ["calorie", "calories"], kcal: ["calorie", "calories"], "\"": ["inch", "inches"], ft: ["foot", "feet"], lb: ["pound", "pounds"], lbs: ["pound", "pounds"], oz: ["ounce", "ounces"], mi: ["mile", "miles"],
  hr: ["hour", "hours"], hrs: ["hour", "hours"], h: ["hour", "hours"], min: ["minute", "minutes"], mins: ["minute", "minutes"], sec: ["second", "seconds"], secs: ["second", "seconds"], s: ["second", "seconds"], ms: ["millisecond", "milliseconds"],
  pkt: ["packet", "packets"], pk: ["pack", "packs"], doz: ["dozen", "dozen"], tbsp: ["tablespoon", "tablespoons"], tsp: ["teaspoon", "teaspoons"], "°c": ["degree", "degrees"], "°": ["degree", "degrees"], "°f": ["degree Fahrenheit", "degrees Fahrenheit"],
};
const PER: Record<string, string> = { ...Object.fromEntries(Object.entries(UNITS).map(([k, v]) => [k, v[0]])), each: "each", ea: "each", day: "day", wk: "week", week: "week", fortnight: "fortnight", mo: "month", mth: "month", month: "month", qtr: "quarter", quarter: "quarter", yr: "year", year: "year", pa: "year", night: "night", hour: "hour", minute: "minute", person: "person", pp: "person", head: "head", unit: "unit", item: "item", litre: "litre", kilo: "kilo", metre: "metre", km: "kilometre", user: "user", pack: "pack", serve: "serve", term: "term", student: "student" };
const a = (w: string) => (/^(?:hour|[aeio]|m?illi?amp)/.test(w) && !/^(?:one|eu)/.test(w) ? `an ${w}` : `a ${w}`);
/** "/kg" → "a kilo"; "/100g" → "per hundred grams". */
function perWords(n: string | undefined, unit: string): string {
  const u = unit.toLowerCase();
  if (n) return `per ${n === "100" ? "hundred" : amountWords(n)} ${UNITS[u]?.[1] ?? PER[u] ?? unit}`;
  return PER[u] === "each" ? "each" : a(PER[u] ?? unit);
}
const keys = (o: object) => Object.keys(o).sort((x, y) => y.length - x.length).map((k) => k.replace(/[/$]/g, "\\$&")).join("|");
const PER_RE = keys(PER);

const NUM = "\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?|\\.\\d+";
const BIGS = "(?:\\s?(k|m|mil|b|bn|t)(?![A-Za-z0-9/])|\\s(thousand|million|billion|trillion)\\b)?";
const PRICE = `(?:\\b(AU|US|NZ|CA|HK|A|S))?([$£€])\\s?(${NUM})${BIGS}`;
const TO = "\\s?(?:-|\\u2013|\\u2014|\\bto\\b)\\s?";

function clock(h: number, m: number, ap?: string): string {
  // 15:30 is said "three thirty pm".
  let half = ap ? (/^p/i.test(ap) ? "p.m." : "a.m.") : "";
  if (!ap && (h > 12 || h === 0)) half = h >= 12 ? "p.m." : "a.m.";
  const hour = numberWords(h % 12 || 12);
  if (!m) return half ? `${hour} ${half}` : `${hour} o'clock`;
  return `${hour} ${m < 10 ? `oh ${ONES[m]}` : numberWords(m)}${half ? ` ${half}` : ""}`;
}
const groups = (s: string) => s.trim().replace(/[()+]/g, "").split(/[\s-]+/).filter(Boolean).map(digits).join(", ");

/** Emoji and picture symbols: some voices read their names out. */
const PICTURES = /[\u2190-\u21FF\u2300-\u23FF\u2460-\u24FF\u2500-\u27BF\u2900-\u297F\u2B00-\u2BFF\uFE00-\uFE0F\u200D\u20E3]|[\uD83C-\uD83E][\uDC00-\uDFFF]/g;

export function spokenWords(input: string): string {
  let t = input;
  const r = (re: RegExp, by: (...m: any[]) => string) => void (t = t.replace(re, by));

  t = t.replace(/\s*(?:\u2192|\u21D2|->|=>)\s*/g, ", then ").replace(PICTURES, " ").replace(/[\u00A0\u2007\u202F\u2009\u200A]/g, " ").replace(/\u2212/g, "-");
  // "3. Open the app" → "Three. Open the app".
  r(/^\s*(\d{1,2})[.)]\s+(?=\S)/, (_m, n) => `${numberWords(Number(n)).replace(/^./, (c) => c.toUpperCase())}. `);

  // ---- Phone numbers and web addresses, before anything reads them as amounts ----
  r(/(^|[\s(:])((?:\+61\s?|0)4\d{2}[\s-]?\d{3}[\s-]?\d{3}|\(?0[2378]\)?[\s-]?\d{4}[\s-]?\d{4}|\+61\s?[2378][\s-]?\d{4}[\s-]?\d{4}|1[38]00[\s-]?\d{3}[\s-]?\d{3}|13\s\d{2}\s\d{2})(?!\d)/g, (_m, pre, n: string) => {
    const plain = n.replace(/\D/g, "");
    const spaced = /[\s-]/.test(n.replace(/^\+61\s?/, "").trim()) ? n : plain.replace(/^(\d{4})(\d{3})(\d{3})$/, "$1 $2 $3");
    return `${pre}${/^\+/.test(n) ? "plus " : ""}${groups(spaced)}`;
  });
  r(/\b(?:triple zero|000)\b(?![\d,.])/g, (m) => (m === "000" ? "triple zero" : m));
  r(/\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g, (_m, u: string, d: string) => `${u.replace(/\./g, " dot ").replace(/[_-]/g, " ")} at ${d.replace(/\./g, " dot ")}`);
  r(/\b(?:www\.)?([A-Za-z0-9-]+)((?:\.(?:com|net|org|gov|edu|au|io|nz|uk))+)\b(?:\/\S*)?/g, (_m, n: string, d: string) => `${n}${d.replace(/\./g, " dot ")}`);

  // ---- Money ----
  // "$5–$10", "$5-10", "$1-2m": the first amount takes the second one's size.
  r(new RegExp(`${PRICE}${TO}(?:AU|US|NZ|A)?[$£€]?(${NUM})${BIGS}`, "g"), (_m, c, sign, n1, b1, b2, n2, b3, b4) => {
    const big1 = b1 || b2, big2 = b3 || b4;
    // Same size and whole amounts: "five to ten dollars".
    if (big1 === big2 && !/\./.test(n1) && !/\./.test(n2)) return `${amountWords(n1)} to ${moneyWords(sign, n2, big2, c)}`;
    if (!big1 && big2 && !/,/.test(n1) && Number(n1) < 1000) return `${amountWords(n1)} to ${moneyWords(sign, n2, big2, c)}`;
    return `${moneyWords(sign, n1, big1, c)} to ${moneyWords(sign, n2, big2, c)}`;
  });
  r(new RegExp(`(^|[\\s(])-\\s?(?=(?:AU|US|NZ|A)?[$£€]\\s?\\d)`, "g"), (_m, p) => `${p}minus `);
  r(new RegExp(PRICE, "g"), (_m, c, sign, n, b1, b2) => moneyWords(sign, n, b1 || b2, c));
  r(new RegExp(`\\b(AUD|USD|NZD|GBP|EUR)\\s?(${NUM})\\b|\\b(${NUM})\\s?(AUD|USD|NZD|GBP|EUR)\\b`, "g"), (_m, c1, n1, n2, c2) => {
    const c = c1 || c2;
    return moneyWords(c === "GBP" ? "£" : c === "EUR" ? "€" : "$", n1 || n2, "", /D$/.test(c) ? c.slice(0, 2) : "");
  });
  // "dollars twenty AUD": the country was already said.
  t = t.replace(/(dollars?(?: [a-z-]+)?) AUD\b/g, "$1");
  r(/(^|[\s(])(\d{1,2})c\b(?=$|[\s.,;:!?)/])/g, (_m, p, n) => `${p}${numberWords(Number(n))} ${Number(n) === 1 ? "cent" : "cents"}`);
  // "dollars fifty/kg", "cents per 100g", "dollars p/w".
  const AFTER = "(per [a-z]+ grams|dollars?|pounds?|euros?|cents?|million|thousand|billion|(?:dollars?|pounds?|euros?) [a-z-]+)";
  r(new RegExp(`${AFTER}\\s?(?:/|\\bper\\s|\\ba\\s)\\s?(\\d+)?\\s?(${PER_RE})(?![A-Za-z0-9])`, "gi"), (_m, w, n, u) => `${w} ${perWords(n, u)}`);
  r(new RegExp(`${AFTER}\\s?(ea|each|pp|pa|p\\.a\\.|pw|p/w|pcm)(?![A-Za-z])`, "gi"), (_m, w, u: string) => `${w} ${/^ea/i.test(u) ? "each" : /^pp$/i.test(u) ? "a person" : /^p\/?w$/i.test(u) ? "a week" : /^pcm$/i.test(u) ? "a month" : "a year"}`);
  r(new RegExp(`${AFTER}\\+`, "g"), (_m, w) => `${w} or more`);
  // "three dollars fifty off" is clear; "x 2" after a price is "times two".
  r(/\b(dollars?|cents?)\s?[x\u00D7]\s?(\d+)\b/g, (_m, w, n) => `${w} times ${amountWords(n)}`);

  // ---- Dates (day first) ----
  const year = "(?:,?\\s+((?:19|20)\\d{2}))?";
  r(/\b((?:19|20)\d{2})-(\d{2})-(\d{2})\b(?:T\S+)?/g, (m, y, mo, d) => (realDate(+d, +mo) ? dateWords(+d, +mo, +y) : m));
  r(/\b(\d{1,2})[/.](\d{1,2})[/.]((?:19|20)?\d{2})\b/g, (m, d, mo, y) => (/\./.test(m) && y.length !== 4 ? m : realDate(+d, +mo) ? dateWords(+d, +mo, +y) : m));
  r(/\b(on|by|until|till|due|from|before|after|since|dated?|Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:rs(?:day)?)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)(,?\s+)(\d{1,2})\/(\d{1,2})(?![\d/])/gi, (m, w, sp, d, mo) => (realDate(+d, +mo) ? `${w}${sp}${dateWords(+d, +mo)}` : m));
  r(new RegExp(`\\b(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s?(?:-|\\u2013|to)\\s?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MON})\\b\\.?${year}`, "g"), (_m, d1, d2, mo, y) => `the ${ordinalWords(+d1)} to the ${ordinalWords(+d2)} of ${monthOf(mo)}${y ? `, ${yearWords(+y)}` : ""}`);
  r(new RegExp(`\\b(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MON})\\b(\\.(?=\\s+[a-z0-9]))?${year}`, "g"), (_m, d, mo, _dot, y) => `the ${ordinalWords(+d)} of ${monthOf(mo)}${y ? `, ${yearWords(+y)}` : ""}`);
  r(new RegExp(`\\b(${MON})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:%/]|\\s?(?:am|pm)\\b)${year}`, "g"), (_m, mo, d, y) => `the ${ordinalWords(+d)} of ${monthOf(mo)}${y ? `, ${yearWords(+y)}` : ""}`);
  r(new RegExp(`\\b(${MON})\\.?\\s+((?:19|20)\\d{2})\\b`, "g"), (_m, mo, y) => `${monthOf(mo)} ${yearWords(+y)}`);
  const DAYS: Record<string, string> = { mon: "Monday", tue: "Tuesday", tues: "Tuesday", wed: "Wednesday", thu: "Thursday", thur: "Thursday", thurs: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
  // "Sat" and "Sun" are also ordinary words: only with a date or time after them, or in a range.
  r(/\b(Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun)\.?\s?(?:-|\u2013)\s?(Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun)\b\.?/g, (_m, x: string, y: string) => `${DAYS[x.toLowerCase()]} to ${DAYS[y.toLowerCase()]}`);
  r(/\b(Mon|Tues?|Wed|Thurs?|Fri)\b\.?(?=[\s,:)]|$)/g, (_m, x: string) => DAYS[x.toLowerCase()]);
  r(/\b(Thu|Sat|Sun)\b\.?(?=,?\s+(?:the [a-z-]+ of |\d|at |from ))/g, (_m, x: string) => DAYS[x.toLowerCase()]);

  // ---- Times ----
  const ap = "([ap])\\.?m\\.?(?![A-Za-z])";
  r(new RegExp(`\\b(\\d{1,2})(?:[:.](\\d{2}))?\\s?(?:${ap})?${TO}(\\d{1,2})(?:[:.](\\d{2}))?\\s?${ap}`, "gi"), (m, h1, m1, a1, h2, m2, a2) => (+h1 > 23 || +h2 > 23 ? m : `${a1 ? clock(+h1, +(m1 ?? 0), a1) : clock(+h1, +(m1 ?? 0)).replace(/ o'clock$/, "")} to ${clock(+h2, +(m2 ?? 0), a2)}`));
  r(/\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\s?(?:-|\u2013)\s?([01]?\d|2[0-3]):([0-5]\d)\b(?!\s?[ap]\.?m)/gi, (_m, h1, m1, h2, m2) => `${clock(+h1, +m1)} to ${clock(+h2, +m2)}`);
  r(new RegExp(`\\b(\\d{1,2})(?:[:.](\\d{2}))?\\s?${ap}`, "gi"), (m, h, mi, x) => (+h > 23 || +(mi ?? 0) > 59 ? m : clock(+h, +(mi ?? 0), x)));
  r(/\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\b/g, (_m, h, mi) => clock(+h, +mi));

  // ---- Amounts with a unit, percentages, fractions ----
  r(new RegExp(`(^|[\\s(~<>])-(?=\\d)`, "g"), (_m, p) => `${p}minus `);
  r(/~\s?(?=\d|[a-z])/g, () => "about ");
  r(/\u2248\s?/g, () => "about ");
  r(new RegExp(`(${NUM})${TO}(${NUM})\\s?%`, "g"), (_m, x, y) => `${amountWords(x)} to ${amountWords(y)} percent`);
  r(new RegExp(`\\+\\s?(${NUM})\\s?%`, "g"), (_m, x) => `up ${amountWords(x)} percent`);
  r(new RegExp(`(${NUM})\\s?%`, "g"), (_m, x) => `${amountWords(x)} percent`);
  // Letters that are also words or sizes only count when they touch the number.
  const TIGHT = "g|t|m|l|w|v|s|h|\"|ms|mi|pk|ha";
  const LOOSE = keys(Object.fromEntries(Object.keys(UNITS).filter((k) => !TIGHT.split("|").includes(k)).map((k) => [k, 1])));
  // "five kilos", but "a five kilo bag".
  const THING = /^\s(?!(?:of|and|or|a|an|the|per|in|to|from|away|left|is|are|was|were|for|at|on|each|with|than|more|less|long|wide|high|deep|tall|thick|every|by|before|after|if|so|but|then|today|tomorrow|now|off|up|down|over|under|when|while|as|you|it|we|i|that|which|total|free|later|ago|early|late|apart|will|should|can)\b)[a-z]{3,}/;
  const unit = (n: string, u: string) => { const w = UNITS[u.toLowerCase()]; return w ? w[n === "1" ? 0 : 1] : u; };
  r(new RegExp(`(?<![\\d.,A-Za-z])(${NUM})${TO}(${NUM})(?:\\s?(${LOOSE})|(${TIGHT}))(?![A-Za-z0-9\u00B2\u00B3])`, "gi"), (_m, x, y, u1, u2) => `${amountWords(x)} to ${amountWords(y)} ${unit(y, u1 || u2)}`);
  r(new RegExp(`(?<![\\d.,A-Za-z])(${NUM})(?:\\s?(${LOOSE})|(${TIGHT}))(?:\\s?/\\s?(${PER_RE}))?(?![A-Za-z0-9\u00B2\u00B3])`, "gi"), (_m, n, u1, u2, per, at: number, all: string) => (`${amountWords(n)} ${unit(!per && !/^(?:ft|min|mins|sec|secs|hr|hrs|h|s|%)$/i.test(u1 || u2) && THING.test(all.slice(at + _m.length)) ? "1" : n, u1 || u2)}${per ? ` ${perWords(undefined, per)}` : ""}`));
  const FRACTION: Record<string, string> = { "1/2": "a half", "1/3": "a third", "2/3": "two thirds", "1/4": "a quarter", "3/4": "three quarters", "1/8": "an eighth", "\u00BD": "a half", "\u2153": "a third", "\u2154": "two thirds", "\u00BC": "a quarter", "\u00BE": "three quarters" };
  r(/\b24\/7\b/g, () => "twenty-four seven");
  r(/(\d+)?\s?([\u00BC-\u00BE\u2153\u2154])/g, (_m, n, f) => (n ? `${amountWords(n)} and ${FRACTION[f]}` : FRACTION[f]));
  r(/(?:\b(\d+)\s)?(?<![\d/])([1-3]\/[2348])(?![\d/])/g, (m, n, f) => (FRACTION[f] ? (n ? `${amountWords(n)} and ${FRACTION[f]}` : FRACTION[f]) : m));
  r(/\b(\d+(?:\.\d+)?)\/(5|10|20|50|100)\b(?!\/)/g, (_m, x, y) => `${amountWords(x)} out of ${amountWords(y)}`);

  // "two litres of milk", not "two litre milk".
  r(/\b([a-z-]+ (?:litre|kilo|gram|mil))s? (?=(?:full cream |skim |fresh |plain |brown |white |olive |orange |apple |beef |lamb |pork |chicken )?(?:milk|water|juice|cream|oil|petrol|diesel|paint|soup|yoghurt|flour|sugar|rice|pasta|mince|beef|lamb|pork|chicken|butter|cheese|potatoes|carrots|onions|apples|bananas|tomatoes)\b)/g, (m0, q) => (/(?:^|\s)(?:one|a) \S+$/.test(q) ? `${q} of ` : `${q}s of `));

  // Postcodes are read digit by digit.
  r(/\b(NSW|ACT|TAS|VIC|QLD|WA|SA|NT|New South Wales|Victoria|Queensland|Tasmania)\s(\d{4})\b/g, (_m, st, n) => `${st}, ${digits(n)}`);

  // ---- Everything else with a number in it ----
  r(/\bv(?=\d+\.\d)/g, () => "version ");
  r(/\b\d+(?:\.\d+){2,}\b/g, (m) => m.split(".").map((x: string) => numberWords(Number(x))).join(" point "));
  r(/\b(\d+)(?:st|nd|rd|th)\b/g, (_m, n) => ordinalWords(Number(n)));
  r(/#\s?(?=\d)/g, () => "number ");
  r(/\bNo\.\s?(?=\d)/g, () => "number ");
  r(/\b(\d+)\s?[x\u00D7]\s(?=(?:[a-z-]+ ){1,6}(?:dollars?|cents?)\b)/g, (_m, x) => `${amountWords(x)} times `);
  r(/\b(\d+)\s?[x\u00D7]\s?(\d+)\b/g, (_m, x, y) => `${amountWords(x)} by ${amountWords(y)}`);
  r(/\b(\d+)[x\u00D7](?=\s|$|[.,;)])/g, (_m, x) => `${amountWords(x)} times`);
  r(/(\d)\s?\u00D7\s?(?=[A-Za-z])/g, (_m, x) => `${x} `);
  r(/(\d)\s?([+=])\s?(?=[\d$])/g, (_m, x, s) => `${x} ${s === "+" ? "plus" : "equals"} `);
  r(/(\d)\+(?=\s|$|[.,;)])/g, (_m, x) => `${x} or more`);
  r(/([<>]=?|[\u2264\u2265])\s?(?=\d)/g, (_m, s) => (s[0] === "<" || s === "\u2264" ? (s.length > 1 || s === "\u2264" ? "at most " : "less than ") : s.length > 1 || s === "\u2265" ? "at least " : "more than "));
  // "2023-24", "5-10", "3-1": a year, a range, or a score.
  r(/\b((?:19|20)\d{2})\s?[-\u2013/]\s?(\d{2}|(?:19|20)\d{2})\b(?![-\u2013/])/g, (_m, x, y) => `${yearWords(+x)} to ${y.length === 4 ? yearWords(+y) : numberWords(+y)}`);
  r(new RegExp(`(?<![\\w.-])(${NUM})\\s?[-\u2013]\\s?(${NUM})(?![\\w-])`, "g"), (_m, x: string, y: string) => (Number(x.replace(/,/g, "")) < Number(y.replace(/,/g, "")) ? `${amountWords(x)} to ${amountWords(y)}` : `${amountWords(x)}, ${amountWords(y)}`));
  // A year on its own ("in 2026", "the 1999 model"), but not "2026 people".
  r(/(?<![\w,.-])((?:19|20)\d{2})(?![\w,]\d|[-\w])(?!\s(?:people|items|steps|times|metres|kilometres|points|words|students|calories|kilojoules)\b)/g, (_m, y) => yearWords(+y));
  // "Year 5B", "M4", "Room 12A".
  r(/\b([A-Z]{1,3})-?(\d{1,3})\b/g, (_m, l: string, n) => `${l.length > 1 ? [...l].join(" ") : l} ${numberWords(Number(n))}`);
  r(/\b(\d{1,3})([A-Z])\b/g, (_m, n, l) => `${numberWords(Number(n))} ${l}`);
  r(new RegExp(`(?<![A-Za-z\\d])(${NUM})(?![A-Za-z\\d])`, "g"), (_m, n) => amountWords(n));

  // ---- Shorthand ----
  t = t.replace(/\be\.g\.,?/gi, "for example,").replace(/\bi\.e\.,?/gi, "that is,").replace(/\betc\.?(?=[\s,;)]|$)/gi, "and so on").replace(/\b(?:vs|v)\.?(?=\s)/g, "versus")
    .replace(/\bapprox\.?(?=\s)/gi, "about").replace(/\bincl\.?(?=\s)/gi, "including").replace(/\bw\/(?=\s?[a-z])/gi, "with ").replace(/\bappt\b/gi, "appointment").replace(/\basap\b/gi, "as soon as possible")
    .replace(/\bDr\.?(?=\s[A-Z])/g, "Doctor").replace(/\bProf\.?(?=\s[A-Z])/g, "Professor").replace(/\b(Mr|Mrs|Ms)\.(?=\s)/g, "$1")
    .replace(/(?<=[A-Z][a-z]+\s)(St|Rd|Ave|Hwy|Pde|Cres|Dr|Ln|Pl|Tce|Blvd)\b\.?(?=[\s,;)]|$)/g, (m) => ({ St: "Street", Rd: "Road", Ave: "Avenue", Hwy: "Highway", Pde: "Parade", Cres: "Crescent", Dr: "Drive", Ln: "Lane", Pl: "Place", Tce: "Terrace", Blvd: "Boulevard" })[m.replace(".", "")]!)
    .replace(/\bSt\.?(?=\s[A-Z])/g, "Saint").replace(/\bMt\.?(?=\s[A-Z])/g, "Mount")
    .replace(/\s?&\s?/g, " and ").replace(/\band\/or\b/gi, "or").replace(/([A-Za-z]{2,})\/([A-Za-z]{2,})/g, "$1 or $2").replace(/\s\+\s/g, " plus ").replace(/\s=\s/g, " is ")
    .replace(/\b(NSW|ACT|TAS|WA|SA|NT|QLD|VIC)\b/g, (s) => ({ TAS: "Tasmania", QLD: "Queensland", VIC: "Victoria" })[s] ?? [...s].join(" "));

  // ---- Breathing marks: brackets and dashes become the short pause they stand for ----
  return t
    .replace(/\s*\(([^()]*)\)\s*(?=[.,;:!?]|$)/g, ", $1").replace(/\s*\(([^()]*)\)\s*/g, ", $1, ")
    .replace(/\s+-{1,2}\s+/g, ", ").replace(/\s*[\u2013\u2014\u2015]\s*/g, ", ").replace(/[[\]{}<>\\^~]/g, " ")
    .replace(/\s*;\s*/g, ", ").replace(/([.!?])[.!?]+(?!\w)/g, (m, x) => (m.startsWith("...") ? "..." : x))
    .replace(/,\s*,+/g, ",").replace(/^\s*[,:]\s*/, "").replace(/,\s*([.!?:])/g, "$1").replace(/([ap])\.m\.\s*\./g, "$1.m.").replace(/\s+([,.!?:])/g, "$1").replace(/ {2,}/g, " ").trim();
}
