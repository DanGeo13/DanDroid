/** Yours: universal search, pins and expandable groups. */
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api.ts";
import type { Bot } from "../types.ts";
import { BotPicto, IconDoc, IconLink, IconSearch, IconStar, IconX } from "../icons.tsx";
import { SignRow } from "../places.tsx";
import { openResource } from "../resources.tsx";
import { FeatureIcon, readMemory, writeMemory } from "./components.tsx";
import { ScreenHeader } from "./header.tsx";
import { aboutBot } from "../bot-about.ts";
import { directory, feature, isAdvanced, offered, searchFeatures, type Feature, type NavContext } from "./registry.ts";

// ---- Universal search ----

type SavedHit = { id: string; title: string; url?: string; fileId?: string; kind: string };

export function MoreScreen({ ctx, bots, open, openBot, focusSearch, badges }: { ctx: NavContext; bots: Bot[]; open: (f: Feature) => void; openBot: (id: string) => void; focusSearch?: boolean; badges?: Record<string, number> }) {
  const [q, setQ] = useState(moreState.q);
  const [group, setGroup] = useState(moreState.group);
  const [advanced, setAdvanced] = useState(moreState.advanced);
  const [mem, setMem] = useState(readMemory);
  const [saved, setSaved] = useState<{ q: string; items: SavedHit[] | null; error?: boolean }>({ q: "", items: [] });
  const input = useRef<HTMLInputElement>(null);
  const page = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusSearch) input.current?.focus();
    if (page.current) page.current.scrollTop = moreState.scroll;
  }, []);
  useEffect(() => void (moreState.q = q), [q]);

  const term = q.trim();
  useEffect(() => {
    if (term.length < 2) return setSaved({ q: term, items: [] });
    setSaved({ q: term, items: null });
    const t = setTimeout(() => {
      void api(`resources?${new URLSearchParams({ q: term, archived: "all" })}`)
        .then((r) => setSaved({ q: term, items: (r.items ?? []).slice(0, 5) }))
        .catch(() => setSaved({ q: term, items: [], error: true }));
    }, 250);
    return () => clearTimeout(t);
  }, [term]);

  const features = searchFeatures(term, ctx);
  const botHits = term ? bots.filter((b) => !b.hidden && `${b.name} ${b.persona}`.toLowerCase().includes(term.toLowerCase())).slice(0, 5) : [];
  const groups = directory(ctx);
  const visible = new Set(offered(ctx).filter((f) => f.pinnable).map((f) => f.id));
  const pinned = mem.pinned.filter((id) => visible.has(id)).map((id) => feature(id)!);

  const togglePin = (id: string) => {
    const next = { pinned: mem.pinned.includes(id) ? mem.pinned.filter((x) => x !== id) : [...mem.pinned, id] };
    writeMemory(next);
    setMem(next);
  };
  const row = (f: Feature, canPin = false) => (
    <div class="nav-row" key={f.id}>
      <SignRow icon={<FeatureIcon icon={f.icon} />} title={badges?.[f.id] ? <>{f.name} <span class="badge">{badges[f.id]}</span></> : f.name} note={f.description} onClick={() => open(f)} />
      {canPin && f.pinnable ? (
        <button class="icon-btn pin-btn" aria-pressed={mem.pinned.includes(f.id)} aria-label={`${mem.pinned.includes(f.id) ? "Unpin" : "Pin"} ${f.name}`} onClick={() => togglePin(f.id)}>
          <IconStar />
        </button>
      ) : null}
    </div>
  );

  return (
    <>
      <ScreenHeader title="Yours" />
      <div class="page more-page" ref={page} onScroll={(e) => { moreState.scroll = e.currentTarget.scrollTop; }}>
        <label class="search more-search">
          <IconSearch />
          <input ref={input} type="text" inputMode="search" enterKeyHint="search" value={q} onInput={(e) => setQ(e.currentTarget.value)} placeholder="Search" aria-label="Search features, bots and saved things" />
          {q ? (
            <button class="icon-btn" aria-label="Clear search" onClick={() => (setQ(""), input.current?.focus())}>
              <IconX />
            </button>
          ) : null}
        </label>
        {term ? (
          <div aria-live="polite">
            {features.length ? (
              <section class="section plan-links" aria-label="Features">
                <h2>Features</h2>
                {features.slice(0, 8).map((f) => row(f))}
              </section>
            ) : null}
            {botHits.length ? (
              <section class="section plan-links" aria-label="Bots">
                <h2>Bots</h2>
                {botHits.map((b) => (
                  <SignRow key={b.id} icon={<BotPicto name={b.name} />} title={b.name} note={aboutBot(b.persona)} onClick={() => openBot(b.id)} />
                ))}
              </section>
            ) : null}
            {saved.items === null ? (
              <p class="muted" role="status">Searching saved things…</p>
            ) : saved.items.length ? (
              <section class="section plan-links" aria-label="Saved">
                <h2>Saved</h2>
                {saved.items.map((r) => (
                  <SignRow key={r.id} icon={r.kind === "doc" ? <IconDoc /> : <IconLink />} title={r.title} note={r.url ? r.url.replace(/^https?:\/\//, "").slice(0, 60) : "Document"} onClick={() => void openResource(r)} />
                ))}
              </section>
            ) : null}
            {saved.error ? <p class="muted" role="alert">Couldn't search saved things just now.</p> : null}
            {!features.length && !botHits.length && saved.items?.length === 0 && term.length >= 2 ? (
              <div class="section">
                <p>Nothing called “{term}”.</p>
                <p class="help">Try a plainer word, like “reminder”, “bills”, “text size” or “traffic”, or ask one of your bots.</p>
              </div>
            ) : null}
          </div>
        ) : (
          <>
            {pinned.length ? (
              <section class="section plan-links" aria-label="Pinned">
                <h2>Pinned</h2>
                {pinned.map((f) => row(f))}
              </section>
            ) : null}
            {groups.map((g) => {
              if (g.id === "apps") return <section class="section plan-links" key={g.id}>{row(g.items[0])}</section>;
              const expanded = group === g.id;
              const extra = g.items.filter(isAdvanced);
              return (
                <section class="section plan-links" key={g.id}>
                  <button class="group-toggle" aria-label={g.name} aria-expanded={expanded} onClick={() => {
                    setGroup(moreState.group = expanded ? "" : g.id);
                    setAdvanced(moreState.advanced = false);
                  }}><span>{g.name}<small>{g.note}</small></span></button>
                  {expanded && (
                    <>
                      {g.items.filter((f) => !isAdvanced(f)).map((f) => row(f, true))}
                      {extra.length > 0 && (
                        <>
                          <button class="group-toggle" aria-expanded={advanced} onClick={() => setAdvanced(moreState.advanced = !advanced)}>Advanced</button>
                          {advanced && extra.map((f) => row(f, true))}
                        </>
                      )}
                    </>
                  )}
                </section>
              );
            })}
          </>
        )}
      </div>
    </>
  );
}
/** Search text and scroll position, kept while the app is open (state preservation). */
const moreState = { q: "", scroll: 0, group: "", advanced: false };
