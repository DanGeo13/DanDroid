import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import type { Msg } from "./types.ts";

const meanings = {
  quick: "greetings, reminders, one-line answers",
  everyday: "writing, summaries, plans for the day",
  hard: "coding, long documents, careful preparation",
  deep: "research, strategy, term plans",
};
type Tier = keyof typeof meanings;
type Slot = { model?: string; effort?: string };
type Slots = Partial<Record<Tier, Slot>>;
type List = { at?: number; error?: string; models: {
  id: string; name: string; description: string; efforts: { effort: string }[];
}[] };
type Brain = { slots: Slots; list: List; recent: (NonNullable<Msg["route"]> & { at: string })[] };
const title = (tier: string) => tier[0].toUpperCase() + tier.slice(1);

export function AiBrain() {
  const [brain, setBrain] = useState<Brain>();
  const [signedIn, setSignedIn] = useState(false);
  const [why, setWhy] = useState<Partial<Record<Tier, string>>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNote("");
    try { await action(); }
    catch (e) { setNote((e as Error).message); }
    finally { setBusy(false); }
  }

  function load() {
    return run(async () => {
      const [data, subs] = await Promise.all([api<Brain>("ai-brain"), api<{ id: string; stage: string }[]>("subs")]);
      const connected = subs.some(s => s.id === "chatgpt" && s.stage === "signed-in");
      setSignedIn(connected);
      setBrain(data);
      if (connected) setBrain({ ...data, list: await api<List>("ai-brain/models") });
    });
  }
  useEffect(() => { void load(); }, []);
  if (!brain) return <p role="status">{note || "Loading…"} {note && <button class="btn" onClick={load}>Try again</button>}</p>;
  const { slots, list, recent } = brain;
  const refresh = () => run(async () => {
    setBrain({ ...brain, list: await api<List>("ai-brain/models?refresh=1") });
    setWhy({});
  });
  const fill = () => run(async () => {
    const proposal = await api<{ slots: Slots; why: typeof why }>("ai-brain/propose", { method: "POST" });
    setBrain({ ...brain, slots: proposal.slots });
    setWhy(proposal.why);
  });
  const save = () => run(async () => {
    const saved = await api<{ slots: Slots }>("ai-brain", { method: "PUT", body: { slots } });
    setBrain({ ...brain, slots: saved.slots });
    setWhy({});
    setNote("Saved.");
  });

  return <>
    <p class="help">For bots set to Smart, DanDroid picks a model and how hard it thinks for each request. Simple things use Quick; coding and research use Hard or Deep. It never asks an AI to decide: it's a fast rule.</p>
    {!signedIn ? <p>Sign in to ChatGPT in Settings → AI first.</p> : <>
      <p class="help">{list.at ? `Models from your ChatGPT plan, checked ${new Date(list.at).toLocaleString()}.` : "No model list yet. You can type model names below."}</p>
      {list.error && <p role="alert">{list.error}</p>}
      <button class="btn" disabled={busy} onClick={refresh}>Check again</button>{" "}
      {!!list.models.length && <button class="btn" disabled={busy} onClick={fill}>Fill in for me</button>}
      {Object.values(why).some(Boolean) && <p role="status">Check these, then Save.</p>}
      {(Object.keys(meanings) as Tier[]).map(tier => {
        const slot = slots[tier] ?? {};
        const model = list.models.find(m => m.id === slot.model);
        const change = (next: Slot) => {
          setBrain({ ...brain, slots: { ...slots, [tier]: next } });
          setWhy({ ...why, [tier]: undefined });
          setNote("");
        };
        const missing = !!slot.model && !!list.models.length && !model;
        const unsupported = slot.effort && !model?.efforts.some(e => e.effort === slot.effort);
        return <div class="section" key={tier}>
          <h2>{title(tier)}</h2>
          <p class="help">{meanings[tier]}</p>
          <div class="field">
            <label for={tier}>{title(tier)} model</label>
            {list.models.length ? <select id={tier} disabled={busy} value={slot.model ?? ""} onChange={e => change({ model: e.currentTarget.value })}>
              <option value="">Uses the next slot down</option>
              {missing && <option disabled value={slot.model}>{slot.model} (unavailable)</option>}
              {list.models.map(m => <option value={m.id}>{m.name}</option>)}
            </select> : <input id={tier} disabled={busy} maxLength={100} value={slot.model ?? ""} placeholder="Uses the next slot down" onInput={e => change({ model: e.currentTarget.value })} />}
            {model && <p class="help">{model.description}</p>}
          </div>
          <div class="field">
            <label for={tier + "-effort"}>{title(tier)} effort</label>
            <select id={tier + "-effort"} disabled={busy || (!unsupported && !model?.efforts.length)} value={slot.effort ?? ""}
              onChange={e => change({ ...slot, effort: e.currentTarget.value })}>
              {unsupported && <option disabled value={slot.effort}>{slot.effort} (unavailable)</option>}
              <option value="">Automatic</option>
              {model?.efforts.map(e => <option value={e.effort}>{e.effort}</option>)}
            </select>
          </div>
          {why[tier] && <p class="help">{why[tier]}</p>}
        </div>;
      })}
      <button class="btn primary" disabled={busy} onClick={save}>Save</button>
      <p role="status">{note}</p>
    </>}
    <details class="row-detail">
      <summary>Recent choices</summary>
      {!recent.length && <p>No choices yet.</p>}
      {recent.map(r => <p class="help">{new Date(r.at).toLocaleString()} · {title(r.tier)} · {r.effort || "automatic"} effort · {r.reason}{r.escalatedFrom && " · checked again"}</p>)}
    </details>
  </>;
}
