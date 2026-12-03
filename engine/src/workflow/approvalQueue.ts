import { collection } from "../store.ts";
import { id, now } from "../util.ts";
import { listBots } from "../bots.ts";
import { requestNeed, settle } from "../approvals.ts";

/**
 * The Approval Queue: a high-risk step (send, buy, sign in, add to calendar) waits here until the person
 * taps Approve / Deny. Items are saved, so they survive the app closing or the phone restarting, and are
 * shown again as cards (on every screen, plus a phone notification) when DanDroid starts.
 */
export interface QueueItem {
  id: string;
  runId: string;
  workflowId: string;
  step: string;
  tool: string;
  /** approve = Approve / Deny; confirm = a question with options (e.g. "Signed in" / "Cancel"). */
  kind: "approve" | "confirm";
  title: string;
  detail: string;
  options?: string[];
  /** Fields you may change before approving (current values), e.g. an email's subject and body. */
  editable?: Record<string, string>;
  /** Your changes, when you approved with edits. */
  edits?: Record<string, string>;
  status: "pending" | "approved" | "denied" | "answered";
  answer?: string;
  createdAt: string;
  settledAt?: string;
}

const queue = collection<QueueItem[]>("wf-approvals", []);
const cards = new Map<string, string>(); // queue id -> card id
/** The card shown for a queue item (so a screen can show the item once, with Edit, instead of also showing its card). */
export const cardOf = (itemId: string) => cards.get(itemId);
type Listener = (item: QueueItem) => void;
let listener: Listener = () => {};
export const onSettled = (fn: Listener) => void (listener = fn);

const owner = () => {
  const bots = listBots();
  return (bots.find((b) => b.pinned && !b.hidden) ?? bots.find((b) => !b.hidden) ?? bots[0])?.id ?? "";
};

function show(item: QueueItem) {
  const { cardId, result } = requestNeed(owner(), {
    kind: item.kind === "approve" ? "approval" : "question",
    title: item.title,
    detail: item.detail,
    options: item.kind === "confirm" ? item.options : undefined,
  });
  cards.set(item.id, cardId);
  void result.then((r) => {
    if (item.kind === "approve") resolveItem(item.id, r.allow ? "approved" : "denied");
    else resolveItem(item.id, "answered", r.answer ?? (r.allow ? item.options?.[0] : "Cancel"));
  });
}

export function enqueue(i: Omit<QueueItem, "id" | "status" | "createdAt">): QueueItem {
  const item: QueueItem = { ...i, id: id("wfq"), status: "pending", createdAt: now() };
  queue.update((all) => {
    all.push(item);
    if (all.length > 300) all.splice(0, all.length - 300);
  });
  show(item);
  return item;
}

/** Settle an item (from its card, or the Approvals API). Returns false if it wasn't pending. */
export function resolveItem(itemId: string, status: "approved" | "denied" | "answered", answer?: string, edits?: Record<string, unknown>): boolean {
  const item = queue.get().find((q) => q.id === itemId);
  if (!item || item.status !== "pending") return false;
  // Only the fields offered for editing, as short text.
  const clean = status === "approved" && edits && item.editable
    ? Object.fromEntries(Object.entries(edits).filter(([k, v]) => k in item.editable! && typeof v === "string" && v !== item.editable![k]).map(([k, v]) => [k, String(v).slice(0, 5000)]))
    : undefined;
  const changed = clean && Object.keys(clean).length ? clean : undefined;
  queue.update((all) => {
    const x = all.find((q) => q.id === itemId)!;
    x.status = status;
    x.answer = answer;
    x.edits = changed;
    x.settledAt = now();
  });
  item.edits = changed;
  const cardId = cards.get(itemId);
  cards.delete(itemId);
  if (cardId) settle(cardId, { allow: status !== "denied", answer });
  listener({ ...item, status, answer });
  return true;
}

export const pendingItems = () => queue.get().filter((q) => q.status === "pending");
export const listQueue = (limit = 100) => queue.get().slice(-limit).reverse();

/** On start-up: show every still-pending item again. */
export function restorePending() {
  for (const item of pendingItems()) if (!cards.has(item.id)) show(item);
}
