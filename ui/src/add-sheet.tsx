/**
 * "Add to chat": photos and files, your connected apps and your skills, all from the + in the message box. Picking an
 * app or a skill only writes the start of your message; nothing happens until you send it.
 */
import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { api } from "./api.ts";
import { APP_STATUS, type AppList } from "./connected-apps.tsx";
import { IconArrow, IconCamera, IconClip, IconGrid, IconImage, IconLink, IconPlus, IconRules, IconSearch } from "./icons.tsx";
import { Sheet } from "./mobile.tsx";

export type Skill = { name: string; description: string };

export function AddSheet({ skills, onClose, onCamera, onPhotos, onFiles, insert, openHub, onNewChat }: {
  skills: Skill[]; onClose: () => void; onCamera: () => void; onPhotos: () => void; onFiles: () => void;
  insert: (text: string) => void; openHub: () => void; onNewChat?: () => void;
}) {
  const [view, setView] = useState<"add" | "apps" | "skills">("add");
  const [apps, setApps] = useState<AppList | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => void api<AppList>("connected-apps").then(setApps, (e) => setError((e as Error).message)), []);
  const then = (fn: () => void) => () => { fn(); onClose(); };
  const tile = (icon: ComponentChildren, name: string, fn: () => void) => <button onClick={then(fn)}><span class="sign-sq">{icon}</span>{name}</button>;
  const row = (icon: ComponentChildren, name: string, note: string | undefined, fn: () => void) => (
    <button class="set-row" key={name} onClick={fn}>
      {icon}
      <span class="set-what"><span class="name">{name}</span>{note ? <small>{note}</small> : null}</span>
      <span class="chev"><IconArrow /></span>
    </button>
  );
  const ready = apps?.apps.filter((a) => a.accounts.some((x) => x.status === "connected")) ?? [];
  const term = q.trim().toLowerCase();
  const shown = skills.filter((s) => !term || `${s.name} ${s.description}`.toLowerCase().includes(term));
  if (view === "apps")
    return (
      <Sheet title="Use an app" onClose={onClose}>
        {error || apps?.problem ? <p role="alert">{error || apps?.problem}</p> : !apps ? <p class="muted" role="status">Loading…</p> : null}
        <div class="section set-rows">
          {apps?.apps.map((a) => row(<IconLink />, a.name, ready.includes(a) ? undefined : APP_STATUS[a.accounts[0]?.status] ?? "Not connected", then(ready.includes(a) ? () => insert(`Use my ${a.name}: `) : openHub)))}
          {row(<IconPlus />, "Connect another app", undefined, then(openHub))}
        </div>
      </Sheet>
    );
  if (view === "skills")
    return (
      <Sheet title="Use a skill" onClose={onClose}>
        {skills.length > 6 ? <label class="search more-search"><IconSearch /><input type="text" value={q} onInput={(e) => setQ(e.currentTarget.value)} placeholder="Search your skills" aria-label="Search your skills" /></label> : null}
        <div class="section set-rows">
          {shown.map((s) => row(<IconRules />, s.name, s.description.slice(0, 100), then(() => insert(`Use the ${s.name} skill: `))))}
          {row(<IconPlus />, "Get more skills", undefined, then(openHub))}
        </div>
      </Sheet>
    );
  return (
    <Sheet title="Add to chat" onClose={onClose}>
      <div class="add-tiles">
        {tile(<IconCamera />, "Camera", onCamera)}
        {tile(<IconImage />, "Photos", onPhotos)}
        {tile(<IconClip />, "Files", onFiles)}
      </div>
      <div class="section set-rows">
        {row(<IconGrid />, "Apps", apps ? (ready.length ? `${ready.length} connected` : "None connected yet") : undefined, () => setView("apps"))}
        {row(<IconRules />, "Skills", skills.length ? `${skills.length} ready to use` : "None yet", () => setView("skills"))}
        {onNewChat ? row(<IconPlus />, "New chat", "This one is kept in Earlier chats", then(onNewChat)) : null}
      </div>
    </Sheet>
  );
}
