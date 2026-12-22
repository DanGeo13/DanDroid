import { calendarDays, NOT_A_PLACE, PLACE } from "../quick-answers.ts";
import { CAL_DAY, NOT_RECIPE } from "../quick/registry.ts";
import { JUDGEMENT } from "../task-code/judgement.ts";
import { localParts } from "../time.ts";

const date = new RegExp(String.raw`\b(?:\d{4}-\d\d-\d\d|${CAL_DAY})\b`, "gi");
const place = new RegExp(String.raw`\b(?:in|near|at|around) (${PLACE})$`, "i");
const unsafe =
  /\b(?:and|or|for|in|near|around|at|with|without|except|not|no|never|don't|book|pay|delete|cancel|call|add|if|on|last|year|instead|but|only|please)\b/i;

export function parseDate(text: string, now = localParts(new Date())) {
  const matches = [...text.matchAll(date)].filter((m) => !/^\d+$/.test(m[0]));
  if (!matches.length) return null;
  const words = matches[0][0];
  if (matches.length > 1) return false;
  if (/^\d{4}-/.test(words) && new Date(words).toJSON()?.slice(0, 10) !== words) return false;
  const value = calendarDays(words, now.ymd, now.wd);
  return value ? { value, words } : false;
}

export function parseNumber(text: string) {
  const matches = text.match(/(?<![\w.])[+-]?\d+(?:\.\d+)?\b/g);
  if (!matches) return null;
  if (matches.length > 1 || Math.abs(Number(matches[0])) > Number.MAX_SAFE_INTEGER) return false;
  return { value: Number(matches[0]), words: matches[0] };
}

export function parsePlace(text: string) {
  if (!/\b(in|near|at|around) /i.test(text)) return null;
  const m = text.match(place);
  if (!m || /\b(in|near|at|around) /i.test(text.slice(0, m.index))) return false;
  const value = m[1].toLowerCase();
  // A definite venue stays literal, never a variable place.
  if (/^the [a-z]+(?: [a-z]+)?$/.test(value) && !unsafe.test(value) && !NOT_RECIPE.test(value) && !JUDGEMENT.test(value))
    return null;
  if (NOT_A_PLACE.test(value) || unsafe.test(value) || NOT_RECIPE.test(value) || JUDGEMENT.test(value)) return false;
  // Arbitrary trailing words could be instructions. Only accept familiar compound forms.
  if (
    value.includes(" ") &&
    !/^(?:(?:north|south|east|west|new|mount|st) [a-z'-]+|[a-z'-]+ (?:beach|bay|park|hills|junction|creek))$/.test(value)
  )
    return false;
  return { value, words: m[0] };
}
