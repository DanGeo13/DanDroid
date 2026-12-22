import { config } from "./config.ts";
import { secretValues } from "./secrets.ts";
import type { ModelRequest, Block } from "./types.ts";

/**
 * The last check before anything goes to an AI. Every road out (ChatGPT's program, the tool results it reads,
 * attached text files and API-key providers) passes through here, and only the secret itself is replaced: the
 * rest of the text is untouched. Plain code, no AI. It can't read pictures, PDFs or secrets nothing marks as one.
 */
export const HIDDEN = "[hidden by DanDroid: password, code or sign-in key]";

/** Said when the AI tries to use or save text that had something hidden, which would lose or misuse the original. */
export const HIDDEN_IN_ACTION = "Not done: part of this was hidden from you because it looks like a password, sign-in code or key, so using or saving it would replace the real one with the hidden note. Leave that part out, or ask the person to do this step themselves. Don't ask them to send you the hidden part.";

/** Words that follow "password" in ordinary sentences and forms, so aren't a password. */
const NOT_VALUE = new Set((
  "a an and any are as at be been before being but by can case for from has have if in is it its just kept like must my never no none not of on only or our out so that the then there this to too under up used very was what when where which who why will with you your " +
  "always correct different empty encrypted easy expired expires fine good hard hidden important incorrect invalid long longer managed manager missing needed needs new now old optional protected random required reset safe same saved secure sent set short stored strong unchanged unique unknown valid visible weak wrong yet " +
  "address button cancel change confirm continue create email enter field forgot forgotten help hide log login next page password policy please register remember repeat retype show sign signin submit type username user " +
  "string number boolean null undefined true false process env const let var return await n/a"
).split(" "));
const plainWord = (v: string) => NOT_VALUE.has(v.toLowerCase().replace(/[^a-z/]+$/, "")) || /^[a-z]{3,}(ed|ing)[.,;:!?]?$/i.test(v);
/** Already hidden, a placeholder, or code that reads the value from somewhere else. */
const placeholder = (v: string) => /^[*•.xX_-]+$/.test(v) || /^(\[|<|\$\{|\{\{|%|\^\d)/.test(v) || /[()]|^(process|os|env|import)\./.test(v);

const PASSWORD = String.raw`(?:password|passwd|pwd|passphrase|pass phrase|passcode|pass code|wi-?fi key|network key)`;
/** Names that hold a secret in data. Page tokens and session ids that tools need back are not on it. */
const KEY_NAME = "password|passwd|pwd|passphrase|passcode|otp|totp|one_?time_?(?:code|password)|verification_?code|client_?secret|secret|secret_?key|private_?key|api_?key|x-api-key|access_?token|refresh_?token|id_?token|auth_?token|bearer_?token|session_?token|csrf_?token|cookies?|set-cookie|authorization";
const SECRET_KEY = new RegExp(`^(?:${KEY_NAME})$`, "i");

const CODE_NAME = String.raw`(?:(?:verification|one[- ]?time|security|log[- ]?in|sign[- ]?in|authentication|2fa|two[- ](?:factor|step)|mfa)[- ](?:pass)?(?:code|password|pin)|passcode|otp)`;
const CODE = String.raw`(?:[A-Z]{1,2}-\d{4,8}|\d{3}[ -]\d{3}|\d{4,8})(?![\d%]|[-/]\d|[.,:]\d)`;

type Rule = [hint: RegExp, find: RegExp, put: string | ((...m: any[]) => string)];
const keep1 = `$1${HIDDEN}`;
const value = (all: string, before: string, quote: string, v: string) => (plainWord(v) || placeholder(v) ? all : `${before}${quote}${HIDDEN}`);

const RULES: Rule[] = [
  [/PRIVATE KEY/, /-----BEGIN [A-Z ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY[A-Z ]*-----|$)/g, HIDDEN],
  // Keys with a well-known shape.
  [/sk-|[sr]k_|gh[pousr]_|github_pat|glpat|xox|AKIA|ASIA|AIza|GOCSPX|ya29|tskey|ak_|hf_|npm_|whsec/, /\b(?:sk-(?=[\w-]*\d)[\w-]{16,}|(?:sk|rk)_(?:live|test)_\w{10,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abeprs]-[\w-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[\w-]{30,}|GOCSPX-[\w-]{20,}|ya29\.[\w-]{20,}|tskey-[\w-]{10,}|ak_(?=\w*\d)\w{16,}|hf_\w{30,}|npm_\w{30,}|whsec_\w{16,})/g, HIDDEN],
  [/eyJ/, /\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g, HIDDEN],
  // Headers: Authorization, Cookie and Set-Cookie.
  [/bearer|basic/i, /\b(Bearer\s+|Authorization["']?\s*:\s*["']?(?:Basic|Token)\s+)(?=[\w.~+/=-]*[\d._=])[\w.~+/=-]{12,}/gi, keep1],
  [/cookie/i, /\b((?:set-)?cookie["']?\s*[:=]\s*["'`]?)(?=[\w.$-]+=)[^\r\n"'`]{4,}/gi, keep1],
  [/sess|\bsid\b|JSESSIONID/i, /\b((?:PHPSESSID|JSESSIONID|ASP\.NET_SessionId|connect\.sid|sid|sessionid|session)=)[\w.%~+/-]{16,}/gi, keep1],
  // Links: a password in the address, sign-in keys, and one-tap sign-in or reset links.
  [/:\/\//, /(:\/\/[^\s/:@"'<>]{1,200}:)[^\s/@"'<>]{1,200}(?=@)/g, keep1],
  [/[?&;#]/, /([?&;#](?:access_?token|id_?token|refresh_?token|auth_?token|session_?token|reset_?token|login_?token|password|passwd|pwd|client_?secret|secret|api_?key|otp|oobCode|ticket)=)(?!\[hidden)[^\s&#"'<>\\)\]]{4,}/gi, keep1],
  [/[?&;#](?:token|auth|key|code)=/i, /([?&;#](?:token|auth|key|code)=)(?=[^\s&#"'<>\\)\]]*\d)[^\s&#"'<>\\)\]]{16,}/gi, keep1],
  [/reset|magic|verif|sign-?in|log-?in|activat/i, /(https?:\/\/[^\s"'<>?#]*(?:reset|magic|verif|sign-?in|log-?in|activat)[^\s"'<>?#/]*\/)(?=[\w.~-]*\d)[\w.~-]{20,}/gi, keep1],
  // Data: "password": "…" (also inside data quoted as text).
  [/["']\s*:/, new RegExp(String.raw`((\\*["'])(?:${KEY_NAME})\2\s*:\s*(\\*["']))((?:(?!\3)[^\r\n]){3,4000})(?=\3)`, "gi"), (all: string, before: string, _k: string, _q: string, v: string) => (placeholder(v) || plainWord(v) ? all : `${before}${HIDDEN}`)],
  [/_key|_token|secret|apikey|api key/i, /((?:api[_ -]?key|secret|access[_-]?token|auth[_-]?token|refresh[_-]?token)\s*(?:=|:|\bis\b)\s*["'`]?)(?=[\w./+=~-]{0,200}\d)([\w/+=~-][\w./+=~-]{11,})/gi, (all: string, before: string, v: string) => (placeholder(v) ? all : `${before}${HIDDEN}`)],
  // Sentences and notes: password: x, password is x, password = "x y".
  [/pass|pwd|key/i, new RegExp(String.raw`(\b${PASSWORD}["']?(?:[ \t]+(?:for|to|on|at)[ \t]+[^\n:=]{1,40}?)?[ \t]*(?:[:=]|\bis\b:?|\bwas\b)[ \t]*)(["'“‘\`])((?!\s)[^"'”’\`\r\n]{3,80})(?=["'”’\`])`, "gi"), value],
  [/pass|pwd|key/i, new RegExp(String.raw`(\b${PASSWORD}(?:[ \t]+(?:for|to|on|at)[ \t]+[^\n:=]{1,40}?)?[ \t]*(?:[:=]|\bis\b:?|\bwas\b|\bto\b(?=[ \t]+\S*\d))[ \t]*)()([^\s"'“‘\`,;<>]{3,})`, "gi"), value],
  // The same with the password on the next line; only when it doesn't look like a word.
  [/pass|pwd|key/i, new RegExp(String.raw`(\b${PASSWORD}[ \t]*(?:[:=]|\bis\b:?)[ \t]*\r?\n[ \t]*)()(?=\S*(?:\d|[^\w\s.,'’-]))([^\s"'<>]{4,64})(?=\s|$)`, "gi"), value],
  // One-time codes, before or after the words that say so.
  [/code|otp|password|pin/i, new RegExp(String.raw`(\b${CODE_NAME}s?\b(?:[^\d$£€]|\b\d{1,3}\b(?![ -]?\d)){0,90}?)(?<![\d$£€./#-])(?:${CODE})`, "gi"), keep1],
  [/code|otp|password|pin/i, new RegExp(String.raw`(?<![\d$£€./#-])\b(?:${CODE})(?=\s+(?:is|as)\s+(?:your|the)\b[^\n]{0,60}?\b(?:code|otp|passcode|pin|password)\b)`, "gi"), HIDDEN],
  [/sign|log|verify|confirm/i, new RegExp(String.raw`(\b(?:use|enter|type)\s+)(?:${CODE})(?=\s+to\s+(?:sign|log|verify|confirm)\b)`, "gi"), keep1],
  [/\bcode/i, new RegExp(String.raw`(\b(?:your|this|the following|enter|use)\s+(?:[A-Z][\w&.]*\s+){0,3}code(?:\s+to\s+(?:sign|log|verify|confirm|continue)[^\d\n]{0,50}?)?\s*(?:is|:|-|–)?\s*(?:is|:)\s*)(?:${CODE})`, "gi"), keep1],
  [/\bcode/i, new RegExp(String.raw`(\bcode\b[^\d$£€]{0,30}?)(?<![\d$£€./#-])(?:${CODE})(?=[\s\S]{0,200}?\b(?:(?:do not|don['’]t|never) share|expires? in|valid for \d|didn['’]t request|did not request)\b)`, "gi"), keep1],
  [/\bpin\b/i, /(\bpin(?:[ \t]+(?:number|code))?[ \t]*(?:[:=]|\bis\b:?)[ \t]*)\d{4,8}(?!\d)/gi, keep1],
];

let known: string[] = [];
let knownFrom = "";
/** DanDroid's own saved keys, wherever they turn up. */
function ownKeys(): string[] {
  const values = [...secretValues(), config.localToken].filter((v): v is string => typeof v === "string" && v.length >= 8);
  const sum = values.join("\n");
  if (sum !== knownFrom) {
    knownFrom = sum;
    known = [...new Set(values)].sort((a, b) => b.length - a.length);
  }
  return known;
}

/** The text with every password, one-time code, cookie, sign-in key and private key replaced. */
export function cleanForAI(text: string): string {
  if (!text) return text;
  let t = text;
  for (const k of ownKeys()) if (t.includes(k)) t = t.split(k).join(HIDDEN);
  for (const [hint, find, put] of RULES) if (hint.test(t)) t = t.replace(find, put as string);
  return t;
}

/** Cleans every text inside some data; a secret's own field is hidden whatever it holds. */
export function cleanData<T>(v: T, key = ""): T {
  if (typeof v === "string") return (SECRET_KEY.test(key) && v.length > 2 && !v.includes(HIDDEN) && !placeholder(v) ? HIDDEN : cleanForAI(v)) as T;
  if (Array.isArray(v)) return v.map((x) => cleanData(x, key)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleanData(x, k)])) as T;
  return v;
}

const cleanBlock = (b: Block): Block =>
  b.type === "text" ? { ...b, text: cleanForAI(b.text) }
  : b.type === "tool_result" ? { ...b, content: cleanForAI(b.content) }
  : b.type === "tool_use" ? { ...b, input: cleanData(b.input) }
  : b;

/** For the API-key providers: the instructions and the whole conversation. */
export const cleanRequest = (req: ModelRequest): ModelRequest =>
  ({ ...req, system: cleanForAI(req.system), messages: req.messages.map((m) => ({ ...m, content: m.content.map(cleanBlock) })) });

/** Has the AI put the hidden note into something it wants to do? */
export const usesHidden = (input: unknown): boolean => (JSON.stringify(input) ?? "").includes("[hidden by DanDroid");
