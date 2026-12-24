import { DETAILS, type DetailKey, type Details } from "./form-match.ts";
import { getSecret, setSecret } from "./secrets.ts";
import { mustNotKeep } from "./remembered.ts";

/**
 * Name, address and the like, for filling in forms. Kept locked by the phone (secrets.ts) and typed straight into
 * the page by plain code: they are never put in what an AI is told.
 */
interface Kept { details: Details; answers: Record<string, string>; sites: string[] }
const NAME = "my-details";

export function kept(): Kept {
  try {
    const k = JSON.parse(getSecret(NAME) ?? "{}");
    return { details: k.details ?? {}, answers: k.answers ?? {}, sites: k.sites ?? [] };
  } catch {
    return { details: {}, answers: {}, sites: [] };
  }
}
// One change at a time, so two quick taps can't undo each other.
let last: Promise<unknown> = Promise.resolve();
const change = (fn: (k: Kept) => void) => {
  const next = last.then(async () => {
    const k = kept();
    fn(k);
    await setSecret(NAME, JSON.stringify(k));
  });
  last = next.catch(() => {});
  return next;
};

export const detailsView = () => ({ fields: DETAILS, ...kept() });

function checked(key: DetailKey, value: string): string {
  const v = value.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!v) return "";
  if (key === "dob" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error("The date of birth isn't a full date.");
  if (key === "email" && !/^\S+@\S+\.\S+$/.test(v)) throw new Error("That email address doesn't look right.");
  if (key === "postcode" && !/^\d{4}$/.test(v)) throw new Error("A postcode has 4 numbers.");
  return v;
}

/** Saves the details he typed, and takes out answers or sites he removed. */
export async function saveDetails(b: any) {
  const next: Details = {};
  for (const { key } of DETAILS) if (typeof b?.details?.[key] === "string") next[key] = checked(key, b.details[key]);
  await change((k) => {
    for (const [key, v] of Object.entries(next)) if (v) k.details[key as DetailKey] = v; else delete k.details[key as DetailKey];
    if (typeof b?.forget === "string") delete k.answers[b.forget];
    if (typeof b?.forgetSite === "string") k.sites = k.sites.filter((s) => s !== b.forgetSite);
  });
  return detailsView();
}

export const allowSite = (host: string) => change((k) => { if (!k.sites.includes(host)) k.sites = [...k.sites, host].slice(-200); });

/** An answer to use again on other forms. Codes, passwords and card numbers are never kept. */
export const keepAnswers = (all: [string, string][]) => change((k) => {
  for (const [key, value] of all) if (key && !mustNotKeep(`${key}: ${value}`)) k.answers[key] = value.slice(0, 300);
});
