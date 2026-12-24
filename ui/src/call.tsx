import { IconCaptions, IconMic, IconMicOff, IconX } from "./icons.tsx";
import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { EarsSetup, getEars, offerBetter, type Ears } from "./ears.tsx";

type Phase = "connecting" | "listening" | "thinking" | "speaking" | "on-hold" | "ended";

/** What the message box does during a conversation: mute, close, and typing instead of talking. */
export interface VoiceControl { muted: boolean; active: boolean; mute: () => void; close: () => void; send: (text: string) => void }

/**
 * Voice mode: one moving shape and three buttons. You talk, it answers, you talk over it whenever you like.
 * The engine runs the conversation (it keeps going with the screen off); this only shows it.
 * With `control` it's part of a chat: only the shape is drawn here, the words arrive as normal messages, and the
 * message box has the buttons. On its own screen (a bot is calling) it draws everything.
 */
export function CallScreen({ callId, botId, onEnd, control }: { callId?: string; botId?: string; onEnd: () => void; control?: (c: VoiceControl | null) => void }) {
  const [ears, setEars] = useState<Ears | null>(null);
  const [go, setGo] = useState(Boolean(callId)); // a call from the bot is answered straight away
  useEffect(() => {
    if (go) return;
    void getEars().then((e) => ((e.ready ? !offerBetter(e) : !e.canGet) ? setGo(true) : setEars(e)));
  }, []);
  if (!go && control) return <div class="voice-inline">{ears ? <EarsSetup first={ears} onReady={() => setGo(true)} onSkip={() => setGo(true)} /> : <div class="orb connecting" />}</div>;
  if (!go)
    return (
      <div class="voice">
        <div class="voice-mid">{ears ? <EarsSetup first={ears} onReady={() => setGo(true)} onSkip={() => setGo(true)} /> : <div class="orb connecting" />}</div>
        <div class="voice-bar">
          <button class="voice-btn end" aria-label="Close" onClick={onEnd}><IconX /></button>
        </div>
      </div>
    );
  return <VoiceMode callId={callId} botId={botId} onEnd={onEnd} control={control} />;
}

function VoiceMode({ callId, botId, onEnd, control }: { callId?: string; botId?: string; onEnd: () => void; control?: (c: VoiceControl | null) => void }) {
  const [live, setLive] = useState<any>({ phase: "connecting", lines: [] });
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  const [captions, setCaptions] = useState(false);
  const [typed, setTyped] = useState("");
  const id = useRef<string | undefined>(callId);
  const left = useRef(false);
  const orb = useRef<HTMLDivElement>(null);
  const phase: Phase = live.phase;

  const close = () => {
    if (left.current) return;
    left.current = true;
    if (id.current) void api(`calls/${id.current}/end`, { body: {} }).catch(() => {});
    onEnd();
  };

  useEffect(() => {
    let gone = false;
    let timer: any;
    const poll = async () => {
      try {
        const l = await api(`calls/${id.current}/live`);
        if (gone) return;
        setLive(l);
        // Over (you said goodbye, or it went quiet): straight back to the chat. A reason to read stays on screen.
        if (l.phase === "ended") return l.note ? setProblem(l.note) : close();
      } catch {
        /* keep trying */
      }
      if (!gone) timer = setTimeout(poll, 250);
    };
    (async () => {
      try {
        if (!id.current) id.current = (await api("calls/start", { body: botId ? { botId } : {} })).id;
        if (gone) return void api(`calls/${id.current}/end`, { body: {} }).catch(() => {});
        void Promise.all([api(`calls/${id.current}`), api("state")]).then(([c, s]) => setName(s.bots.find((b: any) => b.id === c.botId)?.name ?? "")).catch(() => {});
        await api(`calls/${id.current}/run`, { body: {} });
        void poll();
      } catch (e) {
        setProblem((e as Error).message);
      }
    })();
    return () => {
      gone = true;
      clearTimeout(timer);
      // Leaving the screen ends it, so the microphone is never left on by accident.
      if (!left.current && id.current) (left.current = true), void api(`calls/${id.current}/end`, { body: {} }).catch(() => {});
    };
  }, []);

  // The shape follows your voice, smoothly.
  useEffect(() => {
    let gone = false;
    let want = 0;
    let now = 0;
    let frame = 0;
    let quietest = -60;
    const ask = async () => {
      const r = await api("voice/level").catch(() => null);
      if (gone) return;
      const db = Number(r?.level ?? -90);
      if (db > -89) quietest = db < quietest ? db : quietest + 0.05;
      // Only a voice moves it, not the room.
      want = r?.speaking || r?.voice === false || db < -89 ? 0 : Math.min(1, Math.max(0, (db - quietest - 6) / 28));
      setTimeout(ask, 90);
    };
    const draw = () => {
      now += (want - now) * (want > now ? 0.35 : 0.12);
      orb.current?.style.setProperty("--v", now.toFixed(3));
      frame = requestAnimationFrame(draw);
    };
    void ask();
    draw();
    return () => ((gone = true), cancelAnimationFrame(frame));
  }, []);

  // It keeps hearing you without making out the words, and a much better listener is a download away: offer it, once.
  const [better, setBetter] = useState<Ears | null>(null);
  const missed = Number(live.unheard ?? 0) >= 2;
  useEffect(() => {
    if (missed) void getEars().then((e) => e.better && !e.downloading && setBetter(e));
  }, [missed]);

  const mute = () => {
    const on = !live.muted;
    setLive({ ...live, muted: on });
    void api(`calls/${id.current}/mute`, { body: { on } }).catch(() => {});
  };
  const say = (text: string) => {
    void api(`calls/${id.current}/typed`, { body: { text } }).catch((e) => setProblem((e as Error).message));
  };
  const send = () => {
    const text = typed.trim();
    if (!text) return;
    setTyped("");
    say(text);
  };
  useEffect(() => control?.({ muted: Boolean(live.muted), active: Boolean(live.active), mute, close, send: say }), [live.muted, live.active]);
  useEffect(() => () => control?.(null), []);
  const permission = /permission/i.test(problem || live.note || "");
  const taken = Boolean(live.blocked) && /another app/i.test(live.note || "");
  const stuck = Boolean(live.blocked || problem || live.canTypeReply);
  const said: Record<Phase, string> = { connecting: "Connecting", listening: live.muted ? "Muted" : "Listening", thinking: "Thinking", speaking: "Talking", "on-hold": "On hold", ended: "Ended" };
  const middle = (
    <>
        <div
          ref={orb}
          class={`orb ${phase}${live.muted ? " muted" : ""}${stuck ? " stuck" : ""}`}
          onClick={() => phase === "on-hold" && void api(`calls/${id.current}/resume`, { body: {} })}
        />
        <span class="sr-only" role="status">{said[phase]}</span>
        {phase === "on-hold" ? <p class="voice-hint">On hold. Say “{name}”, or tap to carry on.</p> : null}
        {stuck ? (
          <div class="voice-problem" role="alert">
            <b>{taken ? "Another app is using the microphone" : live.blocked ? "Your phone is blocking the microphone" : permission ? "DanDroid needs the microphone" : "I can't hear you"}</b>
            <p>
              {taken ? "Pull down from the top of the screen and tap the green dot to see which one, then close it. I'll start listening by myself."
                : live.blocked
                ? "Swipe down from the top of the screen and turn “Mic access” on. Also close any other app that's recording or on a call. I'll start listening by myself."
                : problem || live.note || "You can type instead."}
            </p>
            {live.blocked || permission ? <button class="btn small" onClick={() => void api(live.blocked ? "system/app" : "system/microphone", { body: {} }).catch(() => {})}>{live.blocked ? "App permissions" : "Allow microphone"}</button> : null}
            {live.active && !control ? (
              <div class="inline">
                <input value={typed} placeholder="Type instead" onInput={(e) => setTyped((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === "Enter" && send()} />
                <button class="btn small" disabled={!typed.trim()} onClick={send}>Send</button>
              </div>
            ) : null}
          </div>
        ) : null}
        {better && !stuck ? <EarsSetup brief first={better} onReady={() => setBetter(null)} onSkip={() => setBetter(null)} /> : null}
        {captions && !control ? (
          <div class="voice-lines">
            {live.lines.slice(-3).map((l: any) => <p class={l.who === "you" ? "mine" : ""}>{l.text}</p>)}
          </div>
        ) : null}
    </>
  );
  if (control) return <div class="voice-inline">{middle}</div>;
  return (
    <div class="voice">
      <div class="voice-name">{name}</div>
      <div class="voice-mid">{middle}</div>
      <div class="voice-bar">
        <button class={`voice-btn ${captions ? "on" : ""}`} aria-label="Captions" aria-pressed={captions} onClick={() => setCaptions(!captions)}><IconCaptions /></button>
        <button class={`voice-btn ${live.muted ? "on" : ""}`} aria-label={live.muted ? "Unmute" : "Mute"} aria-pressed={Boolean(live.muted)} onClick={mute}>{live.muted ? <IconMicOff /> : <IconMic />}</button>
        <button class="voice-btn end" aria-label="End" onClick={close}><IconX /></button>
      </div>
    </div>
  );
}

/** Settings → Voice & assistant → Calls with Maus. */
export function CallSettings() {
  const [d, setD] = useState<any | null>(null);
  const [may, setMay] = useState<{ ok: boolean; reason: string } | null>(null);
  const load = () => void api("calls").then(setD);
  useEffect(() => {
    load();
    void api("calls/may").then(setMay).catch(() => {});
  }, []);
  if (!d) return <p class="muted">Loading…</p>;
  const s = d.settings;
  const save = async (p: any) => {
    await api("calls/settings", { method: "PUT", body: p });
    load();
    void api("calls/may").then(setMay).catch(() => {});
  };
  const DAYS = ["S", "M", "T", "W", "T", "F", "S"];
  const setLock = (i: number, p: any) => save({ lockouts: s.lockouts.map((w: any, j: number) => (j === i ? { ...w, ...p } : w)) });
  return (
    <div class="section">
      <h2>Calls with {d.bot ? d.bot.name : "Maus"}</h2>
      <p class="help">Only this bot can call you, and you can call it from its chat (📞). It never rings during an event in your calendars (10 minutes either side), during lock-out times, or more than {s.maxPerHour} times an hour. If your calendar can't be checked, it doesn't ring — it leaves a quiet note.</p>
      <label class="toggle">
        <span>Allow calls</span>
        <input type="checkbox" checked={s.enabled} onChange={() => save({ enabled: !s.enabled })} />
      </label>
      {may ? (
        <p class="help">
          Right now: {may.ok ? <span class="pill ok">Maus could call</span> : <span class="pill warn">no calls</span>} {may.ok ? "" : may.reason}
        </p>
      ) : null}
      <h2 style={{ marginTop: ".8rem" }}>Lock-out times (no calls)</h2>
      {s.lockouts.map((w: any, i: number) => (
        <div style={{ padding: ".4rem 0", borderTop: "1px solid var(--line)" }}>
          <div class="inline">
            <input style={{ maxWidth: "8rem" }} value={w.label ?? ""} placeholder="Label" onChange={(e) => setLock(i, { label: (e.target as HTMLInputElement).value })} />
            <input type="time" value={w.start} onChange={(e) => setLock(i, { start: (e.target as HTMLInputElement).value })} />
            <span class="muted">to</span>
            <input type="time" value={w.end} onChange={(e) => setLock(i, { end: (e.target as HTMLInputElement).value })} />
            <button class="btn secondary small" onClick={() => save({ lockouts: s.lockouts.filter((_: any, j: number) => j !== i) })}>
              ✕
            </button>
          </div>
          <div class="seg" style={{ marginTop: ".3rem" }}>
            {DAYS.map((dname, di) => (
              <button class={w.days.includes(di) ? "on" : ""} onClick={() => setLock(i, { days: w.days.includes(di) ? w.days.filter((x: number) => x !== di) : [...w.days, di].sort() })}>
                {dname}
              </button>
            ))}
          </div>
        </div>
      ))}
      <button class="btn secondary small" style={{ marginTop: ".4rem" }} onClick={() => save({ lockouts: [...s.lockouts, { days: [1, 2, 3, 4, 5], start: "08:30", end: "15:15", label: "School" }] })}>
        + Add lock-out time
      </button>
      <div class="field" style={{ marginTop: ".8rem" }}>
        <label>Your name (Maus greets you with it: “Morning, Dan!”)</label>
        <input value={s.userName ?? ""} placeholder={d.knownName || "e.g. Dan"} onChange={(e) => save({ userName: (e.target as HTMLInputElement).value.trim() })} />
      </div>
      <div class="field">
        <label>Most calls per hour</label>
        <input type="number" min="1" max="10" value={s.maxPerHour} onChange={(e) => save({ maxPerHour: Number((e.target as HTMLInputElement).value) || 1 })} />
      </div>
      <button
        class="btn secondary"
        onClick={async () => {
          const c = await api("calls/test", { body: { reason: "Test call" } });
          if (c.state === "blocked") alert(`No ring: ${c.detail}`);
          load();
        }}
      >
        Test: have {d.bot?.name ?? "Maus"} call me
      </button>
      {d.log.length ? (
        <>
          <h2 style={{ marginTop: ".8rem" }}>Recent calls</h2>
          {d.log.slice(0, 8).map((c: any) => (
            <div class="muted" style={{ fontSize: ".8rem" }}>
              {new Date(c.at).toLocaleString()} · {c.direction === "incoming" ? "Maus → you" : "you → Maus"} · {c.state}
              {c.detail ? ` (${c.detail})` : ""}
            </div>
          ))}
        </>
      ) : null}
    </div>
  );
}
