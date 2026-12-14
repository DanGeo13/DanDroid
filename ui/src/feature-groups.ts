/**
 * Settings → AI → Optional features: which group each switch belongs in (plain code, no AI). Every switch the
 * engine offers must be in exactly one group; engine/test/settings-switches.test.mjs checks it, so a new switch
 * can't silently go missing from the screen.
 */
export interface FeatureGroup {
  id: string;
  title: string;
  /** One plain line under the title. */
  about: string;
  names: string[];
  /** Shown when the group's switches need another setting first. */
  needs?: { text: string; target: string; button: string };
  /** Words every switch in the group repeats (said once by the group instead), trimmed from labels and notes. */
  trim?: { label?: RegExp; note?: RegExp };
}

export const FEATURE_GROUPS: FeatureGroup[] = [
  { id: "screens", title: "Extra screens", about: "Approvals, Memory and Usage screens, with swipe gestures.", names: ["ui.nebula", "ui.pant"] },
  { id: "automations", title: "Automations and check-ins", about: "What DanDroid may do by itself, and jobs you give your bots.", names: ["proactive.codo", "proactive.heartbeats", "agent.workList"] },
  {
    id: "decisions",
    title: "On-phone decisions",
    about: "Let the free on-phone Decision model sort mail, replies, events, spending, traffic and chat notes.",
    names: ["decisions.checkinMail", "decisions.replyDesk", "decisions.prep", "decisions.unusualSpending", "decisions.travel", "decisions.conversations"],
    needs: { text: "These only work with Decision Intelligence on and a Decision model chosen.", target: "decision-intelligence", button: "Open Decision Intelligence" },
    trim: { label: /^Decisions: /, note: /^With Decision Intelligence on and a Decision model chosen, / },
  },
  { id: "compare", title: "Comparing options", about: "Bots compare options against your budget, with the working shown.", names: ["decisions.compare", "decisions.paydayBudget"] },
  { id: "memory", title: "Memory", about: "How much of what your bots know is sent with each message, and where it's kept.", names: ["memory.eidetic", "memory.lettaCoreBlock", "memory.gbrain", "memory.mcpService"] },
  { id: "experiments", title: "Experiments", about: "Things that may not work on every phone. Off unless you switch them on.", names: ["prowlarr.builtin"] },
  { id: "savings", title: "Saving AI use", about: "Ways to send the AI less. With these off, DanDroid works exactly as before.", names: ["mastra.responseCache", "compress.contextGuru", "compress.layerCache"] },
];

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
/** A switch's label and note as shown inside its group (without the words the group already says). */
export function shown(g: FeatureGroup, f: { label: string; note: string }) {
  return { label: cap(g.trim?.label ? f.label.replace(g.trim.label, "") : f.label), note: cap(g.trim?.note ? f.note.replace(g.trim.note, "") : f.note) };
}

/** Groups with the engine's switches filled in; anything not in a group lands in "Other" so it's never hidden. */
export function groupFeatures<T extends { name: string; available: boolean }>(features: T[]) {
  const ready = features.filter((f) => f.available);
  const groups = FEATURE_GROUPS.map((g) => ({ ...g, items: g.names.map((n) => ready.find((f) => f.name === n)).filter((f): f is T => Boolean(f)) })).filter((g) => g.items.length);
  const placed = new Set(FEATURE_GROUPS.flatMap((g) => g.names));
  const other = ready.filter((f) => !placed.has(f.name));
  if (other.length) groups.push({ id: "other", title: "Other", about: "Switches not yet sorted into a group.", names: other.map((f) => f.name), items: other });
  return { groups, planned: features.filter((f) => !f.available) };
}
