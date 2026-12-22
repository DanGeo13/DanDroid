const month = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
const day = "(\\d{1,2})(?:st|nd|rd|th)?";
const weekday = "(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\\s+)?";
const namedDate = new RegExp(
  "\\b" + weekday + "(?:" + day + "\\s+" + month + "|" + month + "\\s+" + day + ")(?:,?\\s+(\\d{4}))?\\b",
  "gi",
);
const counts = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");
const countWord = new RegExp("\\b(no|" + counts.join("|") + ")\\b(?=\\s+[a-z])", "gi");
const states =
  /\b(?:none|no|nothing|not|never|open|closed|shut|cancelled|postponed|delayed|free|busy|full|available|unavailable|sold out|overdue|paid|unpaid|passed|failed|yes)\b|n['’]t\b/gi;
function stateSet(text: string) {
  return new Set(
    (text.match(states) ?? []).map((word) => {
      const w = word.toLowerCase();
      if (/^(none|no|nothing|not|never|n['’]t)$/.test(w)) return "negative";
      return w === "shut" ? "closed" : w === "delayed" ? "postponed" : w;
    }),
  );
}
export function facts(text: string, includeStarts = false) {
  const out = new Set([...stateSet(text)].map((w) => "state:" + w));
  const add = (value: string) => {
    out.add(value);
    return "_";
  };
  const date = (d: string, m: string, y = "") => add("date:" + y + "-" + Number(m) + "-" + Number(d));
  const rest = text
    .replace(countWord, (word) => add("number:" + Math.max(0, counts.indexOf(word.toLowerCase()))))
    .replace(states, "_")
    .replace(/\b(\d{4})-(\d\d)-(\d\d)\b/g, (_, y, m, d) => date(d, m, y))
    .replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (_, d, m, y) => date(d, m, y))
    .replace(namedDate, (_, d, m, n, e, y) =>
      date(
        d || e,
        String(1 + "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf((m || n).toLowerCase())),
        y,
      ),
    )
    .replace(/\b(\d{1,2})(?::([0-5]\d))?\s*([ap])\.?m\b|\b(\d{1,2}):([0-5]\d)\b/gi, (_, h, m, a, k, b) =>
      add("time:" + (a ? (Number(h) % 12) + (a.toLowerCase() === "p" ? 12 : 0) : Number(k)) + ":" + (m || b || "00")),
    )
    .replace(/([-+]?)((?:A?\$|£|€)\s*)?([-+]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(%?)/g, (_, s, c, t, i, f, p) =>
      add(
        (c?.trim() || "number") +
          ":" +
          ((s + t).includes("-") ? "-" : "") +
          i.replaceAll(",", "").replace(/^0+(?=\d)/, "") +
          (f || "").replace(/0+$/, "").replace(/\.$/, "") +
          p,
      ),
    );
  for (const m of rest.matchAll(/\b[A-Z][A-Za-z'-]*\b/g)) {
    if (includeStarts || !/(?:^|[.!?\n])\s*$/.test(rest.slice(0, m.index))) add("name:" + m[0].toLowerCase());
  }
  return out;
}
export function sameFacts(result: string, answer: string, tools: string[]) {
  return !factProblem(result, answer, tools);
}
export function factProblem(result: string, answer: string, tools: string[]) {
  const actual = facts(result),
    expected = facts(answer);
  if (!actual.size || !expected.size) return "one answer had no facts to check";
  const allAnswer = facts(answer, true),
    allResult = facts(result, true);
  const clipped = tools.some((t) => t.length >= 2000 || t.includes("… (shortened; full result:"));
  const evidence = new Set(tools.flatMap((t) => [...facts(t, true)]));
  for (const x of allAnswer) {
    if (x.startsWith("state:") && !actual.has(x)) return "the recipe left out a state or negation";
    if (x.startsWith("name:") && (evidence.has(x) || clipped) && !allResult.has(x))
      return "the recipe left out a name from the answer";
  }
  const numbers = [...expected].filter((x) => !x.startsWith("state:") && !x.startsWith("name:"));
  if (numbers.filter((x) => actual.has(x)).length < numbers.length * 0.8)
    return "the recipe repeated fewer than 80% of the numbers, amounts, dates and times";
  for (const x of actual) {
    if (allAnswer.has(x)) continue;
    if (x.startsWith("state:")) return "the recipe added a state or negation";
    if (!clipped && evidence.has(x)) continue;
    if (x.startsWith("number:") && supportedCount(x.slice(7), result, clipped ? [answer] : [answer, ...tools])) continue;
    return "the recipe added a fact missing from the answer and tool results";
  }
  return undefined;
}

// Only infer a count from an identical, explicit bullet list under a counted heading.
function supportedCount(n: string, result: string, sources: string[]) {
  if (!/^[1-9]\d?$/.test(n) || Number(n) > 50) return false;
  const bullets = (s: string) => [...s.matchAll(/^\s*[-*•]\s+(.+)$/gm)].map((m) => m[1].trim());
  const items = bullets(result);
  if (items.length !== Number(n) || !new RegExp("^" + n + " [a-z]+s:\\s*$", "im").test(result)) return false;
  return sources.some((s) => JSON.stringify(bullets(s)) === JSON.stringify(items));
}
