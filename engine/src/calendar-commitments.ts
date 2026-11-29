import { requestOneTimeApproval } from "./approvals.ts";
import { listBots } from "./bots.ts";
import { findLinkedEvent, getDestination, prepareLinkedEvent, type NewEvent } from "./calendar.ts";
import { collection } from "./store.ts";
import { fmtLong } from "./time.ts";

export class CommitmentInputError extends Error {}

type Appointment = {
  id: string;
  event: NewEvent;
  target: { accountId: string; calendarId: string; name: string };
  status: "pending" | "verifying" | "synced" | "needs-attention";
  checks: number;
  detail?: string;
  eventId?: string;
  link?: string;
};

const store = collection<Record<string, Appointment>>("calendar-commitments", {});
const drafts = new Map<string, { cardId: string; fingerprint: string }>();
let running = false;
const retryMs = 30_000;

function text(value: unknown, label: string, limit: number, optional = false) {
  if (optional && (value === undefined || value === "")) return undefined;
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit || /[\x00-\x1f]/.test(value)) {
    throw new CommitmentInputError(`Enter a valid ${label}.`);
  }
  return value.trim();
}

function save(appointment: Appointment) {
  store.set({ ...store.get(), [appointment.id]: appointment });
  store.flush();
}

export function committedAppointments() {
  return Object.values(store.get()).map(({ target, ...appointment }) => ({ ...appointment, calendar: target.name }));
}

export function reviewAppointment(raw: unknown) {
  const input = raw as Record<string, unknown> | null;
  const id = text(input?.id, "appointment identifier", 64)!;
  if (!/^[a-f0-9]{32}$/.test(id)) throw new CommitmentInputError("Invalid appointment identifier.");
  const summary = text(input?.summary, "appointment title", 120)!;
  const start = text(input?.start, "start time", 35)!;
  const location = text(input?.location, "venue or meeting link", 240, true);
  const durationMinutes = input?.durationMinutes;
  const date = new Date(start);
  if (!/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(start) || !Number.isFinite(date.getTime()) || date.toISOString() !== start) {
    throw new CommitmentInputError("Choose a valid appointment start time.");
  }
  if (typeof durationMinutes !== "number" || !Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 480) {
    throw new CommitmentInputError("Choose a duration between 5 and 480 minutes.");
  }
  const destination = getDestination();
  if (!destination) throw new CommitmentInputError("Choose a destination in Settings → Connected apps → Calendars.");
  if ((input?.accountId !== undefined || input?.calendarId !== undefined) &&
      (input?.accountId !== destination.accountId || input?.calendarId !== destination.calendarId)) {
    throw new CommitmentInputError("The destination calendar changed. Open Arrange a time again to check it.");
  }
  const target = { accountId: destination.accountId, calendarId: destination.calendarId, name: destination.name };
  const event = { summary, start, location, durationMinutes };
  const fingerprint = JSON.stringify({ event, target });
  const existing = store.get()[id];
  if (existing) {
    if (JSON.stringify({ event: existing.event, target: existing.target }) !== fingerprint) throw new CommitmentInputError("This appointment has already been saved.");
    return { saved: true };
  }
  const prior = drafts.get(id);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new CommitmentInputError("Finish or decline the existing approval first.");
    return { cardId: prior.cardId };
  }
  const bots = listBots();
  const bot = bots.find((item) => item.pinned && !item.hidden) ?? bots.find((item) => !item.hidden);
  if (!bot) throw new CommitmentInputError("A bot is needed to show the approval card.");
  const detail = [
    summary, `Starts: ${fmtLong(date)}`, `Duration: ${durationMinutes} minutes`,
    `Location: ${location ?? "None supplied"}`, `Google Calendar: ${target.name} (${destination.accountAlias})`,
    "Save to DanDroid and sync to this calendar when it’s available.",
  ].join("\n");
  const approval = requestOneTimeApproval(bot.id, "Save this appointment", detail, AbortSignal.timeout(10 * 60_000));
  drafts.set(id, { cardId: approval.cardId, fingerprint });
  void approval.result.then(({ allow }) => {
    drafts.delete(id);
    if (!allow) return;
    save({ id, event, target, status: "pending", checks: 0 });
    void syncAppointments();
  }).catch((error) => console.error("Could not save approved appointment", error));
  return { cardId: approval.cardId };
}

async function syncOne(appointment: Appointment) {
  const { event, target, id } = appointment;
  const marker = `DanDroid appointment ${id}`;
  const existing = await findLinkedEvent(event, target, marker);
  if (existing) {
    save({ ...appointment, eventId: existing.eventId, link: existing.link, status: existing.matches ? "synced" : "needs-attention",
      detail: existing.matches ? undefined : "The calendar entry was found, but its details differ." });
    return;
  }
  if (appointment.status !== "pending") {
    const checks = appointment.checks + 1;
    save({ ...appointment, checks, status: checks >= 3 ? "needs-attention" : "verifying",
      detail: "DanDroid is checking the calendar before making any further changes." });
    return;
  }
  const create = await prepareLinkedEvent(event, target, marker);
  // A crash or a lost response can happen after Google has accepted the write.
  // Persist the attempt first and only look it up on later runs.
  const verifying = { ...appointment, status: "verifying" as const };
  save(verifying);
  try {
    await create();
  } catch {
    // The response alone cannot tell us whether the write was applied.
  }
  await syncOne(verifying);
}

async function syncAppointments() {
  if (running) return;
  running = true;
  try {
    for (const appointment of Object.values(store.get())) {
      if (appointment.status !== "pending" && appointment.status !== "verifying") continue;
      try {
        await syncOne(appointment);
      } catch {
        // When reading fails, leave the current durable state for the next run.
      }
    }
  } finally {
    running = false;
  }
}

export function recheckAppointment(id: string) {
  const appointment = store.get()[id];
  if (!appointment) throw new CommitmentInputError("No such appointment.");
  if (appointment.status === "needs-attention") save({ ...appointment, status: "verifying", checks: 0 });
  void syncAppointments();
}

export function startCommitmentSync() {
  void syncAppointments();
  setInterval(() => void syncAppointments(), retryMs).unref();
}
