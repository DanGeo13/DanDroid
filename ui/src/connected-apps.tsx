import { useEffect, useState } from "preact/hooks";
import { api } from "./api.ts";
import { toast } from "./actions.tsx";

type Account = { id: string; label: string; status: "connected" | "needs sign-in" | "sign-in not finished"; stops: string[] };
type App = { app: string; name: string; accounts: Account[]; used: { what: string; times: number }[]; failed: number; by: string[]; last?: string };
export type AppList = { composio: boolean; problem?: string; apps: App[]; earlier: App[] };

export const APP_STATUS: Record<string, string> = { connected: "Connected", "needs sign-in": "Needs you to sign in again", "sign-in not finished": "Sign-in not finished" };

/** Opens an app's own sign-in page. "setup": it needs a developer app first (Connected apps has the form for that). */
export async function connectApp(kit: { slug: string; name: string }, already: boolean): Promise<"opened" | "setup" | "failed"> {
  const alias = already ? prompt(`Name this extra ${kit.name} account (e.g. work, personal):`) ?? undefined : undefined;
  try {
    const r = await api("composio/link", { body: { toolkit: kit.slug, alias } });
    if (!(window as any).DanDroidNative) window.open(r.url, "_blank");
    toast("Finish signing in, then come back and tap Refresh");
    return "opened";
  } catch (e) {
    if (/Set up sign-in|own developer app|does not manage auth/i.test((e as Error).message)) return "setup";
    toast(`⚠️ ${(e as Error).message}`);
    return "failed";
  }
}

function Uses({ app }: { app: App }) {
  if (!app.used.length && !app.failed) return <p class="help">Not used this week.</p>;
  return <>
    <ul class="app-uses">
      {app.used.map((u) => <li key={u.what}>{u.what}: {u.times === 1 ? "once" : `${u.times} times`}</li>)}
      {app.failed > 0 && <li>Didn't work: {app.failed === 1 ? "once" : `${app.failed} times`}</li>}
    </ul>
    <p class="help">Used by {app.by.join(", ")}{app.last ? `. Last used ${new Date(app.last).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.` : "."}</p>
  </>;
}

/** Every app DanDroid can reach, what each was used for this week, and Disconnect. */
export function ConnectedApps({ changed }: { changed?: () => void }) {
  const [list, setList] = useState<AppList | null>(null);
  const [error, setError] = useState("");
  const [asking, setAsking] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api<AppList>("connected-apps").then((l) => (setList(l), setError(""))).catch((e) => setError((e as Error).message));
  useEffect(() => {
    void load();
    window.addEventListener("dandroid-apps", load);
    return () => window.removeEventListener("dandroid-apps", load);
  }, []);
  const refresh = () => { void load(); changed?.(); };
  const disconnect = async (a: Account) => {
    setBusy(true);
    try {
      toast((await api<{ done: string }>(`connected-apps/${encodeURIComponent(a.id)}/disconnect`, { body: {} })).done);
      setAsking("");
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
    setBusy(false);
    refresh();
  };
  return <div class="section connected-apps">
    <h2>Your connected apps</h2>
    <p class="help">What each app was used for in the last 7 days. DanDroid keeps only counts here, never what was read or sent. You can also ask any bot, or say “disconnect my Gmail”.</p>
    {!list && !error && <p class="muted">Loading…</p>}
    {(error || list?.problem) && <p role="alert">{error || list?.problem}</p>}
    {list && !list.apps.length && !list.problem && <p class="help">Nothing connected yet.</p>}
    {list?.apps.map((app) => <article class="app-row" key={app.app} aria-label={app.name}>
      <h3>{app.name}</h3>
      {app.accounts.map((a) => <div key={a.id}>
        <div class="kv saved-detail">
          <span>{a.label}<br /><small>{APP_STATUS[a.status]}</small></span>
          {asking !== a.id && <button class="btn secondary small" onClick={() => setAsking(a.id)} aria-label={`Disconnect ${app.name}, ${a.label}`}>Disconnect</button>}
        </div>
        {asking === a.id && <div role="group" aria-label={`Disconnect ${app.name}, ${a.label}?`}>
          {a.stops.map((s) => <p key={s}>{s}</p>)}
          <div class="head-actions">
            <button class="btn small" disabled={busy} onClick={() => disconnect(a)}>{busy ? "Disconnecting…" : "Yes, disconnect"}</button>
            <button class="btn secondary small" disabled={busy} onClick={() => setAsking("")}>Keep it</button>
          </div>
        </div>}
      </div>)}
      <Uses app={app} />
    </article>)}
    {!!list?.earlier.length && <>
      <h3>Also used this week</h3>
      {list.earlier.map((app) => <article class="app-row" key={app.app} aria-label={app.name}><h4>{app.name}{list.problem || app.app === "composio" ? "" : " (not connected now)"}</h4><Uses app={app} /></article>)}
    </>}
    <button class="btn secondary small app-refresh" onClick={refresh}>Refresh</button>
  </div>;
}
