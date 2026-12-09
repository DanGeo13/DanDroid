import { fmtLong, localParts } from "../time.ts";
import { overview } from "../payday.ts";
import { weatherView } from "../weather.ts";

export function deterministicRequest(text: string) {
  const request = text.toLowerCase().trim().replace(/[?.!]+$/, "");
  if (/^what(?:'s| is) (?:the )?(?:current )?(?:time|date)(?: now| today)?$/.test(request)) return "clock";
  if (/^(?:check |show (?:me )?)?(?:the )?(?:current )?weather warnings(?: for my plans)?$/.test(request)) return "weather";
  if (/^(?:check |show (?:me )?|list )?(?:my )?upcoming bills$/.test(request)) return "bills";
  if (/^(?:check |find |show (?:me )?)?(?:my )?duplicate calendar events today$/.test(request)) return "duplicates";
}

export function localAnswer(kind: "clock" | "weather" | "bills", now = new Date()) {
  if (kind === "clock") return fmtLong(now);
  if (kind === "weather") {
    const weather = weatherView(now.getTime());
    if (!weather.enabled || weather.stale) return "DanDroid has no current weather warning check. Open Weather to refresh the Bureau of Meteorology feed.";
    if (!weather.placesWithDistrict) return "DanDroid has no saved weather districts for your places. Open Weather to see the Bureau of Meteorology warnings.";
    return weather.affecting.length
      ? `Weather warnings affecting your plans (Bureau of Meteorology, ${weather.checkedAt})\n\n${weather.affecting.map((item) => `- ${item.title}`).join("\n")}`
      : `The last Bureau of Meteorology check found no warnings affecting your saved plans (${weather.checkedAt}).`;
  }
  const on = localParts(now).ymd;
  const after = new Date(now);
  after.setDate(after.getDate() + 14);
  const until = localParts(after).ymd;
  const next = overview(on).expenses.filter((expense) => expense.kind === "bill" && expense.nextDueDate && expense.nextDueDate <= until)
    .sort((a, b) => a.nextDueDate!.localeCompare(b.nextDueDate!));
  if (!next.length) return "Payday has no outstanding bills due within the next 14 days.";
  return `Outstanding bills in Payday, through ${until}\n\n${next.slice(0, 12).map((expense) =>
    `- ${expense.nextDueDate} · ${expense.title} · $${(expense.amountCents / 100).toFixed(2)}`,
  ).join("\n")}${next.length > 12 ? `\n\n${next.length - 12} more are listed in Payday.` : ""}`;
}
