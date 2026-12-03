import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { IconBack } from "./icons.tsx";
import { useFlag } from "./flags.ts";
import { PullToRefresh, Sheet, SwipeRow } from "./mobile.tsx";
import { CardView } from "./chat.tsx";

/**
 * Approvals (Phase 4): everything waiting on you in one list — bots asking to do something, questions, and
 * automation steps. Approve / Reject (or swipe right / left with gestures on); automation steps also have Edit.
 * Nothing here acts by itself: every item is your answer.
 */
type Card = { id: string; kind: "approval" | "question"; botId: string; title: string; detail: string; toolLabel?: string; options?: string[]; createdAt: string };
type Waiting = { id: string; title: string; detail: string; kind: "approve" | "confirm"; options?: string[]; editable?: Record<string, string>; createdAt: string; cardId: string | null };
type Item = { key: string; source: "bot" | "automation"; title: string; detail: string; question: boolean; options?: string[]; editable?: Record<string, string>; createdAt: string; botName?: string; card?: Card; wf?: Waiting };

const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export function Approvals({ onBack }: { onBack: () => void }) {
  const gestures = useFlag("ui.pant");
  const [items, setItems] = useState<Item[] | null>(null);
  const [editing, setEditing] = useState<Item | null>(null);
  const [vals, setVals] = useState<Record<string, string>>({});
  const load = async () => {
    const [cards, auto, st] = await Promise.all([api<Card[]>("cards"), api<{ waiting: Waiting[] }>("automations").catch(() => ({ waiting: [] as Waiting[] })), api<{ bots: { id: string; name: string }[] }>("state").catch(() => ({ bots: [] }))]);
    const names = Object.fromEntries(st.bots.map((b) => [b.id, b.name]));
    const wfCards = new Set(auto.waiting.map((w) => w.cardId).filter(Boolean));
    const list: Item[] = [
      ...auto.waiting.map((w) => ({ key: `wf:${w.id}`, source: "automation" as const, title: w.title, detail: w.detail, question: w.kind === "confirm", options: w.options, editable: w.editable, createdAt: w.createdAt, wf: w })),
      ...cards.filter((c) => !wfCards.has(c.id)).map((c) => ({ key: `card:${c.id}`, source: "bot" as const, title: c.title, detail: c.detail, question: c.kind === "question", options: c.options, createdAt: c.createdAt, botName: names[c.botId], card: c })),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    setItems(list);
  };
  useEffect(() => {
    void load().catch(() => setItems([]));
    const t = setInterval(() => void load().catch(() => {}), 5000);
    return () => clearInterval(t);
  }, []);

  const answer = async (it: Item, a: { allow?: boolean; answer?: string; edits?: Record<string, string> }) => {
    try {
      if (it.wf) await api(`goals/approvals/${it.wf.id}`, { body: a.answer !== undefined ? { answer: a.answer } : { approve: Boolean(a.allow), ...(a.edits ? { edits: a.edits } : {}) } });
      else if (it.card) await api(`cards/${it.card.id}`, { body: a.answer !== undefined ? { allow: true, answer: a.answer } : { allow: Boolean(a.allow) } });
      toast(a.answer !== undefined ? "Answered" : a.allow ? (a.edits ? "Approved with changes" : "Approved") : "Rejected");
      setItems((l) => l?.filter((x) => x.key !== it.key) ?? null);
      void load().catch(() => {});
    } catch (e) {
      toast((e as Error).message || "That didn't work");
    }
  };

  return (
    <>
      <div class="topbar">
        <button class="icon-btn" onClick={onBack} aria-label="Back"><IconBack /></button>
        <h1><span>Approvals<span class="sub">{items ? (items.length ? `${items.length} waiting for you` : "Nothing waiting") : "Loading…"}</span></span></h1>
        <button class="btn secondary small" onClick={() => void load()}>Refresh</button>
      </div>
      <div class="page plan-page">
        <PullToRefresh enabled={gestures} onRefresh={load}>
          {gestures && items?.length ? <p class="help">Swipe right to approve, left to reject — or use the buttons.</p> : null}
          {items && !items.length ? <p class="muted">Nothing needs you right now. When a bot or an automation wants to do something that needs your OK, it shows up here.</p> : null}
          {items?.map((it) => (
            <SwipeRow key={it.key} enabled={gestures && !it.question} rightLabel="Approve" leftLabel="Reject" onRight={() => void answer(it, { allow: true })} onLeft={() => void answer(it, { allow: false })}>
              {it.card ? (
                <div>
                  <small class="muted">{it.botName ?? "Bot"} · {ago(it.createdAt)}</small>
                  <CardView card={it.card as any} onDone={() => (setItems((l) => l?.filter((x) => x.key !== it.key) ?? null), void load().catch(() => {}))} onError={(e) => toast((e as Error).message || "That didn't work")} />
                </div>
              ) : (
              <div class="card">
                <p style={{ margin: 0 }}>
                  <small class="muted">{it.source === "automation" ? "Automation" : it.botName ?? "Bot"} · {ago(it.createdAt)}</small>
                </p>
                <p style={{ margin: ".2rem 0" }}><strong>{it.title}</strong></p>
                {it.detail ? <p class="muted" style={{ whiteSpace: "pre-wrap", margin: ".2rem 0 .5rem" }}>{it.detail}</p> : null}
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  {it.question ? (
                    (it.options?.length ? it.options : ["OK"]).map((o) => <button key={o} class="btn secondary small" onClick={() => void answer(it, { answer: o })}>{o}</button>)
                  ) : (
                    <>
                      <button class="btn small" onClick={() => void answer(it, { allow: true })}>Approve</button>
                      <button class="btn secondary small" onClick={() => void answer(it, { allow: false })}>Reject</button>
                      {it.editable ? <button class="btn secondary small" onClick={() => (setVals({ ...it.editable }), setEditing(it))}>Edit</button> : null}
                    </>
                  )}
                </div>
              </div>
              )}
            </SwipeRow>
          ))}
        </PullToRefresh>
      </div>
      {editing ? (
        <Sheet title="Edit, then approve" gestures={gestures} onClose={() => setEditing(null)}>
          <p class="muted" style={{ marginTop: 0 }}>{editing.title}</p>
          {Object.keys(editing.editable ?? {}).map((k) => (
            <label key={k} style={{ display: "block", marginBottom: "8px" }}>
              <span class="muted">{k}</span>
              {k === "body" ? (
                <textarea rows={6} value={vals[k]} onInput={(e) => setVals({ ...vals, [k]: (e.target as HTMLTextAreaElement).value })} />
              ) : (
                <input value={vals[k]} onInput={(e) => setVals({ ...vals, [k]: (e.target as HTMLInputElement).value })} />
              )}
            </label>
          ))}
          <div style={{ display: "flex", gap: "6px" }}>
            <button class="btn" onClick={() => (void answer(editing, { allow: true, edits: vals }), setEditing(null))}>Approve with changes</button>
            <button class="btn secondary" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}
