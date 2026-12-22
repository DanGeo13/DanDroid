import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { Markdown } from "./markdown.tsx";
import { IconBack } from "./icons.tsx";

/** The full Morning Brief (notifications just link here). */
const v = (e: Event) => (e.target as HTMLInputElement).value;
const toast = (m: string) => {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = m;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3500);
};

function Section({ title, children }: { title: string; children: any }) {
  return (
    <div class="section">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

function BriefSettings({ onDone }: { onDone: () => void }) {
  const [s, setS] = useState<any | null>(null);
  useEffect(() => void api("brief/settings").then(setS), []);
  if (!s) return <p class="muted">Loading…</p>;
  const p = s.prefs;
  const setP = (patch: any) => setS({ ...s, prefs: { ...p, ...patch } });
  const confirmed = (k: string) => p.confirmed.includes(k);
  const tick = (k: string) => setP({ confirmed: confirmed(k) ? p.confirmed.filter((x: string) => x !== k) : [...p.confirmed, k] });
  const Conf = ({ k }: { k: string }) => (
    <label class="muted" style={{ fontSize: ".78rem", display: "inline-flex", gap: ".3rem", alignItems: "center" }}>
      <input type="checkbox" checked={confirmed(k)} onChange={() => tick(k)} /> {confirmed(k) ? "confirmed" : "assumed — tick to confirm"}
    </label>
  );
  const terms = s.terms;
  const setTerms = (t: any) => setS({ ...s, terms: t });
  const save = async () => {
    try {
      await api("brief/settings", { method: "PUT", body: s });
      toast("Morning Brief settings saved");
      onDone();
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
  };
  return (
    <>
      <Section title="Sources">
        <div class="field">
          <label>Staff Update: words in its title or text</label>
          <input value={p.staffUpdateTerms.join(", ")} onInput={(e) => setP({ staffUpdateTerms: v(e).split(",").map((x) => x.trim()).filter(Boolean) })} />
          <Conf k="staffUpdateTerms" />
        </div>
        <div class="field">
          <label>Sport matrix spreadsheet (link)</label>
          <input value={p.sportSheet} onInput={(e) => setP({ sportSheet: v(e) })} placeholder="https://docs.google.com/spreadsheets/d/…" />
          <Conf k="sportSheet" />
        </div>
        <div class="field">
          <label>Your name / staff code as written on the sport matrix</label>
          <input value={p.identifiers.join(", ")} onInput={(e) => setP({ identifiers: v(e).split(",").map((x) => x.trim()).filter(Boolean) })} placeholder="e.g. Geoghegan, DGE" />
          <Conf k="identifiers" />
        </div>
      </Section>
      <Section title="Preferences">
        <div class="field">
          <label>What the brief should contain</label>
          <textarea rows={3} value={p.content} onInput={(e) => setP({ content: v(e) })} />
          <Conf k="content" />
        </div>
        <div class="field">
          <label>When information is missing</label>
          <select value={p.missingInfo} onChange={(e) => setP({ missingInfo: v(e) })}>
            <option value="warn">Say what's missing in the brief</option>
            <option value="ask">Ask me</option>
          </select>
          <Conf k="missingInfo" />
        </div>
        <div class="field">
          <label>Calendar events found in documents</label>
          <select value={p.eventCreation} onChange={(e) => setP({ eventCreation: v(e) })}>
            <option value="propose">Propose them for my approval</option>
            <option value="never">Don't propose events</option>
          </select>
          <Conf k="eventCreation" />
        </div>
        <div class="field">
          <label>On holidays and pupil-free days</label>
          <select value={p.holidays} onChange={(e) => setP({ holidays: v(e) })}>
            <option value="short">Short brief</option>
            <option value="skip">No brief</option>
          </select>
          <Conf k="holidays" />
        </div>
        <label class="toggle">
          <span>
            Show what's waiting on my OK and what DanDroid is working on
            <span class="help" style={{ display: "block" }}>Adds two lists to the top of today's brief.</span>
          </span>
          <input type="checkbox" checked={p.progress} onChange={(e) => setP({ progress: (e.target as HTMLInputElement).checked })} />
        </label>
        <label class="field">
          Show progress on my goals
          <select value={p.goals} onChange={(e) => setP({ goals: (e.target as HTMLSelectElement).value })}>
            <option value="monday">On Mondays</option>
            <option value="daily">Every day</option>
            <option value="off">Never</option>
          </select>
        </label>
        <p class="help">Calendar destination: Settings → Connected apps → Calendars.</p>
      </Section>
      <Section title="School terms (CMW)">
        <p class="help">Enter the school's confirmed dates (CMW's can differ from NSW public schools). Tick "confirmed" once checked against the official calendar.</p>
        {terms.terms.map((t: any, i: number) => (
          <div class="inline" style={{ marginBottom: ".4rem" }}>
            <input style={{ maxWidth: "7rem" }} value={t.name} onInput={(e) => (terms.terms[i] = { ...t, name: v(e) }, setTerms({ ...terms }))} />
            <input type="date" value={t.start} onInput={(e) => (terms.terms[i] = { ...t, start: v(e) }, setTerms({ ...terms }))} />
            <input type="date" value={t.end} onInput={(e) => (terms.terms[i] = { ...t, end: v(e) }, setTerms({ ...terms }))} />
            <label class="muted" style={{ fontSize: ".78rem" }}>
              <input type="checkbox" checked={t.confirmed} onChange={() => (terms.terms[i] = { ...t, confirmed: !t.confirmed }, setTerms({ ...terms }))} /> confirmed
            </label>
            <button class="btn secondary small" onClick={() => (terms.terms.splice(i, 1), setTerms({ ...terms }))}>
              ✕
            </button>
          </div>
        ))}
        <button class="btn secondary small" onClick={() => setTerms({ ...terms, terms: [...terms.terms, { name: `Term ${terms.terms.length + 1}`, start: "", end: "", confirmed: false }] })}>
          + Add term
        </button>
        <h2 style={{ marginTop: "1rem" }}>Holidays, pupil-free days, events</h2>
        {terms.days.map((d: any, i: number) => (
          <div class="inline" style={{ marginBottom: ".4rem" }}>
            <input style={{ maxWidth: "9rem" }} value={d.name} onInput={(e) => (terms.days[i] = { ...d, name: v(e) }, setTerms({ ...terms }))} />
            <select style={{ maxWidth: "9rem" }} value={d.kind} onChange={(e) => (terms.days[i] = { ...d, kind: v(e) }, setTerms({ ...terms }))}>
              <option value="pupil-free">Pupil-free</option>
              <option value="public-holiday">Public holiday</option>
              <option value="holiday">Holiday</option>
              <option value="event">School event</option>
            </select>
            <input type="date" value={d.start} onInput={(e) => (terms.days[i] = { ...d, start: v(e), end: d.end || v(e) }, setTerms({ ...terms }))} />
            <input type="date" value={d.end} onInput={(e) => (terms.days[i] = { ...d, end: v(e) }, setTerms({ ...terms }))} />
            <label class="muted" style={{ fontSize: ".78rem" }}>
              <input type="checkbox" checked={d.confirmed} onChange={() => (terms.days[i] = { ...d, confirmed: !d.confirmed }, setTerms({ ...terms }))} /> confirmed
            </label>
            <button class="btn secondary small" onClick={() => (terms.days.splice(i, 1), setTerms({ ...terms }))}>
              ✕
            </button>
          </div>
        ))}
        <button class="btn secondary small" onClick={() => setTerms({ ...terms, days: [...terms.days, { name: "", start: "", end: "", kind: "pupil-free", confirmed: false }] })}>
          + Add day
        </button>
      </Section>
      <div class="inline" style={{ marginBottom: "2rem" }}>
        <button class="btn" onClick={save}>
          Save
        </button>
        <button class="btn secondary" onClick={onDone}>
          Cancel
        </button>
      </div>
    </>
  );
}

const mmss = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;

/** The weekly audio overview: latest recording, its status, and its settings. */
function AudioCard({ focusId }: { focusId?: string }) {
  const [d, setD] = useState<any | null>(null);
  const [voices, setVoices] = useState<any[] | null>(null);
  const [live, setLive] = useState<any | null>(null);
  const [openTx, setOpenTx] = useState(false);
  const players = useRef(new Map<string, HTMLAudioElement>());
  const [positions, setPositions] = useState<Record<string, number>>({});
  const [question, setQuestion] = useState<{ id: string; positionMs: number; text: string; pending?: boolean; answer?: string; sourceIndex?: number; error?: string } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => void api("audio-overviews").then(setD).catch(() => setD(null));
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  // The voice engine's voices (e.g. Phonon) for the two hosts.
  useEffect(() => {
    void api("settings")
      .then((st) => api("voice/voices", { body: { engine: st.voice?.ttsEngine ?? "" } }))
      .then((r) => setVoices((r.voices ?? []).filter((x: any) => !x.notInstalled)))
      .catch(() => setVoices([]));
  }, []);
  const liveId = live?.overviewId;
  useEffect(() => {
    if (!liveId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const session = await api(`audio-overviews/${liveId}/listen`);
        if (stopped) return;
        if (session.state === "ended") {
          setLive(null);
          if (session.note) toast(session.note);
          return;
        }
        setLive(session);
      } catch {
        if (stopped) return;
      }
      timer = setTimeout(poll, 600);
    };
    timer = setTimeout(poll, 600);
    return () => { stopped = true; clearTimeout(timer); };
  }, [liveId]);
  if (!d) return null;
  const list: any[] = d.overviews ?? [];
  const latest = (focusId && list.find((o) => o.id === focusId)) || list.find((o) => o.status !== "failed") || list[0];
  const make = async () => {
    setBusy(true);
    try {
      const r = await api("audio-overviews/make", { body: {} });
      toast(`Maus is reading “${r.staffUpdate}” and writing the overview. You'll get a notification when the audio is ready.`);
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const set = async (patch: any) => {
    await api("audio-overviews/settings", { method: "PUT", body: patch });
    load();
  };
  const saveDl = async (o: any) => {
    try {
      const r = await api(`files/${o.fileId}/save-to-downloads`, { body: {} });
      toast(`Saved to ${r.location} ✓`);
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
  };
  const listen = async (o: any, fromMs = 0) => {
    try {
      for (const player of players.current.values()) player.pause();
      const session = await api(`audio-overviews/${o.id}/listen`, { body: { fromMs } });
      setLive(session);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const jump = (o: any, ms: number) => {
    if (live?.overviewId === o.id) return void listen(o, ms);
    const player = players.current.get(o.id);
    if (player) {
      player.currentTime = ms / 1000;
      void player.play().catch((e) => toast((e as Error).message));
    }
  };
  const sourceLink = (o: any, index: number | undefined, compact = false) => {
    const source = index === undefined
      ? { pdf: o.pdfs?.find((pdf: any) => pdf.kind === "source")?.fileId }
      : o.segments?.[index]?.source;
    if (!source?.pdf && !source?.url) return null;
    const page = source.page === undefined ? "" : `#page=${source.page + 1}`;
    return <a class={`btn secondary overview-source${compact ? " small" : ""}`} href={source.pdf ? `api/files/${source.pdf}${page}` : source.url} target="_blank" rel="noopener"
      onClick={(e) => {
        e.stopPropagation();
        if (!source.pdf || !(window as any).MausDroidShell) return;
        e.preventDefault();
        void api(`audio-overviews/${o.id}/source`, { body: { index } }).catch((err) => toast((err as Error).message));
      }}>
      {source.pdf ? (page ? `PDF page ${source.page + 1}` : "Open source PDF") : "Open source"}
    </a>;
  };
  const ask = async () => {
    if (!question || question.pending || !question.text.trim()) return;
    const current = { ...question, pending: true, error: undefined, answer: undefined, sourceIndex: undefined };
    setQuestion(current);
    try {
      const { answer, sourceIndex } = await api(`audio-overviews/${current.id}/ask`, { body: { question: current.text, positionMs: current.positionMs } });
      setQuestion((open) => open === current ? { ...current, pending: false, answer, sourceIndex } : open);
    } catch (e) {
      setQuestion((open) => open === current ? { ...current, pending: false, error: (e as Error).message } : open);
    }
  };
  const fmt = (ms: number) => mmss(Math.floor(ms / 1000));
  const transcript = (o: any) =>
    o.segments?.length ? (
      <div style={{ marginTop: ".4rem" }}>
        <button class="btn secondary small" onClick={() => setOpenTx(!openTx)}>
          {openTx ? "Hide transcript" : "Transcript"}
        </button>
        {openTx ? (
          <div class="transcript" style={{ marginTop: ".4rem" }}>
            {o.segments.map((sg: any, i: number) => {
              const now = live?.overviewId === o.id && live.positionMs >= sg.startMs && live.positionMs < sg.endMs + 350;
              return (
                <div class="toggle" style={{ alignItems: "flex-start", cursor: "pointer", fontWeight: now ? 600 : undefined }} onClick={() => jump(o, sg.startMs)} title="Play from here">
                  <span style={{ minWidth: "3.2rem" }} class="muted">
                    {fmt(sg.startMs)}
                  </span>
                  <span style={{ flex: 1 }}>
                    <strong>{sg.host === "female" ? "A" : "B"}:</strong> {sg.text}
                    {sourceLink(o, i, true)}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    ) : null;
  const item = (o: any) => {
    const session = live?.overviewId === o.id ? live : null;
    const position = session?.positionMs ?? positions[o.id] ?? 0;
    const segments: any[] = o.segments ?? [];
    const line = segments.reduce((index, segment, i) => segment.startMs <= position ? i : index, -1);
    const sourceIndex = [line, line - 1].find((index) => segments[index]?.source?.pdf || segments[index]?.source?.url);
    const currentQuestion = question?.id === o.id ? question : null;
    return (
      <div key={o.id} style={{ margin: ".5rem 0" }}>
        <div>
          <strong>{o.title}</strong> {o.week ? <span class="muted">· {o.week}</span> : null}
        </div>
        {o.status === "ready" ? (
          <>
            <audio ref={(player) => {
              if (player) players.current.set(o.id, player);
              else players.current.delete(o.id);
            }} onPlay={(e) => {
              for (const player of players.current.values()) if (player !== e.currentTarget) player.pause();
            }} onTimeUpdate={(e) => {
              const ms = Math.round(e.currentTarget.currentTime * 1000);
              setPositions((previous) => previous[o.id] === ms ? previous : { ...previous, [o.id]: ms });
            }} src={`api/files/${o.fileId}`} controls preload="metadata" style={{ width: "100%", marginTop: ".4rem" }} />
            <div class="inline" style={{ gap: ".5rem", marginTop: ".3rem" }}>
              {session ? (
                <>
                  <span class="pill ok">{session.state === "playing" ? "Listening · ask a question out loud" : session.state === "explaining" ? "Answering…" : "Paused · ask again or say “continue”"}</span>
                  <button class="btn secondary small" onClick={() => void api(`audio-overviews/${o.id}/listen/stop`, { body: {} }).then(() => setLive(null)).catch((e) => toast(e.message))}>
                    Stop
                  </button>
                </>
              ) : (
                <button class="btn secondary small" disabled={Boolean(live)} onClick={() => listen(o, Math.round((players.current.get(o.id)?.currentTime ?? 0) * 1000))}>
                  Listen hands-free
                </button>
              )}
            </div>
            <div class="inline" style={{ marginTop: ".4rem" }}>
              {!session ? <button class="btn secondary" onClick={() => {
                const player = players.current.get(o.id);
                player?.pause();
                setQuestion({ id: o.id, positionMs: Math.round((player?.currentTime ?? 0) * 1000), text: "" });
              }}>Ask about this part</button> : null}
              {sourceLink(o, currentQuestion?.sourceIndex ?? session?.sourceIndex ?? sourceIndex) ?? sourceLink(o, undefined)}
            </div>
            {session?.answer ? <p class="help" role="status">{session.answer}</p> : null}
            {currentQuestion ? (
              <form onSubmit={(e) => { e.preventDefault(); void ask(); }} style={{ marginBlock: ".6rem" }}>
                <label class="field">Question about {fmt(currentQuestion.positionMs)}
                  <input value={currentQuestion.text} disabled={currentQuestion.pending} onInput={(e) => setQuestion({
                    ...currentQuestion, text: v(e), answer: undefined, sourceIndex: undefined, error: undefined,
                  })} placeholder="What would you like to know?" />
                </label>
                <div class="inline">
                  <button class="btn" disabled={currentQuestion.pending || !currentQuestion.text.trim()}>{currentQuestion.pending ? "Answering…" : "Ask"}</button>
                  <button type="button" class="btn secondary" onClick={() => {
                    setQuestion(null);
                    void players.current.get(o.id)?.play().catch((e) => toast((e as Error).message));
                  }}>Continue listening</button>
                </div>
                {currentQuestion.answer ? <p class="overview-answer" role="status">{currentQuestion.answer}</p> : null}
                {currentQuestion.error ? <p class="overview-answer" role="status">{currentQuestion.error}</p> : null}
              </form>
            ) : null}
            {transcript(o)}
            <div class="muted" style={{ fontSize: ".8rem" }}>
              {mmss(o.seconds ?? 0)} · {new Date(o.createdAt).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}
              {o.linesLeftOut ? ` · shortened to stay under ${d.settings.maxMinutes} min` : ""}
              {o.staffUpdate?.link ? (
                <>
                  {" · "}
                  <a href={o.staffUpdate.link} target="_blank">
                    Staff Update
                  </a>
                </>
              ) : null}
              {" · "}
              <a href={`api/files/${o.fileId}`} target="_blank">
                Open audio file
              </a>
            </div>
            {o.pdfs?.some((p: any) => p.location) ? <div class="help">Sources saved in Downloads under DanDroid Review Podcast. They're removed when the next overview is made.</div> : null}
            {o.pdfNote ? <div class="help">{o.pdfNote}</div> : null}
            {o.downloads ? (
              <div class="help">Saved to {o.downloads.location}</div>
            ) : (
              <button class="btn secondary small" style={{ marginTop: ".3rem" }} onClick={() => saveDl(o)}>
                Save to Downloads
              </button>
            )}
          </>
        ) : o.status === "recording" ? (
          <p class="muted">🎙️ Recording… {o.progress ?? ""}</p>
        ) : (
          <p style={{ color: "var(--danger)" }}>⚠️ {o.error}</p>
        )}
      </div>
    );
  };
  return (
    <div class="section">
      <h2>Weekly audio overview</h2>
      {latest ? item(latest) : <p class="muted">None yet. When a new Staff Update is shared with you, Maus makes a short audio overview of the week ahead (under {d.settings.maxMinutes} minutes) and notifies you.</p>}
      {list.length > 1 ? (
        <button class="btn secondary small" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Hide earlier ones" : `Earlier ones (${list.length - 1})`}
        </button>
      ) : null}
      {showAll ? list.filter((o) => o !== latest).map(item) : null}
      <div class="inline" style={{ marginTop: ".5rem", flexWrap: "wrap", gap: ".5rem" }}>
        <button class="btn small" disabled={busy} onClick={make}>
          {busy ? "Starting…" : "Make one now"}
        </button>
        <label class="inline" style={{ fontSize: ".85rem" }}>
          <input type="checkbox" checked={d.settings.enabled} onChange={(e) => set({ enabled: (e.target as HTMLInputElement).checked })} /> Automatic when a new Staff Update arrives
        </label>
        <label class="inline" style={{ fontSize: ".85rem" }}>
          <input type="checkbox" checked={d.settings.saveToDownloads} onChange={(e) => set({ saveToDownloads: (e.target as HTMLInputElement).checked })} /> Also save to Downloads
        </label>
      </div>
      {voices && voices.length ? (
        <div class="inline" style={{ gap: ".5rem", flexWrap: "wrap", marginTop: ".4rem" }}>
          <label style={{ fontSize: ".85rem" }}>
            Female host{" "}
            <select value={d.settings.voiceFemale ?? ""} onChange={(e) => set({ voiceFemale: (e.target as HTMLSelectElement).value })}>
              <option value="">Automatic</option>
              {voices.map((x) => (
                <option value={x.name}>{x.name}</option>
              ))}
            </select>
          </label>
          <label style={{ fontSize: ".85rem" }}>
            Male host{" "}
            <select value={d.settings.voiceMale ?? ""} onChange={(e) => set({ voiceMale: (e.target as HTMLSelectElement).value })}>
              <option value="">Automatic</option>
              {voices.map((x) => (
                <option value={x.name}>{x.name}</option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      <p class="help">The hosts use the voice engine chosen in Settings → Voice (e.g. Phonon). Pick one female and one male voice; with Automatic, your Settings voice is host A and another voice is host B.</p>
    </div>
  );
}

interface AttentionItem {
  title: string;
  detail: string;
  replyId?: string;
  at?: string;
  link?: string;
}

function BriefAttention({ attention, openReply, openRoutines }: {
  attention: Record<"replies" | "calendar" | "deadlines" | "routines", AttentionItem[]>;
  openReply: (id: string) => void;
  openRoutines: () => void;
}) {
  const groups = [
    { label: "Replies still waiting", items: attention.replies },
    { label: "Upcoming appointments", items: attention.calendar },
    { label: "Staff Update deadlines", items: attention.deadlines },
    { label: "Routines", items: attention.routines },
  ];
  const when = (at: string) => {
    const dateOnly = at.length === 10;
    return new Date(dateOnly ? `${at}T12:00:00` : at).toLocaleString([], {
      weekday: "short", day: "numeric", month: "short", ...(dateOnly ? {} : { hour: "numeric", minute: "2-digit" }),
    });
  };
  return (
    <Section title="What needs your attention">
      {groups.every(({ items }) => !items.length) ? <p class="help">Nothing to follow up right now. Check Today for your full schedule.</p> : null}
      {groups.filter(({ items }) => items.length).map(({ label, items }) => (
        <div key={label}>
          <h3 style={{ fontSize: "1rem", margin: ".55rem 0 .2rem" }}>{label}</h3>
          {items.map((item) => (
            <div class="toggle" key={item.replyId ?? `${item.title}-${item.at ?? item.detail}`}>
              <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                <div><strong>{item.title}</strong></div>
                <div class="help">{item.at ? `${when(item.at)} · ` : ""}{item.detail}</div>
              </div>
              {item.replyId ? <button class="btn secondary small" style={{ flexShrink: 0 }} onClick={() => openReply(item.replyId!)}>Open reply</button>
                : item.link ? <a class="btn secondary small overview-source" style={{ flexShrink: 0 }} href={item.link} target="_blank" rel="noopener">Open source</a>
                : null}
            </div>
          ))}
          {label === "Routines" ? <button class="btn secondary small" onClick={openRoutines}>Open scheduling</button> : null}
        </div>
      ))}
    </Section>
  );
}

type ProgressItem = { title: string; detail: string; at?: string };

/** What is waiting on your OK and what DanDroid is working on (Morning Brief settings; today's brief only). */
function BriefProgress({ progress: p, openForYou, openJobs, openImprovements }: {
  progress: { waiting: ProgressItem[]; working: ProgressItem[]; waitingCount: number; workingCount: number; cards: boolean; improvements: boolean };
  openForYou: () => void;
  openJobs: () => void;
  openImprovements: () => void;
}) {
  const rows = (items: ProgressItem[], count: number) => <>
    {items.map((item, i) => <div class="toggle" key={i}>
      <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        <strong>{item.title}</strong>
        <div class="help">{item.detail}{item.at ? ` · ${new Date(item.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}` : ""}</div>
      </div>
    </div>)}
    {count > items.length && <p class="help">{`And ${count - items.length} more.`}</p>}
  </>;
  if (!p.waitingCount && !p.workingCount) return <Section title="Your OK and my jobs"><p class="help">Nothing is waiting on your OK, and no jobs are running.</p></Section>;
  return <>
    {p.waitingCount > 0 && <Section title="Waiting on your OK">
      {rows(p.waiting, p.waitingCount)}
      <div class="brief-go">
        {p.cards && <button class="btn secondary" onClick={openForYou}>Answer in For you</button>}
        {p.improvements && <button class="btn secondary" onClick={openImprovements}>Review improvements</button>}
      </div>
    </Section>}
    {p.workingCount > 0 && <Section title="Things I'm working on for you">
      {rows(p.working, p.workingCount)}
      <div class="brief-go"><button class="btn secondary" onClick={openJobs}>See ongoing jobs</button></div>
    </Section>}
  </>;
}

export function Briefing({ initialId, audioId, onBack, openReply, openRoutines, openForYou, openJobs, openImprovements, openGoals }: {
  initialId?: string;
  audioId?: string;
  onBack: () => void;
  openReply: (id: string) => void;
  openRoutines: () => void;
  openForYou: () => void;
  openJobs: () => void;
  openImprovements: () => void;
  openGoals: () => void;
}) {
  const [list, setList] = useState<any[] | null>(null);
  const [b, setB] = useState<any | null>(null);
  const [id, setId] = useState<string | undefined>(initialId);
  const [mode, setMode] = useState<"view" | "settings">("view");
  const [routine, setRoutine] = useState<any | null | undefined>(undefined);
  const load = () => {
    void api("briefings").then((l) => {
      setList(l);
      const want = id ?? l[0]?.id;
      if (want) void api(`briefings/${want}`).then(setB).catch(() => setB(null));
    });
    void api("brief/routine").then(setRoutine);
  };
  useEffect(load, [id]);
  useEffect(() => {
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [id]);
  const decide = async (eid: string, approve: boolean) => {
    try {
      const r = await api(`briefings/${b.id}/events/${eid}`, { body: { approve } });
      toast(r.status === "added" ? "Added to your calendar ✓" : r.status === "duplicate" ? "Already in your calendar" : r.status === "dismissed" ? "Dismissed" : `⚠️ ${r.detail}`);
      load();
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
  };
  const refresh = async () => {
    try {
      await api("brief/refresh", { body: {} });
      toast("Preparing a fresh brief… it appears here when ready.");
      setTimeout(load, 1500);
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    }
  };
  return (
    <>
      <div class="topbar wraps">
        <button class="icon-btn" onClick={mode === "settings" ? () => setMode("view") : onBack} aria-label="Back">
          <IconBack />
        </button>
        <h1>{mode === "settings" ? "Morning Brief settings" : "Morning Brief"}</h1>
        {mode === "view" ? (
          <>
            <button class="btn secondary small" onClick={refresh}>
              Refresh
            </button>
            <button class="btn secondary small" onClick={() => setMode("settings")}>
              Settings
            </button>
          </>
        ) : null}
      </div>
      <div class="page">
        {mode === "view" && audioId ? <AudioCard focusId={audioId} /> : null}
        {mode === "view" && b?.progress ? <BriefProgress progress={b.progress} openForYou={openForYou} openJobs={openJobs} openImprovements={openImprovements} /> : null}
        {mode === "view" && b?.goals ? <Section title="Your goals this week">
          {b.goals.map((g: ProgressItem) => <div class="toggle" key={g.title}><div style={{ minWidth: 0, overflowWrap: "anywhere" }}><strong>{g.title}</strong><div class="help">{g.detail}</div></div></div>)}
          <div class="brief-go"><button class="btn secondary" onClick={openGoals}>See your goals</button></div>
        </Section> : null}
        {mode === "view" && b?.attention ? <BriefAttention attention={b.attention} openReply={openReply} openRoutines={openRoutines} /> : null}
        {mode === "view" && !audioId ? <AudioCard /> : null}
        {mode === "settings" ? (
          <BriefSettings onDone={() => (setMode("view"), load())} />
        ) : !list ? (
          <p class="muted">Loading…</p>
        ) : !b ? (
          <div class="empty">
            <div class="big">📰</div>
            <p>No briefing yet.</p>
            <p class="help">{routine ? `The “${routine.title}” routine runs ${routine.scheduleText.toLowerCase()}.` : "Set it up, then tap Refresh to make the first one."}</p>
            <div class="inline" style={{ justifyContent: "center" }}>
              <button class="btn" onClick={refresh}>
                Make today's brief
              </button>
              <button class="btn secondary" onClick={() => setMode("settings")}>
                Settings
              </button>
            </div>
          </div>
        ) : (
          <>
            {list.length > 1 ? (
              <select style={{ marginBottom: ".8rem" }} value={b.id} onChange={(e) => setId(v(e))}>
                {list.map((x) => (
                  <option value={x.id}>
                    {x.date} · {new Date(x.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                    {x.warnings ? ` · ${x.warnings} to check` : ""}
                  </option>
                ))}
              </select>
            ) : null}
            <div class="section">
              <div class="muted" style={{ fontSize: ".85rem" }}>
                {new Date(`${b.date}T12:00:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })} · <span class={`pill ${b.day.schoolDay ? "ok" : "warn"}`}>{b.day.schoolDay ? "school day" : "no school"}</span> {b.day.reason}
              </div>
              <div style={{ marginTop: ".6rem" }}>
                <Markdown text={b.summary} />
              </div>
            </div>
            {b.warnings.length ? (
              <div class="section" style={{ boxShadow: "inset 0 0 0 1.5px var(--warn)" }}>
                <h2>⚠️ To check</h2>
                {b.warnings.map((w: string) => (
                  <p style={{ margin: ".3rem 0", fontSize: ".88rem" }}>{w}</p>
                ))}
              </div>
            ) : null}
            <Section title="Today">
              {b.schedule.length ? (
                b.schedule.map((e: any) => (
                  <div class="toggle">
                    <span>
                      <strong>{e.time}</strong> {e.title}
                      {e.prep ? <span class="pill warn" title="You may need to prepare for this"> 📝 may need preparation</span> : null}
                    </span>
                    <span class="muted" style={{ fontSize: ".75rem" }}>
                      {e.calendar}
                    </span>
                  </div>
                ))
              ) : (
                <p class="muted">Nothing in your calendars.</p>
              )}
              {b.day.events?.length ? <p class="help">School events: {b.day.events.join(", ")}</p> : null}
            </Section>
            <Section title="Staff Update">
              {b.staffUpdate ? (
                <>
                  <p style={{ margin: "0 0 .4rem" }}>
                    <a href={b.staffUpdate.link} target="_blank" rel="noopener">
                      {b.staffUpdate.name}
                    </a>{" "}
                    <span class="muted" style={{ fontSize: ".78rem" }}>
                      updated {new Date(b.staffUpdate.modified).toLocaleDateString()}
                    </span>
                  </p>
                  {b.staffUpdate.summary ? <Markdown text={b.staffUpdate.summary} /> : null}
                </>
              ) : (
                <p class="muted">This week's Staff Update wasn't found.</p>
              )}
            </Section>
            <Section title="Thursday sport">
              {b.sport?.sheet ? (
                <>
                  <p class="help">From tab “{b.sport.sheet}”</p>
                  {b.sport.rows.length ? (
                    <table style={{ width: "100%", fontSize: ".88rem", borderCollapse: "collapse" }}>
                      {b.sport.rows.map((r: string[]) => (
                        <tr>
                          {r.map((c) => (
                            <td style={{ padding: ".3rem", borderBottom: "1px solid var(--line)" }}>{c}</td>
                          ))}
                        </tr>
                      ))}
                    </table>
                  ) : (
                    <p class="muted">No rows for you on this week's sheet.</p>
                  )}
                </>
              ) : (
                <p class="muted">This week's sport sheet isn't available (see “To check”).</p>
              )}
            </Section>
            {b.notices.length ? (
              <Section title="Notices">
                {b.notices.map((n: string) => (
                  <p style={{ margin: ".3rem 0", fontSize: ".88rem" }}>• {n}</p>
                ))}
              </Section>
            ) : null}
            <Section title="Calendar">
              <p class="help">{b.calendarStatus}</p>
              {b.proposedEvents.length ? (
                b.proposedEvents.map((e: any) => (
                  <div style={{ padding: ".5rem 0", borderTop: "1px solid var(--line)" }}>
                    <strong>{e.summary}</strong>{" "}
                    <span class="muted" style={{ fontSize: ".8rem" }}>
                      {e.start.replace("T", " ")}
                      {e.durationMinutes ? ` · ${e.durationMinutes} min` : ""}
                    </span>
                    {e.reason ? <div class="muted" style={{ fontSize: ".8rem" }}>{e.reason}</div> : null}
                    {e.status === "proposed" || e.status === "failed" ? (
                      <div class="inline" style={{ marginTop: ".4rem" }}>
                        <button class="btn small" onClick={() => decide(e.id, true)}>
                          Add to calendar
                        </button>
                        <button class="btn secondary small" onClick={() => decide(e.id, false)}>
                          Dismiss
                        </button>
                        {e.status === "failed" ? <span class="pill bad">{e.detail}</span> : null}
                      </div>
                    ) : (
                      <div>
                        <span class={`pill ${e.status === "added" ? "ok" : ""}`}>{e.status}</span> <span class="muted" style={{ fontSize: ".78rem" }}>{e.detail}</span>
                      </div>
                    )}
                  </div>
                ))
              ) : (
                <p class="muted" style={{ fontSize: ".85rem" }}>
                  No events proposed.
                </p>
              )}
            </Section>
            {b.sources.length ? (
              <Section title="Sources">
                {b.sources.map((s: any) => (
                  <p style={{ margin: ".3rem 0", fontSize: ".85rem" }}>
                    {s.url ? (
                      <a href={s.url} target="_blank" rel="noopener">
                        {s.label}
                      </a>
                    ) : (
                      s.label
                    )}
                  </p>
                ))}
              </Section>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
