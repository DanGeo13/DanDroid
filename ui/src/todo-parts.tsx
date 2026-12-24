/** What Tasks (tasks.tsx) and the day card in Main's chat (day-card.tsx) share: the shapes, and how a task is going. */
import { IconCheck } from "./icons.tsx";
import type { Offer } from "./offers.tsx";

export type WorkState = "started" | "working" | "needs-you" | "ready" | "stopped";
export interface Todo {
  id: string; title: string; note?: string; source: "you" | "suggested"; why?: string; by?: string; important: boolean; due?: string; startedAt?: string;
  /** How the work is really going (engine/src/todos.ts workOn). */
  work?: { state: WorkState; steps: { text: string; done: boolean }[]; earlier: number };
}
export interface Suggestion { id: string; title: string; why: string; by?: string; kind: "task" | "reply"; replyId?: string; /** Someone asked for it in a message. */ asked?: boolean; due?: string }
export interface TodoView { important: Todo[]; olderImportant: number; suggested: Suggestion[]; canWait: Todo[]; doneToday: Todo[]; needsYou: number }

type Preview<T> = { count: number; items: T[] };
export type Head = { id: string; title: string; detail: string; why: string; remembered?: { text: string; from: string }; source: string; at: string; action: { label: string; link?: string; botId?: string }; alertIds: string[] };
export type Feed = {
  name: string;
  replies: Preview<{ id: string; sender: string; app: string; text: string }> | null;
  tasks: Preview<{ id: string; title: string }> | null;
  offers: Offer[] | null;
  headsUp: Head[] | null;
  work: { id: string; title: string; status: string; needsYou: boolean; nextCheckAt?: string }[] | null;
  briefs: { id: string; date: string }[] | null;
};

const STATE: Record<WorkState, string> = { started: "Started", working: "Working on it", "needs-you": "Needs you", ready: "Ready for you to check", stopped: "Didn't finish" };

/** The words for how a task is going, with its mark. The words always carry the meaning; the colour only helps. */
export const WorkWord = ({ state }: { state: WorkState }) => (
  <span class={`work-word ${state}`}>
    <span class="work-mark" aria-hidden="true">{state === "ready" ? <IconCheck /> : null}</span>
    {STATE[state]}
  </span>
);
