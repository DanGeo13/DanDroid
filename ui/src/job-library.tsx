/**
 * Things to ask: every job in the engine's job library (engine/src/job-library). Search or pick a group, tap a job, fill in
 * what it needs. Plain-code jobs answer here; the others put a message in Main's message box to read and send.
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { copyText } from "./actions.tsx";
import { IconArrow, IconSearch } from "./icons.tsx";
import { ScreenHeader } from "./nav/header.tsx";

type Field = { id: string; label: string; type?: string; choices?: string[]; value?: string; optional?: boolean; inDays?: number };
type Job = { id: string; title: string; kind: string; marks: string; noAi: boolean; fields: Field[]; link?: string; note?: string; attach?: boolean; button?: string };
type Group = { name: string; jobs: Job[] };

// Kept while the app is open, so Back returns to the same place.
const kept = { q: "", group: "", noAi: false };
const GO: Record<string, string> = { sum: "Work it out", look: "Check", remind: "Set reminder", say: "Put it in the chat", ask: "Put it in the chat" };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function JobRow({ job, use, openLink }: { job: Job; use: (text: string) => void; openLink: (link: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [answer, setAnswer] = useState("");
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(job.fields.map((f) => [f.id, f.value ?? (job.kind === "remind" && f.type === "date" ? ymd(new Date(Date.now() + (f.inDays ?? 0) * 86_400_000)) : "")])));
  const run = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    setAnswer("");
    try {
      const r = await api<{ text?: string; chat?: string }>("job-library/run", { body: { id: job.id, values: v } });
      if (r.chat) use(r.chat);
      else setAnswer(r.text ?? "");
    } catch (x) {
      setError((x as Error).message);
    }
    setBusy(false);
  };
  const box = `job-${job.id.replace(/[^a-z0-9]/g, "-")}`;
  return <div class="job-row">
    <button class="set-row" aria-expanded={open} aria-controls={box} onClick={() => setOpen(!open)}>
      <span class="set-what"><span class="name">{job.title}</span>{job.noAi ? <small>No AI</small> : job.kind === "open" ? <small>Opens a screen</small> : null}</span>
    </button>
    {open ? <form id={box} class="job-form" onSubmit={(e) => void run(e)}>
      {job.kind === "open" ? <>
        <p>{job.note}</p>
        <button type="button" class="btn" onClick={() => openLink(job.link!)}>Open</button>
      </> : <>
        {job.fields.map((f) => {
          const set = (e: Event) => setV({ ...v, [f.id]: (e.currentTarget as HTMLInputElement).value });
          return <label class="job-field" key={f.id}>
            <span>{f.label}{f.optional && !/leave empty|anything/i.test(f.label) ? " (if you like)" : ""}</span>
            {f.type === "long" ? <textarea rows={3} value={v[f.id]} onInput={set} />
              : f.type === "choice" ? <select value={v[f.id]} onChange={set}>{f.choices!.map((c) => <option key={c}>{c}</option>)}</select>
              : <input type={f.type === "date" || f.type === "time" ? f.type : "text"} inputMode={f.type === "number" ? "decimal" : undefined} value={v[f.id]} onInput={set} />}
          </label>;
        })}
        {job.attach ? <p class="help">Attach the picture in the chat before you send.</p> : null}
        {job.marks.includes("S") ? <p class="help">This needs something set up first, such as a connected app.</p> : null}
        {job.marks.includes("F") ? <p class="help">This starts switched off. Main can turn it on.</p> : null}
        <button class="btn" disabled={busy}>{busy ? "Working…" : job.button ?? GO[job.kind]}</button>
      </>}
      {error ? <p role="alert">{error}</p> : null}
      {answer ? <div role="status">
        <pre class="job-answer">{answer}</pre>
        <button type="button" class="btn secondary" onClick={() => void copyText(answer)}>Copy</button>
      </div> : null}
    </form> : null}
  </div>;
}

export function JobLibrary({ onBack, use, openLink }: { onBack: () => void; use: (text: string) => void; openLink: (link: string) => void }) {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [problem, setProblem] = useState("");
  const [q, setQ] = useState(kept.q);
  const [group, setGroup] = useState(kept.group);
  const [noAi, setNoAi] = useState(kept.noAi);
  const [more, setMore] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const load = () => {
    setProblem("");
    api<Group[]>("job-library").then(setGroups, (e) => setProblem((e as Error).message));
  };
  useEffect(load, []);
  useEffect(() => { Object.assign(kept, { q, group, noAi }); setMore(false); }, [q, group, noAi]);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const listing = Boolean(words.length || group || noAi);
  const found = useMemo(() => (groups ?? []).filter((g) => !group || g.name === group)
    .flatMap((g) => g.jobs.filter((j) => (!noAi || j.noAi) && words.every((w) => `${g.name} ${j.title}`.toLowerCase().includes(w)))), [groups, q, group, noAi]);
  const total = (groups ?? []).reduce((n, g) => n + g.jobs.length, 0);
  const pick = (name: string) => { setGroup(name); page.current?.scrollTo?.({ top: 0 }); };
  return <>
    <ScreenHeader title={group || "Things to ask"} onBack={() => (group ? pick("") : onBack())} />
    <div class="page" ref={page}>
      <div class="search"><IconSearch /><input type="search" value={q} onInput={(e) => setQ(e.currentTarget.value)} placeholder={group ? "Search this group" : "Search every job"} aria-label="Search jobs" /></div>
      <div class="chips"><button class={`chip ${noAi ? "on" : ""}`} aria-pressed={noAi} onClick={() => setNoAi(!noAi)}>No AI only</button></div>
      {problem ? <p role="alert">{problem} <button class="btn" onClick={load}>Try again</button></p> : !groups ? <p class="muted" role="status">Loading…</p> : !listing ? <>
        <p class="help">{total.toLocaleString()} jobs. Tap one to run it, or to put it in the chat for you to send.</p>
        <div class="job-list">{groups.map((g) => <button class="set-row" key={g.name} onClick={() => pick(g.name)}>
          <span class="set-what"><span class="name">{g.name}</span><small>{g.jobs.length} jobs</small></span><IconArrow />
        </button>)}</div>
      </> : <>
        <p class="help" role="status">{found.length ? `${found.length} ${found.length === 1 ? "job" : "jobs"}` : "No jobs match. Try another word, or just ask Main."}</p>
        <div class="job-list">{found.slice(0, more ? undefined : 80).map((j) => <JobRow key={j.id} job={j} use={use} openLink={openLink} />)}</div>
        {!more && found.length > 80 ? <button class="btn secondary" onClick={() => setMore(true)}>Show all {found.length}</button> : null}
      </>}
    </div>
  </>;
}
