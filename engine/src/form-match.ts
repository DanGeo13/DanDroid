import type { PageField, Put } from "./form-page.ts";

/**
 * Which saved detail goes in which box, worked out by plain code from the page's own labels. When it isn't sure, it
 * leaves the box for the person: a wrong guess on a form is worse than one more tap.
 */
export const DETAILS = [
  { key: "firstName", label: "First name", group: "You" },
  { key: "lastName", label: "Last name", group: "You" },
  { key: "email", label: "Email", group: "You", type: "email" },
  { key: "phone", label: "Mobile number", group: "You", type: "tel" },
  { key: "dob", label: "Date of birth", group: "You", type: "date" },
  { key: "unit", label: "Unit or flat", group: "Address" },
  { key: "street", label: "Street address", group: "Address", hint: "12 Example Street" },
  { key: "suburb", label: "Suburb", group: "Address" },
  { key: "state", label: "State", group: "Address", options: ["NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT"] },
  { key: "postcode", label: "Postcode", group: "Address", type: "number" },
  { key: "country", label: "Country", group: "Address" },
  { key: "plate", label: "Number plate", group: "Car" },
  { key: "plateState", label: "Plate's state", group: "Car", options: ["NSW", "VIC", "QLD", "WA", "SA", "TAS", "ACT", "NT"] },
] as const;
export type DetailKey = (typeof DETAILS)[number]["key"];
export type Details = Partial<Record<DetailKey, string>>;

const STATES: Record<string, string> = {
  nsw: "new south wales", vic: "victoria", qld: "queensland", wa: "western australia", sa: "south australia", tas: "tasmania",
  act: "australian capital territory", nt: "northern territory",
};
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export const plain = (s: string) => s.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Someone or something else's details: never filled in with Dan's. */
const SOMEONE_ELSE = /\b(child|childs|children|student|students|pupil|partner|spouse|emergency|kin|guardian|parent|parents|mother|father|referee|reference|recipient|friend|company|business|organisation|organization|employer|school|doctor|gp|passenger|guest|beneficiary|witness|user name|username|landlord|second|other|additional|previous|former|old|maiden|preferred|pet|agent|delivery instructions)\b/;
const AUTO: Record<string, DetailKey | "name" | "address"> = {
  name: "name", "given-name": "firstName", "family-name": "lastName", email: "email", tel: "phone", "tel-national": "phone", bday: "dob",
  "street-address": "address", "address-line1": "street", "address-line2": "unit", "address-level2": "suburb", "address-level1": "state",
  "postal-code": "postcode", country: "country", "country-name": "country",
};
const LABELS: [RegExp, DetailKey | "name" | "address"][] = [
  [/\b(plate|rego|registration|vehicle)\b.*\b(state|issued)\b|\b(state|issued)\b.*\b(plate|rego|registration)\b/, "plateState"],
  [/\b(number|licen[cs]e|vehicle) plates?\b|^plate( number| no)?$|\brego\b|\b(vehicle|car) registration\b|^registration( number| no)?$|\blpn\b/, "plate"],
  [/\be ?mail\b/, "email"],
  [/\b(first|given|fore) ?names?\b/, "firstName"],
  [/\b(last|family) ?names?\b|\bsurname\b/, "lastName"],
  [/^(your )?(full )?name$|\bfull name\b|\bfirst and last name\b/, "name"],
  [/\b(mobile|phone|telephone|contact number)\b/, "phone"],
  [/\b(date of birth|birth ?date|dob|birthday)\b/, "dob"],
  [/\b(unit|flat|apartment|apt|suite)\b( (number|no))?$|\baddress line 2\b|^address 2$/, "unit"],
  [/\b(suburb|city|town|locality)\b/, "suburb"],
  [/\b(post ?code|postal code|zip)\b/, "postcode"],
  [/^(home |residential |postal |billing )?(state|state territory|state or territory|state province)$/, "state"],
  [/^country( of residence)?$/, "country"],
  [/\b(street address|address line 1|street name and number|street)\b|^address 1$/, "street"],
  [/^(your )?(home |residential |postal |mailing |billing |current |full )?address$/, "address"],
];

/** Which saved detail this box is for, or null when it isn't one or isn't clear. */
export function detailFor(f: PageField): DetailKey | "name" | "address" | null {
  if (f.kind === "tick") return null;
  const label = plain(f.label);
  if (SOMEONE_ELSE.test(label) || SOMEONE_ELSE.test(plain(f.section))) return null;
  const auto = AUTO[f.auto.split(" ").pop() ?? ""];
  // The label wins where it's clear: some sites mark every box with the same autocomplete word.
  const said = LABELS.find(([re]) => re.test(label))?.[1];
  if (said) return said;
  if (auto) return auto;
  if (f.type === "email") return "email";
  return null;
}

const wholeName = (d: Details) => (d.firstName && d.lastName ? `${d.firstName} ${d.lastName}` : undefined);
const street = (d: Details) => (d.street ? [d.unit && (/^\d+\w?$/.test(d.unit) ? `Unit ${d.unit}` : d.unit), d.street].filter(Boolean).join(", ") : undefined);

/** A saved date (2001-02-03) the way this box wants it. */
function dateFor(iso: string, f: PageField): string {
  const [y, m, d] = iso.split("-");
  if (f.type === "date") return iso;
  const like = `${f.hint} ${f.label}`.toLowerCase();
  if (/yyyy.?mm.?dd/.test(like)) return `${y}-${m}-${d}`;
  if (/mm.?dd.?yy/.test(like)) return `${m}/${d}/${y}`;
  return `${d}/${m}/${y}`;
}

/** The option that means this answer, or -1. Exact words (or the same Australian state or month) only. */
export function optionFor(options: string[], value: string): number {
  const v = plain(value);
  if (!v) return -1;
  const same = new Set([v]);
  for (const [short, long] of Object.entries(STATES)) if (v === short || v === long) same.add(short).add(long);
  const hits = options.map((o, i) => [plain(o), i] as const).filter(([o]) => o && (same.has(o) || [...same].some((s) => STATES[s] && o === `${s} ${STATES[s]}` || STATES[s] && o === `${STATES[s]} ${s}`)));
  return hits.length === 1 ? hits[0][1] : -1;
}

function putValue(f: PageField, value: string): Put | null {
  if (f.kind === "tick") return /^(yes|true|on)$/i.test(value) ? { id: f.id, on: true } : /^(no|false|off)$/i.test(value) ? { id: f.id, on: false } : null;
  if (f.kind === "text") {
    const text = f.type === "tel" || f.type === "number" ? value.replace(/\s+/g, "") : value;
    return !text.trim() || (f.max && text.length > f.max) ? null : { id: f.id, text };
  }
  const option = optionFor(f.options ?? [], value);
  return option < 0 ? null : { id: f.id, option };
}

/** A birthday asked in three boxes: day, month and year. */
function datePart(f: PageField, dob: string): Put | null {
  if (!/\b(birth|dob)\b/.test(plain(`${f.section} ${f.label}`))) return null;
  const [y, m, d] = dob.split("-");
  const l = plain(f.label);
  const part = /\bday$/.test(l) || l === "dd" ? d : /\bmonth$/.test(l) || l === "mm" ? m : /\byear$/.test(l) || l === "yyyy" ? y : "";
  if (!part || /\bbirthday$/.test(l)) return null;
  if (f.kind === "text") return { id: f.id, text: part };
  const names = part === m && /month|mm/.test(l) ? [MONTHS[Number(m) - 1], MONTHS[Number(m) - 1].slice(0, 3)] : [];
  for (const v of [part, String(Number(part)), ...names]) {
    const option = optionFor(f.options ?? [], v);
    if (option >= 0) return { id: f.id, option };
  }
  return null;
}

/** What plain code can fill in on this form: the saved details, then answers he asked to be remembered. */
export function matchAll(fields: PageField[], details: Details, answers: Record<string, string> = {}): (Put & { label: string })[] {
  const kinds = new Map(fields.map((f) => [f.id, detailFor(f)]));
  const has = (k: string) => [...kinds.values()].includes(k as DetailKey);
  const out: (Put & { label: string })[] = [];
  for (const f of fields) {
    // Whatever is there already stays, except a list still sitting on its first choice.
    if (f.filled && f.type !== "select-first") continue;
    const k = kinds.get(f.id);
    let v: string | undefined;
    if (k === "name") v = wholeName(details);
    else if (k === "address" || k === "street") {
      const line = has("unit") ? details.street : street(details);
      v = k === "address" && !has("suburb") && !has("postcode")
        ? details.street && details.suburb && details.state && details.postcode ? `${line}, ${details.suburb} ${details.state} ${details.postcode}` : undefined
        : line;
    } else if (k === "dob") v = details.dob && dateFor(details.dob, f);
    else if (k) v = details[k];
    const put = v ? putValue(f, v) : (details.dob && !k && datePart(f, details.dob)) || null;
    if (put) { out.push({ ...put, label: f.label }); continue; }
    const kept = answers[answerKey(f)];
    const again = kept && !isAgreement(f) ? putValue(f, kept) : null;
    if (again) out.push({ ...again, label: f.label });
  }
  return out;
}

/** The heading above a box, when its label alone could be taken for something else ("Emergency contact": "Name"). */
export const sectionNeeded = (f: PageField, all: PageField[]) => SOMEONE_ELSE.test(plain(f.section)) && plain(f.section) !== plain(f.label) || all.filter((x) => plain(x.label) === plain(f.label)).length > 1;

export const answerKey = (f: Pick<PageField, "label" | "section">) => plain(`${SOMEONE_ELSE.test(plain(f.section)) ? `${f.section} ` : ""}${f.label}`).slice(0, 120);

/** Agreeing to something is the person's alone: never remembered, never answered by a bot. */
export const isAgreement = (f: Pick<PageField, "label" | "kind">) => f.kind === "tick" || /\b(i (agree|accept|consent|declare|confirm|authori[sz]e|acknowledge)|terms|conditions|privacy|consent|declaration)\b/i.test(f.label);

/** Puts one given answer in its box, or says why not. */
export function putAnswer(f: PageField, value: string): { put?: Put; why?: string } {
  const v = value.trim();
  if (!v) return { why: "That's empty." };
  if (f.kind === "text" && f.type === "date") {
    const m = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})$/.exec(v);
    const iso = m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : v;
    return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? { put: { id: f.id, text: iso } } : { why: "Use a date like 3/02/2027." };
  }
  if (f.kind === "text" && f.type === "email" && !/^\S+@\S+\.\S+$/.test(v)) return { why: "That isn't an email address." };
  if (f.kind === "text" && f.type === "number" && !/^-?[\d\s]+(\.\d+)?$/.test(v)) return { why: "This one needs a number." };
  const put = putValue(f, v);
  if (put) return { put };
  return { why: f.max && v.length > f.max ? `That's longer than the ${f.max} characters the page allows.` : "Pick one of the page's own choices." };
}

/** What's left to ask: the boxes the page needs, or every empty one when it doesn't say which it needs. */
export function questionsFor(fields: PageField[]): { ask: PageField[]; optional: number } {
  const empty = fields.filter((f) => !f.filled || f.bad);
  if (!fields.some((f) => f.required)) return { ask: empty.filter((f) => f.kind !== "tick" || isAgreement(f) && /agree|accept|terms|declare/i.test(f.label)), optional: 0 };
  const ask = empty.filter((f) => f.required || f.bad);
  return { ask, optional: empty.length - ask.length };
}
