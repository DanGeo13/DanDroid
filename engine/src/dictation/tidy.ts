/**
 * Turns what the phone heard into what you meant, with plain code (no AI). It only makes changes that are clear: your own
 * words spelled your way, no "um", no doubled small words, and corrections you spoke out loud. When unsure, it keeps
 * every word. It never touches "not", and changes a number, day or time only when you corrected it yourself.
 */
export interface OwnWord {
  word: string;
  /** What the phone writes instead, e.g. "oh debt" for "Odette". */
  heardAs?: string[];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
/** Whole words only; letters with accents count as letters (no Unicode classes: the phone's engine lacks them). */
const L = "A-Za-z0-9\\u00C0-\\u024F";
const whole = (s: string, flags = "gi") => new RegExp(`(?<![${L}'’-])${esc(s)}(?![${L}]|['’-](?!s(?![${L}]))[${L}])`, flags);

/** Names that are also ordinary words: found and suggested, but never given a capital by themselves. */
export const ORDINARY = new Set("main inbox researcher improver bot phone home work school office will may mark grace hope bill art joy rose jack rob sue pat chase drew grant frank april june august dawn faith summer ray dean miles max rich gene iris ivy jade lance wade cliff glen heath lane reed stone young long short brown green white black gray grey king page bell cook baker cross day friend love price sharp wise wood woods field ford hall hill moss park pool rice sun sunny amber angel basil berry bishop bud buddy carol cash crystal daisy destiny earl eve fern guy holly honey hunter jet lily major mercy mike nick norm olive pearl penny pepper pierce rusty sandy saint scout skip sky star sterling story teddy trip van victor violet west winter".split(" "));

const FILLER = /(?<![A-Za-z0-9"“'’/.@=&-])(?:[Uu](?:m+|h+|hm+)|[Ee]r+m*)(?![A-Za-z0-9"”'’/@=&-]|\.\w)(?!\s+(?:huh|uh|oh)\b)/g;
/** Words after which a comma left by "um" makes no sense: "I, um, need" → "I need". */
const NO_COMMA = /(?:^|\s)(?:i|we|you|he|she|they|it|the|a|an|my|your|our|his|her|their|to|of|for|in|on|at|with|and|or|but|is|are|was|can|could|would|should|will|need|want|please)$/i;
const DOUBLED = /(?<![A-Za-z0-9'’-])(the|an|to|and|of|for|my|we|at|with|from|i|your|our|if)((?:,?\s+\1)+)(?![A-Za-z0-9'’-])/gi;

function fillers(text: string): string {
  let out = "", from = 0;
  for (const m of text.matchAll(FILLER)) {
    let before = text.slice(from, m.index).replace(/\s+$/, "");
    let after = m.index! + m[0].length;
    const comma = /^\s*,/.exec(text.slice(after));
    if (comma) after += comma[0].length;
    const joined = out + before;
    // A comma from before stays between real items ("milk, um, eggs"), not inside a phrase ("I, um, need").
    if (joined.endsWith(",") && NO_COMMA.test(joined.slice(0, -1))) before = before.slice(0, -1);
    out += before;
    from = after;
    if (out && from < text.length && !/^\s*[.,!?;:]/.test(text.slice(from))) out += " ";
    while (text[from] === " ") from++;
  }
  return out + text.slice(from);
}

/** Where the sentence before `end` starts. A full stop inside "3.5", "a.m." or "Dr." doesn't end one. */
function sentenceStart(text: string, end: number): number {
  let i = end;
  while (i > 0 && /[\s.!?,;:—-]/.test(text[i - 1])) i--;
  for (; i > 0; i--) {
    const c = text[i - 1];
    if (c === "\n") return i;
    if (!/[.!?]/.test(c) || !/\s/.test(text[i] ?? "")) continue;
    if (c === "." && /(?:^|[\s(])(?:dr|mr|mrs|ms|st|no|a\.m|p\.m|e\.g|i\.e)\.$/i.test(text.slice(0, i))) continue;
    return i;
  }
  return 0;
}

const SCRATCH = /(?<![A-Za-z'’-])(?:no,?\s+)?(?:scratch|strike)\s+that\b/gi;
/** "to scratch that", "don't scratch that": somebody is talking about scratching, not correcting themselves. */
const NOT_A_COMMAND = /(?:^|\s)(?:to|can|could|you|should|would|don['’]t|not|never|i|i['’]ll|we|we['’]ll|he|she|they|him|her|them|me|us|and|or|just|let['’]s|will|please|say|said|says)[,]?\s*$/i;
const STARTS_AGAIN = /^\s+(?:i|we|can|could|please|send|email|text|tell|remind|add|set|what|when|where|how|who|call|make|find|check|show|create|put|move|delete|actually|instead)\b/i;

function scratched(text: string): string {
  for (let guard = 0; guard < 5; guard++) {
    SCRATCH.lastIndex = 0;
    let m: RegExpExecArray | null, hit = false;
    while ((m = SCRATCH.exec(text))) {
      const before = text.slice(0, m.index), rest = text.slice(m.index + m[0].length);
      const freshStart = !before.trim() || /[.!?,;:—\n-]\s*$/.test(before);
      if (!before.trim() || (!freshStart && NOT_A_COMMAND.test(before))) continue;
      if (!/^\s*(?:$|[.,!;:—\n-])/.test(rest) && !STARTS_AGAIN.test(rest)) continue;
      const kept = before.slice(0, sentenceStart(before, before.length)).replace(/[ \t]+$/, "");
      const next = rest.replace(/^[\s.,!;:—-]+/, "");
      text = kept && next ? `${kept}${kept.endsWith("\n") ? "" : " "}${capital(next)}` : kept || capital(next);
      hit = true;
      break;
    }
    if (!hit) break;
  }
  return text;
}

const NUM = "(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)";
const TIME = `(?:${NUM}(?::\\d{2})?\\s*(?:am\\b|pm\\b|a\\.m\\.|p\\.m\\.|o['’]clock\\b)|\\d{1,2}:\\d{2}|noon|midday|midnight|half past ${NUM}|quarter (?:past|to) ${NUM})`;
const DAY = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|tonight)";
const MONEY = "\\$\\d+(?:,\\d{3})*(?:\\.\\d{2})?";
const MARKER = "(?:no,?\\s+sorry|sorry,?\\s+no|sorry,?\\s+i\\s+mean|no,?\\s+i\\s+mean|i\\s+mean|no,?\\s+wait|(?:no,?\\s+)?actually,?\\s+(?:no,?\\s+)?make\\s+(?:that|it)|no,?\\s+make\\s+(?:that|it)|make\\s+that|or\\s+rather)";
/** "Not Monday, I mean Tuesday" is not a correction of "Monday". */
const NEGATED = /(?:\bnot|n['’]t|\bnever|\bexcept|\bwithout|\binstead of|\brather than)(?:\s+(?:on|at|for|by|until|the|next|this))*\s*$/i;

function corrected(text: string, words: OwnWord[]): string {
  const own = words.length ? `(?:${words.map((w) => esc(w.word)).sort((a, b) => b.length - a.length).join("|")})` : "";
  // The kind of thing said first, and what may replace it.
  const kinds: [string, string][] = [[TIME, TIME], [MONEY, MONEY], [DAY, DAY], [NUM, `(?:${TIME}|${NUM})`]];
  if (own) kinds.push([own, own]);
  for (const [first, second] of kinds) {
    const re = new RegExp(`(?<![${L}$:.,'’-])(${first})(?![${L}])\\s*[,.;—-]?\\s*${MARKER}\\s*[,:;—-]?\\s*(?:(?:on|at|for|to)\\s+)?(${second})(?![${L}%]|[:.,]\\d|['’-][${L}])`, "gi");
    text = text.replace(re, (all, a: string, b: string, at: number, s: string) => {
      const before = s.slice(0, at), after = s.slice(at + all.length);
      if (NEGATED.test(before)) return all;
      if (first === NUM) {
        // Part of a longer number (a phone number, "twenty five"): leave it alone.
        if (new RegExp(`(?:^|[^${L}])${NUM}[\\s-]*$`, "i").test(before) || new RegExp(`^[\\s-]*${NUM}(?![${L}])`, "i").test(after)) return all;
        // A clock time may only replace a number that could be an hour.
        if (new RegExp(`^${TIME}$`, "i").test(b) && !/\b(?:at|by|until|from|to|for)\s+$/i.test(before)) return all;
      }
      return b;
    });
  }
  return text;
}

const capital = (s: string) => s.replace(/^(\s*)([a-z])/, (_, sp: string, c: string) => sp + c.toUpperCase());

function ownWords(text: string, words: OwnWord[]): string {
  for (const w of words) {
    for (const h of w.heardAs ?? []) text = text.replace(whole(h), () => w.word);
    // Only a word with a capital says how it's written; "will" stays "will" even with a friend called Will.
    if (/[A-Z\u00C0-\u00DE]/.test(w.word) && !ORDINARY.has(w.word.toLowerCase())) text = text.replace(whole(w.word), () => w.word);
  }
  return text;
}

export function tidy(raw: string, words: OwnWord[] = []): string {
  const start = String(raw ?? "").replace(/[ \t\u00a0]+/g, " ").trim();
  if (!start) return "";
  let t = ownWords(start, words);
  t = fillers(t);
  t = scratched(t);
  t = corrected(t, words);
  t = t.replace(DOUBLED, "$1");
  t = t.replace(/ {2,}/g, " ").replace(/ +([.,!?;:])/g, "$1").replace(/,(?=[.!?])/g, "").replace(/^[\s,;:.]+(?=\S)/, "").trim();
  // Nothing left ("um", or "scratch that" alone): show what was heard rather than an empty box.
  if (!/[A-Za-z0-9\u00C0-\u024F]/.test(t)) return start;
  return /^[^a-z]*[A-Z]/.test(start) ? capital(t) : t;
}

// ---------------- Choosing between the phone's guesses ----------------

/** Numbers and "not" words, in order: a guess that differs here may change the meaning, so it is never swapped in. */
const meaning = (s: string) => (s.toLowerCase().match(new RegExp(`\\d+|(?<![a-z])(?:${NUM.slice(3, -1)}|no|not|never|\\w+n['’]t|cannot)(?![a-z])`, "g")) ?? []).join(" ");

/**
 * The phone's first guess, unless another says nearly the same with your own words in it. `scores` are the recognizer's
 * (0 to 1; some phones give none).
 */
export function choose(guesses: string[], scores: number[] | undefined, words: OwnWord[]): string {
  const list = guesses.map((g) => ownWords(String(g ?? "").trim(), words)).slice(0, 10);
  const first = list[0] ?? "";
  if (!first) return list.find(Boolean) ?? "";
  const scored = !!scores && scores.length >= list.length && scores[0] > 0;
  const value = (g: string, i: number) => {
    const mine = words.filter((w) => whole(w.word).test(g)).length;
    return (scored ? Math.max(0, scores![i]) : 0.8 - i * 0.05) + Math.min(0.45, mine * 0.3);
  };
  const size = (s: string) => s.split(/\s+/).length;
  let best = first, top = value(first, 0);
  for (let i = 1; i < list.length; i++) {
    if (!list[i] || meaning(list[i]) !== meaning(first) || Math.abs(size(list[i]) - size(first)) > 3) continue;
    // Only his own words are a good enough reason to overrule the recognizer.
    if (!words.some((w) => whole(w.word).test(list[i]) && !whole(w.word).test(first))) continue;
    const v = value(list[i], i);
    if (v > top) (best = list[i]), (top = v);
  }
  return best;
}
