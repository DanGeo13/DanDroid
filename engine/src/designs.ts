import { addMessage, getBot } from "./bots.ts";
import { emit } from "./events.ts";
import { notifyUser } from "./notify.ts";
import { homeOf } from "./side-work.ts";
import { collection } from "./store.ts";
import { clip, id as newId, now } from "./util.ts";

/**
 * The design check: before a bot makes a design, the person sees a rough mock-up and every word planned for it. The
 * bot only lists the parts; plain code draws them (ui/src/design-card.tsx), so a draft costs a few hundred words of AI
 * rather than a picture. Wording is fixed right on the card, without an AI. Making pictures and sending to Canva wait
 * until the draft is approved.
 */
const KINDS = ["heading", "subheading", "text", "button", "picture", "shape"] as const;
interface Part { id: string; kind: (typeof KINDS)[number]; text: string; x: number; y: number; w: number; h: number; colour?: string; fill?: string; align?: "left" | "center" | "right" }
export interface Draft {
  id: string; botId: string; title: string; w: number; h: number; background: string; parts: Part[]; style: string;
  status: "waiting" | "changing" | "approved" | "dropped"; version: number; at: string; approvedAt?: string;
}
const store = collection<Draft[]>("designs", []);
const HEX = /^#[0-9a-f]{6}$/i;
/** His OK covers making that one design, soon after. */
const VALID_MS = 2 * 3600_000;

const num = (v: unknown, lo: number, hi: number, or: number) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.min(hi, Math.max(lo, Number(v))) : or);
const words = (v: unknown, n: number) => clip(String(v ?? "").replace(/[ \t]+/g, " ").trim(), n);

function partsFrom(raw: unknown): Part[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error("List the parts of the design: each heading, line of text, button and picture, with where it goes.");
  return raw.slice(0, 40).map((p: any, i) => {
    const kind = KINDS.includes(p?.kind) ? p.kind : "text";
    const text = words(p?.text, 600);
    if (kind !== "shape" && !text) throw new Error(`Part ${i + 1} has no words. Write exactly what it will say, or for a picture, what it will show.`);
    const x = num(p.x, 0, 98, 5), y = num(p.y, 0, 98, 5);
    return { id: `p${i + 1}`, kind, text, x, y, w: num(p.w, 2, 100 - x, 100 - x), h: num(p.h, 1, 100 - y, 10), ...(HEX.test(p.colour) ? { colour: p.colour } : {}), ...(HEX.test(p.fill) ? { fill: p.fill } : {}), ...(["left", "center", "right"].includes(p.align) ? { align: p.align } : {}) };
  });
}

export const getDraft = (id: string) => store.get().find((d) => d.id === id);
export const draftView = (id: string) => {
  const d = getDraft(id);
  return d && { ...d, bot: getBot(d.botId)?.name };
};
const save = (d: Draft) => {
  store.update((l) => {
    const i = l.findIndex((x) => x.id === d.id);
    if (i < 0) l.push(d); else l[i] = d;
    if (l.length > 60) l.splice(0, l.length - 60);
  });
  emit("design.changed", { id: d.id });
};

/** The design_draft tool: a new draft, or a new version of one he asked to change. */
export function propose(botId: string, i: any): string {
  const home = homeOf(botId);
  const was = i?.id ? getDraft(String(i.id)) : undefined;
  if (i?.id && (!was || was.botId !== home)) throw new Error("No such draft. Leave id out for a new design.");
  if (was?.status === "dropped") throw new Error("The person dropped that design. Ask what they'd like instead.");
  const d: Draft = {
    id: was?.id ?? newId("design"), botId: home, title: words(i?.title, 100) || was?.title || "Design",
    w: num(i?.width, 50, 10_000, was?.w ?? 1080), h: num(i?.height, 50, 10_000, was?.h ?? 1080),
    background: HEX.test(i?.background) ? i.background : was?.background ?? "#ffffff", style: words(i?.style, 300) || was?.style || "",
    parts: partsFrom(i?.parts), status: "waiting", version: (was?.version ?? 0) + 1, at: now(),
  };
  save(d);
  const m = addMessage(home, { role: "note", text: `Draft design: ${d.title}`, status: "done", design: { id: d.id } });
  emit("message", { botId: home, message: m });
  void notifyUser({ title: "A design to check", body: d.title, botId: home, priority: "high", source: getBot(home)?.name });
  return `Draft ${d.id} is on the person's screen: a rough mock-up and every word. End your turn now with one short line. Don't make anything yet: you'll be told when it's approved or what to change.`;
}

let send: (botId: string, text: string, instructions: string) => unknown = () => {};
export const onDecision = (fn: typeof send) => { send = fn; };

/** Puts his own wording in. No AI. */
export function reword(id: string, texts: unknown): Draft {
  const d = getDraft(id);
  if (!d) throw new Error("That draft is gone.");
  if (d.status !== "waiting") throw new Error("That draft isn't waiting any more.");
  const given = new Map((Array.isArray(texts) ? texts : []).filter((t: any) => typeof t?.text === "string").map((t: any) => [String(t.id), words(t.text, 600)]));
  // Words he cleared come out of the design.
  const parts = d.parts.flatMap((p) => (!given.has(p.id) ? [p] : given.get(p.id) ? [{ ...p, text: given.get(p.id)! }] : []));
  if (!parts.length) throw new Error("There'd be nothing left in it.");
  const next = { ...d, parts };
  save(next);
  return next;
}

const listed = (d: Draft) => JSON.stringify({ title: d.title, width: d.w, height: d.h, background: d.background, style: d.style || undefined, parts: d.parts.map(({ id: _i, ...p }) => p) });

export function approve(id: string, texts: unknown) {
  const d = { ...reword(id, texts), status: "approved" as const, approvedAt: now() };
  save(d);
  send(d.botId, `The design “${d.title}” is good. Make it.`, `(Approved draft ${d.id}: ${listed(d)}. x, y, w and h are percentages of the page. Make the final from this, with exactly these words and nothing added. Make it once, look it over once, and fix only real mistakes such as cut-off or wrong text. Don't restyle it or try other versions. Then save it where the person's design skill or request says, such as Canva. If it needs a bigger change, call design_draft with this id instead.)`);
}

export function change(id: string, note: unknown, texts: unknown) {
  const what = words(note, 600);
  if (!what) throw new Error("Say what to change.");
  const d = { ...reword(id, texts), status: "changing" as const };
  save(d);
  send(d.botId, `Change the design “${d.title}”: ${what}`, `(Draft ${d.id} as it is now, with any wording the person has already fixed: ${listed(d)}. Call design_draft once with id ${d.id} and the full list of parts, changing only what they asked. Don't make anything yet.)`);
}

export function drop(id: string) {
  const d = getDraft(id);
  if (!d) throw new Error("That draft is gone.");
  save({ ...d, status: "dropped" });
}

// ---- Nothing is made before he has seen it ------------------------------------------------------------------------

const MAKES = /(?:^|_)(?:GENERATE|CREATE|EDIT)_(?:AN?_)?IMAGES?(?:_|$)|IMAGE_(?:GENERATION|EDIT)|TEXT_TO_IMAGE|^CANVA_.*(?:UPLOAD|IMPORT|CREATE|AUTOFILL)/;
function slugs(name: string, input: any): string[] {
  const out = [name.replace(/^composio__/i, "").toUpperCase()];
  for (const t of Array.isArray(input?.tools) ? input.tools : []) out.push(String(t?.tool_slug ?? "").toUpperCase());
  return out;
}
const told = new Map<string, number>();
/**
 * What to do with a call that makes or uploads a design: undefined = go on. Without an approved draft the bot is
 * told to show one; if it tries again (it may be his own photo, or he said to skip it), he is asked.
 */
export function designGate(botId: string, name: string, input: unknown): { say: string } | { ask: string } | undefined {
  if (!slugs(name, input).some((s) => MAKES.test(s))) return;
  const home = homeOf(botId);
  // The latest draft decides: an older OK doesn't cover a newer design that's still waiting.
  const latest = store.get().filter((d) => d.botId === home && d.status !== "dropped").sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (latest?.status === "approved" && Date.now() - Date.parse(latest.approvedAt ?? "") < VALID_MS) return;
  if (latest && latest.status !== "approved" && Date.now() - Date.parse(latest.at) < VALID_MS) return { say: "Not yet: the person hasn't approved the draft on their screen. End your turn; you'll be told when they have." };
  if (Date.now() - (told.get(home) ?? 0) < 30 * 60_000) return { ask: "Make or upload a design you haven't checked" };
  told.set(home, Date.now());
  return { say: "Not yet: the person checks designs first. Call design_draft with every word and where it goes, then end your turn. Only if this is their own finished file, or they said to skip the check, call this again and they'll be asked." };
}

/** Added when a bot opens a skill about making designs, so skills saved earlier follow the same order. */
export const skillNote = (name: string, text: string) =>
  /\b(canva|poster|flyer|banner|graphic design|infographic|social (media )?(post|tile|graphic)s?|invitations?|logo)\b/i.test(`${name} ${text.slice(0, 4000)}`)
    ? "\n\n---\nFrom DanDroid, before the steps above: the person checks every design first. Plan the wording and layout, call design_draft, and end your turn. Do the steps that make, refine or upload it only once they've approved the draft, and then make it once."
    : "";
