import type { Field, How } from "./types.ts";

/** Short ways to write a job in the catalogue. */
const details = (label: string, optional: boolean): Field => ({ id: "details", label, type: "long", ...(optional ? { optional } : {}) });
/** A message to Main, with room for details. */
export const ask = (label: string): How => ({ kind: "ask", fields: [details(label, true)] });
/** A message that makes no sense without the details. */
export const must = (label: string): How => ({ kind: "ask", fields: [details(label, false)] });
/** A message about a picture the person attaches in the chat. */
export const photo = (label: string): How => ({ kind: "ask", fields: [details(label, true)], attach: true });
/** A question DanDroid already answers with plain code (quick/registry.ts). */
export const say = (text: string): How => ({ kind: "say", text });
export const open = (link: string, note: string): How => ({ kind: "open", link, note });

export const REPEATS = ["Once", "Every day", "Weekdays", "Every week", "Every second week", "First of each month"];
/** A reminder that runs by saved code. Weekly ones repeat on the weekday of the chosen date. */
export const remind = (text: string, repeat = "Once", time = "09:00", inDays = 0): How => ({
  kind: "remind",
  fields: [
    { id: "text", label: "Remind me to…", value: text },
    { id: "repeat", label: "How often?", type: "choice", choices: REPEATS, value: repeat },
    { id: "date", label: "Starting on", type: "date", ...(inDays ? { inDays } : {}) },
    { id: "time", label: "At what time?", type: "time", value: time },
  ],
});
export const once = (text: string, time?: string, inDays?: number) => remind(text, "Once", time, inDays);
export const daily = (text: string, time?: string) => remind(text, "Every day", time);
export const weekdays = (text: string, time?: string) => remind(text, "Weekdays", time);
export const weekly = (text: string, time?: string) => remind(text, "Every week", time);
