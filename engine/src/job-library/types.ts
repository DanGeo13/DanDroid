/**
 * The job library: jobs a person can pick from a list. Every job has real code behind it, of one of these kinds:
 *   sum    - worked out here from what they typed (no AI, no internet)
 *   look   - reads what DanDroid already has (calendar, tasks, bills, weather, routines); changes nothing, no AI
 *   do     - saves or sets up something in DanDroid (or adds a calendar event) when the person taps its button (no AI)
 *   remind - sets a reminder that runs saved code (no AI)
 *   say    - a chat message DanDroid answers with plain code (no AI)
 *   open   - opens the DanDroid screen where it's done
 *   ask    - prepares a clear message to Main. The person sees it and taps Send; approvals work as always.
 */
export interface Field {
  id: string;
  label: string;
  type?: "text" | "long" | "number" | "date" | "time" | "choice";
  choices?: string[];
   /** Filled in to start with. */
  value?: string;
  optional?: boolean;
  /** A date that starts this many days from today. */
  inDays?: number;
}
export type Values = Record<string, string>;
/** S needs something set up first; A asks for the person's OK before it acts; F is a feature that starts switched off. */
export type Marks = string;
export type How =
  | { kind: "sum"; fields: Field[]; run: (v: Values, now: Date) => string }
  | { kind: "look"; fields?: Field[]; run: (v: Values, now: Date) => Promise<string> | string }
  | { kind: "do"; button: string; fields: Field[]; run: (v: Values, now: Date) => Promise<string> | string }
  | { kind: "remind"; fields: Field[] }
  | { kind: "say"; text: string }
  | { kind: "open"; link: string; note: string }
  | { kind: "ask"; text?: string; fields?: Field[]; attach?: boolean };
export type Entry = [title: string, how: How, marks?: Marks];
export interface Group { name: string; jobs: Entry[] }
