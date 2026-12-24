/**
 * Apps and skills: one catalogue of what DanDroid can reach (connected apps) and what it knows how to do (skills).
 * One search covers yours and everything you could add. Opened from the top of every tab.
 */
import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";
import type { Skill } from "./add-sheet.tsx";
import { APP_STATUS, connectApp, type AppList } from "./connected-apps.tsx";
import { IconArrow, IconLink, IconPlus, IconRules, IconSearch, IconWrench } from "./icons.tsx";
import { ScreenHeader } from "./nav/header.tsx";
import type { Route } from "./nav/registry.ts";

type Kit = { slug: string; name: string; description?: string; logo?: string };
type Repo = { repo: string; description?: string; stars?: number | null };
type Show = "all" | "apps" | "skills";
const fail = (e: unknown) => toast(`⚠️ ${(e as Error).message}`);

function SkillRow({ s, use, changed }: { s: Skill; use: () => void; changed: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await api(`skills/${encodeURIComponent(s.name)}`, { method: "DELETE" });
      changed();
    } catch (e) {
      fail(e);
    }
    setBusy(false);
  };
  return <div class="hub-item">
    <button class="set-row" aria-expanded={open} onClick={() => setOpen(!open)}>
      <IconRules />
      <span class="set-what"><span class="name">{s.name}</span><small class={open ? undefined : "one-line"}>{s.description}</small></span>
    </button>
    {open ? <div class="head-actions">
      <button class="btn small" onClick={use}>Use in chat</button>
      <button class="btn small secondary" disabled={busy} onClick={() => void remove()} aria-label={`Remove ${s.name}`}>Remove</button>
    </div> : null}
  </div>;
}

export function Hub({ onBack, go, use }: { onBack: () => void; go: (r: Route) => void; use: (text: string) => void }) {
  const [apps, setApps] = useState<AppList | null>(null);
  const [problem, setProblem] = useState("");
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [show, setShow] = useState<Show>(kept.show);
  const [q, setQ] = useState(kept.q);
  const [kits, setKits] = useState<Kit[] | null>(null);
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [inside, setInside] = useState<{ repo: string; skills: string[] } | null>(null);
  const [busy, setBusy] = useState("");
  const [errors, setErrors] = useState<{ apps?: string; skills?: string }>({});
  const loadApps = () => void api<AppList>("connected-apps").then((l) => (setApps(l), setProblem(l.problem ?? "")), (e) => setProblem((e as Error).message));
  const loadSkills = () => void api<Skill[]>("skills").then(setSkills, (e) => (setSkills([]), fail(e)));
  useEffect(() => {
    loadApps();
    loadSkills();
    window.addEventListener("dandroid-apps", loadApps);
    return () => window.removeEventListener("dandroid-apps", loadApps);
  }, []);
  useEffect(() => void ((kept.q = q), (kept.show = show)), [q, show]);

  const term = q.trim();
  const linked = Boolean(apps?.composio);
  // Things you could add, looked up as you type (only then: it asks Composio and GitHub).
  useEffect(() => {
    setKits(null);
    setRepos(null);
    setInside(null);
    setErrors({});
    if (term.length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      const missed = (what: "apps" | "skills") => (e: unknown) => live && setErrors((x) => ({ ...x, [what]: `Couldn't search: ${(e as Error).message}` }));
      if (show !== "skills" && linked) void api(`composio/toolkits?search=${encodeURIComponent(term)}`).then((r) => live && setKits(r.items.slice(0, 12)), missed("apps"));
      if (show !== "apps") void api<Repo[]>(`skills/market?q=${encodeURIComponent(term)}`).then((r) => live && setRepos(r.slice(0, 8)), missed("skills"));
    }, 400);
    return () => { live = false; clearTimeout(t); };
  }, [term, show, linked]);

  const has = (text: string) => !term || text.toLowerCase().includes(term.toLowerCase());
  const mine = (apps?.apps ?? []).filter((a) => has(a.name));
  const known = (skills ?? []).filter((s) => has(`${s.name} ${s.description}`));
  const connected = (apps?.apps ?? []).filter((a) => a.accounts.some((x) => x.status === "connected")).length;
  const add = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try { await fn(); } catch (e) { fail(e); }
    setBusy("");
  };
  const counts = [apps && `${connected} ${connected === 1 ? "app" : "apps"} connected`, skills && `${skills.length} ${skills.length === 1 ? "skill" : "skills"}`].filter(Boolean).join(", ");
  const more = (icon: preact.ComponentChildren, name: string, note: string, tab: string) => (
    <button class="set-row" onClick={() => go({ kind: "settings", tab })}>
      {icon}<span class="set-what"><span class="name">{name}</span><small>{note}</small></span><span class="chev"><IconArrow /></span>
    </button>
  );
  return <>
    <ScreenHeader title="Apps and skills" sub={counts || undefined} onBack={onBack} />
    <div class="page hub">
      <label class="search more-search">
        <IconSearch />
        <input type="text" inputMode="search" enterKeyHint="search" value={q} onInput={(e) => setQ(e.currentTarget.value)} placeholder="Search, or find something new" aria-label="Search apps and skills" />
      </label>
      <div class="seg" role="group" aria-label="Show">
        {(["all", "apps", "skills"] as const).map((x) => <button key={x} class={show === x ? "on" : ""} aria-pressed={show === x} onClick={() => setShow(x)}>{{ all: "All", apps: "Apps", skills: "Skills" }[x]}</button>)}
      </div>
      {show !== "skills" ? <section aria-label="Your apps">
        <h2 class="set-title">Your apps</h2>
        <div class="section set-rows">
          {mine.map((a) => {
            const off = a.accounts.find((x) => x.status !== "connected");
            return <button class="set-row" key={a.app} onClick={() => go({ kind: "settings", tab: "Connected apps" })}>
              <IconLink />
              <span class="set-what"><span class="name">{a.name}</span><small class={off ? "warn-text" : undefined}>{off ? APP_STATUS[off.status] : a.accounts.length > 1 ? `${a.accounts.length} accounts connected` : "Connected"}</small></span>
              <span class="chev"><IconArrow /></span>
            </button>;
          })}
          {problem ? <p class="hub-note" role="alert">{problem}</p> : !apps ? <p class="hub-note muted" role="status">Loading…</p> : !mine.length && term ? <p class="hub-note muted">None of your apps match.</p> : null}
          {!term ? more(<IconPlus />, apps && !linked ? "Set up apps" : "Connect an app", "Gmail, Calendar, Drive, Outlook and hundreds more", "Connected apps") : null}
        </div>
      </section> : null}
      {show !== "apps" ? <section aria-label="Your skills">
        <h2 class="set-title">Your skills</h2>
        <div class="section set-rows">
          {known.map((s) => <SkillRow key={s.name} s={s} use={() => use(`Use the ${s.name} skill: `)} changed={loadSkills} />)}
          {!skills ? <p class="hub-note muted" role="status">Loading…</p> : !known.length ? <p class="hub-note muted">{term ? "None of your skills match." : "A skill teaches your bots one job, step by step. You have none yet."}</p> : null}
          {!term ? more(<IconPlus />, "Add a skill", "From GitHub, by search or link", "Skills") : null}
        </div>
      </section> : null}
      {term.length >= 2 && show !== "skills" && linked ? <section aria-label="Apps to connect">
        <h2 class="set-title">Apps to connect</h2>
        <div class="section set-rows">
          {kits?.map((k) => <div class="hub-item add" key={k.slug}>
            <span class="set-what"><span class="name">{k.name}</span><small class="one-line">{k.description}</small></span>
            <button class="btn small secondary" disabled={!!busy} aria-label={`Connect ${k.name}`} onClick={() => void add(k.slug, async () => {
              if ((await connectApp(k, mine.some((a) => a.app === k.slug))) === "setup") go({ kind: "settings", tab: "Connected apps" });
            })}>{busy === k.slug ? "Opening…" : "Connect"}</button>
          </div>)}
          {errors.apps ? <p class="hub-note" role="alert">{errors.apps}</p> : !kits ? <p class="hub-note muted" role="status">Searching…</p> : !kits.length ? <p class="hub-note muted">No app called “{term}”.</p> : null}
        </div>
      </section> : null}
      {term.length >= 2 && show !== "apps" ? <section aria-label="Skills to add">
        <h2 class="set-title">Skills to add, from GitHub</h2>
        <div class="section set-rows">
          {repos?.map((r) => <div key={r.repo}>
            <div class="hub-item add">
              <span class="set-what"><span class="name">{r.repo}</span><small class="one-line">{r.description}</small></span>
              <button class="btn small secondary" disabled={!!busy} aria-label={`See the skills in ${r.repo}`} onClick={() => void add(r.repo, async () => setInside(await api(`skills/repo?ref=${encodeURIComponent(r.repo)}`)))}>{busy === r.repo ? "Looking…" : "See inside"}</button>
            </div>
            {inside?.repo === r.repo ? inside.skills.map((d) => <div class="hub-item add in" key={d}>
              <span class="set-what">{d}</span>
              <button class="btn small" disabled={!!busy} aria-label={`Add ${d}`} onClick={() => void add(d, async () => { await api("skills/install", { body: { ref: r.repo, only: [d] } }); loadSkills(); toast("Skill added"); })}>{busy === d ? "Adding…" : "Add"}</button>
            </div>) : null}
          </div>)}
          {errors.skills ? <p class="hub-note" role="alert">{errors.skills}</p> : !repos ? <p class="hub-note muted" role="status">Searching…</p> : null}
        </div>
        <p class="help">Skills are written by other people. Add ones from makers you trust.</p>
      </section> : null}
      {!term ? <section aria-label="What bots may use">
        <h2 class="set-title">What bots may use</h2>
        <div class="section set-rows">{more(<IconWrench />, "Tools", "What each bot is allowed to do", "Tools")}</div>
      </section> : null}
    </div>
  </>;
}
/** Kept while the app is open, so Back returns to the same place. */
const kept: { q: string; show: Show } = { q: "", show: "all" };
