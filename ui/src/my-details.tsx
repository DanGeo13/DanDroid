import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import { ScreenHeader } from "./nav/header.tsx";

type Field = { key: string; label: string; group: string; type?: string; hint?: string; options?: string[] };
type View = { fields: Field[]; details: Record<string, string>; answers: Record<string, string>; sites: string[] };

/** What DanDroid may type into forms. Kept locked on the phone and never shown to an AI. */
export function MyDetails({ onBack }: { onBack: () => void }) {
  const [v, setV] = useState<View | null>(null);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const show = (x: View) => { setV(x); setEdit(x.details); };
  useEffect(() => void api<View>("my-details").then(show).catch((e) => setError((e as Error).message)), []);
  const save = async (body: unknown, said: string) => {
    setError("");
    try { const x = await api<View>("my-details", { method: "PUT", body }); if ((body as any).details) show(x); else setV(x); toast(said); } catch (e) { setError((e as Error).message); }
  };
  const changed = v && v.fields.some((f) => (edit[f.key] ?? "") !== (v.details[f.key] ?? ""));
  return <>
    <ScreenHeader title="My details" onBack={onBack} />
    <div class="page">
      <p class="help">DanDroid types these into forms for you. They stay locked on this phone, and plain code does the typing, not an AI. If a website shows them back to you on a page, a bot reading that page can see them. DanDroid asks before using them on a site for the first time.</p>
      {v && [...new Set(v.fields.map((f) => f.group))].map((g) => <section class="section" key={g}>
        <h2>{g}</h2>
        {v.fields.filter((f) => f.group === g).map((f) => <div class="field" key={f.key}>
          <label for={`detail-${f.key}`}>{f.label}</label>
          {f.options ? <select id={`detail-${f.key}`} value={edit[f.key] ?? ""} onChange={(e) => setEdit({ ...edit, [f.key]: (e.target as HTMLSelectElement).value })}>
            <option value="">Not set</option>{f.options.map((o) => <option key={o} value={o}>{o}</option>)}
          </select> : <input id={`detail-${f.key}`} autoComplete="off" type={f.type === "number" ? "text" : f.type ?? "text"} inputMode={f.type === "number" ? "numeric" : undefined} placeholder={f.hint} value={edit[f.key] ?? ""} onInput={(e) => setEdit({ ...edit, [f.key]: (e.target as HTMLInputElement).value })} />}
        </div>)}
      </section>)}
      {error && <p role="alert" class="web-bad">{error}</p>}
      {v && <button class="btn" disabled={!changed} onClick={() => void save({ details: Object.fromEntries(v.fields.map((f) => [f.key, edit[f.key] ?? ""])) }, "Saved")}>Save</button>}
      <p class="help">Passwords, card and bank numbers, tax file and licence numbers don't go here. You type those yourself when you take control of a page.</p>
      {v && Object.keys(v.answers).length > 0 && <section class="section">
        <h2>Answers to use again</h2>
        {Object.entries(v.answers).map(([k, a]) => <div class="kv" key={k}><span><strong>{k[0].toUpperCase() + k.slice(1)}</strong><br />{a}</span><button class="btn secondary small" aria-label={`Forget: ${k}`} onClick={() => void save({ forget: k }, "Forgotten")}>Forget</button></div>)}
      </section>}
      {v && v.sites.length > 0 && <section class="section">
        <h2>Sites that may be filled in</h2>
        {v.sites.map((s) => <div class="kv" key={s}><span>{s}</span><button class="btn secondary small" aria-label={`Ask again on ${s}`} onClick={() => void save({ forgetSite: s }, "It will ask next time")}>Ask again</button></div>)}
      </section>}
    </div>
  </>;
}
