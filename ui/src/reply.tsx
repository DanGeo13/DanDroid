import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { dictate, startInstructionRecording, type InstructionRecording } from "./dictate.ts";
import { IconBack } from "./icons.tsx";
import { ResponseActions, copyText, toast } from "./actions.tsx";

const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }) + " " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
};

/**
 * One message that may need a reply, with its draft: the same card in Reply
 * Desk and in any bot's chat. The accent colour shows the service. Email is
 * sent only after you approve the exact final text and recipient (any edit
 * needs approving again); WhatsApp opens with the draft prefilled; other apps
 * get Copy reply + Open conversation. Opening or copying keeps it pending.
 */
export function ReplyCard({ id, item, focus = false, openBot, onChange }: { id: string; item?: any; focus?: boolean; openBot?: (botId: string, text: string) => void; onChange?: () => void }) {
  const [it, setIt] = useState<any | null>(item ?? null);
  const [text, setText] = useState(item?.draft?.text ?? "");
  const [to, setTo] = useState(item?.draft?.to ?? (item?.source?.kind === "email" ? item.source.from : ""));
  const [expanded, setExpanded] = useState(focus);
  const compact = Boolean(item);
  const details = !compact || expanded;
  const [busy, setBusy] = useState("");
  const [review, setReview] = useState<{ body: string; to: string; text: string } | null>(null);
  const [approved, setApproved] = useState<string | null>(null);
  const [showCtx, setShowCtx] = useState(false);
  const [snooze, setSnooze] = useState(false);
  const [remindAt, setRemindAt] = useState("");
  const [direction, setDirection] = useState("");
  const [listening, setListening] = useState<"starting" | "recording" | "processing" | "legacy" | null>(null);
  const recording = useRef<InstructionRecording>();
  const [dictationFailed, setDictationFailed] = useState(false);
  useEffect(() => () => recording.current?.cancel(), []);
  const [draftError, setDraftError] = useState("");
  const tried = useRef<string>();
  const requestDrafts = async (automatic = false, mode?: "revise" | "new") => {
    setBusy("draft");
    setDraftError("");
    try {
      const result = await api(`replies/${id}/draft`, {
        body: { two: true, automatic, mode, instruction: mode ? direction : undefined, current: mode ? text : undefined },
      });
      setIt((previous: any) => previous?.at === result.at ? { ...previous, suggestions: result.suggestions } : previous);
      onChange?.();
    } catch (e) {
      setDraftError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  useEffect(() => {
    if (!compact || !expanded || !it || it.status !== "pending" || !it.cardAttention || it.draft?.text || it.suggestions?.texts?.length || busy || tried.current === it.at) return;
    tried.current = it.at;
    void requestDrafts(true);
  }, [compact, expanded, it, busy]);
  const receive = (x: any) => {
    setIt(x);
    setText((t: string) => (t && t !== x.draft?.text && document.activeElement?.tagName === "TEXTAREA" ? t : x.draft?.text ?? ""));
    setTo((t: string) => t || x.draft?.to || (x.source?.kind === "email" ? x.source.from : ""));
  };
  const load = () => void api(`replies/${id}`).then(receive).catch(() => setIt(false));
  useEffect(() => {
    if (item) receive(item);
    else load();
  }, [id, item]);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) {
      setExpanded(true);
      card.current?.scrollIntoView({ block: "nearest" });
    }
  }, [focus]);
  if (it === false) return <div class="note">This Reply Desk message is gone.</div>;
  if (!it) return <div class="note">Loading…</div>;
  const svc = it.serviceInfo ?? { label: it.service, accent: "#777", reply: "copy" };
  const done = it.status !== "pending";
  const act = async (label: string, fn: () => Promise<any>, ok?: string) => {
    setBusy(label);
    try {
      await fn();
      if (ok) toast(ok);
      load();
      onChange?.();
    } catch (e) {
      toast(`⚠️ ${(e as Error).message}`);
    } finally {
      setBusy("");
    }
  };
  // Any change to the text or recipient after approving needs a fresh approval.
  const edit = (v: string) => {
    setText(v);
    setApproved(null);
    setReview(null);
  };
  const editTo = (v: string) => {
    setTo(v);
    setApproved(null);
    setReview(null);
  };
  const save = () => api(`replies/${id}/draft`, { method: "PUT", body: { text, to } });
  const statusLabel: Record<string, string> = { handled: "✓ Handled", "no-reply": "No reply needed", snoozed: `Snoozed${it.snoozeUntil ? ` until ${when(it.snoozeUntil)}` : ""}` };
  const draft = () => {
    setExpanded(true);
    if (!it.suggestions?.texts?.length) {
      tried.current = it.at;
      void requestDrafts();
    }
  };
  const appendDirection = (words: string) => {
    if (words.trim()) setDirection((previous) => [previous, words.trim()].filter(Boolean).join(" "));
  };
  const speakDirection = async (usePhoneDictation = false) => {
    setListening("starting");
    if (!usePhoneDictation) setDictationFailed(false);
    try {
      recording.current = usePhoneDictation ? undefined : startInstructionRecording((state, value) => {
        if (state === "recording" || state === "processing") {
          setListening(state);
          return;
        }
        recording.current = undefined;
        setListening(null);
        if (state === "done" && value) appendDirection(value);
        if (state === "error") {
          setDictationFailed(true);
          if (value) toast(value);
        }
      });
      if (recording.current) return;
      setListening("legacy");
      appendDirection(await dictate());
    } catch (e) {
      toast((e as Error).message);
    }
    setListening(null);
  };
  const cancelRecording = () => {
    recording.current?.cancel();
    recording.current = undefined;
    setListening(null);
  };
  const setReminder = (body: { snooze: string } | { until: string }) => act("remind", async () => {
    await api(`replies/${id}/mark`, { body: { status: "snoozed", ...body } });
    setSnooze(false);
  }, "Reminder set");
  const handled = () => act("mark", () => api(`replies/${id}/mark`, { body: { status: "handled" } }), "Marked handled");
  const preview = it.cardPreview ?? it.subject ?? it.text;
  return (
    <div class={`reply-card${compact ? " reply-card-compact" : ""}`} ref={card}>
      <div class="reply-head">
        <span class="svc">
          {svc.label}
        </span>
        <strong class="reply-sender">{it.sender}</strong>
        {!compact && it.conversation && it.conversation !== it.sender ? <span class="muted"> · {it.conversation}</span> : null}
        <span class="muted" style={{ marginLeft: "auto", fontSize: ".8rem" }}>
          {when(it.at)}
        </span>
      </div>
      {compact ? (
        <>
          <div class="reply-quick-actions">
            <button class="btn secondary" disabled={Boolean(busy)} onClick={draft}>{busy === "draft" ? "Drafting…" : "Drafts"}</button>
            <button class="btn secondary" disabled={Boolean(busy) || it.status === "handled"} onClick={handled}>Handled</button>
            <button class="btn secondary" disabled={Boolean(busy)} aria-expanded={snooze} onClick={() => setSnooze(!snooze)}>Remind me</button>
            <button class="btn secondary" aria-expanded={expanded} disabled={Boolean(listening)} onClick={() => setExpanded(!expanded)}>Details</button>
          </div>
          {!expanded ? <div class="reply-card-preview">{preview}</div> : null}
        </>
      ) : null}
      {snooze ? (
        <div class="reply-ctx">
          <div class="reply-buttons">
            {([["hour", "In an hour"], ["later", "Later today"], ["evening", "This evening"], ["tomorrow", "Tomorrow morning"]] as const).map(([preset, label]) => (
              <button key={preset} class="btn secondary small" disabled={Boolean(busy)} onClick={() => void setReminder({ snooze: preset })}>
                {label}
              </button>
            ))}
          </div>
          <form onSubmit={(e) => {
            e.preventDefault();
            const target = new Date(remindAt);
            if (!Number.isFinite(target.getTime()) || target.getTime() <= Date.now()) return toast("Choose a future date and time.");
            void setReminder({ until: target.toISOString() });
          }}>
            <label class="field">Choose a date and time
              <input type="datetime-local" value={remindAt} required onInput={(e) => setRemindAt(e.currentTarget.value)} />
            </label>
            <button class="btn secondary small" disabled={Boolean(busy)}>Set reminder</button>
          </form>
        </div>
      ) : null}
      {details ? (
        <>
          {compact && it.conversation && it.conversation !== it.sender ? <div class="muted">{it.conversation}</div> : null}
          {it.subject ? <div style={{ fontWeight: 600, marginTop: ".2rem" }}>{it.subject}</div> : null}
          <div class="reply-text">{it.text}</div>
          <div class="muted" style={{ fontSize: ".78rem" }}>
            {it.preview ? <span class="pill">Preview</span> : null} {it.likely ? `May need a reply — ${it.reason}` : it.reason}{it.secondOpinion && !it.secondOpinion.applied ? <span class="help"> · Decision model: {it.secondOpinion.key === "yes" ? "probably needs a reply" : "probably no reply needed"}</span> : null}
            {it.openedAt && !done ? " · opened, still pending" : ""}
            {it.copiedAt && !done ? " · copied, still pending" : ""}
            {done ? ` · ${statusLabel[it.status] ?? it.status}` : ""}
            {it.sent ? ` · sent via ${it.sent.via}` : ""}
          </div>
          {it.context?.length ? (
            <div style={{ marginTop: ".3rem" }}>
              <button class="btn secondary small" onClick={() => setShowCtx(!showCtx)}>
                {showCtx ? "Hide conversation" : `Conversation (${it.context.length})`}
              </button>
              {showCtx ? (
                <div class="reply-ctx">
                  {it.context.map((m: any) => (
                    <div>
                      <strong>{m.who || "?"}:</strong> {m.text}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          <div class="reply-ctx">
            {busy === "draft" ? <p class="help" role="status">Preparing two drafts…</p> : null}
            {draftError ? <p class="help" role="status">{draftError}</p> : null}
            {it.suggestions?.texts?.map((suggestion: string, index: number) => (
              <div class="toggle" key={suggestion}>
                <span class="reply-text">{suggestion}</span>
                <button class="btn secondary small" disabled={Boolean(busy)} onClick={() => {
                  edit(suggestion);
                  void act("choose", () => api(`replies/${id}/draft`, { method: "PUT", body: { text: suggestion, to } }));
                }} style={{ flexShrink: 0 }}>Use draft {index + 1}</button>
              </div>
            ))}
            <label class="field">How should the reply change?
              <textarea rows={2} value={direction} placeholder="Make it shorter, or suggest a different time" onInput={(e) => setDirection(e.currentTarget.value)} />
            </label>
            {listening && listening !== "legacy" ? (
              <div role="status">
                <p class="help">{listening === "starting" ? "Opening the microphone…" : listening === "recording" ? "Recording for up to 2 minutes. Tap Done when you’ve finished." : "Transcribing your instructions…"}</p>
                <div class="reply-buttons">
                  <button class="btn" disabled={listening !== "recording"} onClick={() => recording.current?.finish()}>Done</button>
                  <button class="btn secondary" onClick={cancelRecording}>Cancel</button>
                </div>
              </div>
            ) : null}
            <div class="reply-buttons">
              {!listening || listening === "legacy" ? <button class="btn secondary small" disabled={Boolean(listening) || Boolean(busy)} onClick={() => void speakDirection()}>
                {listening ? "Listening…" : "Speak instructions"}
              </button> : null}
              {dictationFailed && !listening ? <button class="btn secondary small" disabled={Boolean(busy)} onClick={() => void speakDirection(true)}>Use phone dictation</button> : null}
              <button class="btn secondary small" disabled={!text.trim() || !direction.trim() || Boolean(busy) || Boolean(listening)} onClick={() => void requestDrafts(false, "revise")}>Refine reply</button>
              <button class="btn secondary small" disabled={Boolean(busy) || Boolean(listening)} onClick={() => void requestDrafts(false, "new")}>Try a different reply</button>
            </div>
          </div>
          {it.source?.kind === "email" ? (
            <label class="field" style={{ marginTop: ".5rem" }}>
              <span class="muted" style={{ fontSize: ".8rem" }}>
                To
              </span>
              <input value={to} onInput={(e) => editTo((e.target as HTMLInputElement).value)} aria-label="Recipient" />
            </label>
          ) : null}
          <textarea class="reply-draft" rows={Math.min(12, Math.max(3, text.split("\n").length + 1))} placeholder="Your reply…" value={text} onInput={(e) => edit((e.target as HTMLTextAreaElement).value)} onBlur={() => text !== (it.draft?.text ?? "") && void save()} aria-label="Reply draft" />
          {text ? <ResponseActions id={`draft-${id}`} text={text} title={`Reply to ${it.sender}`} openBot={openBot} /> : null}
          {it.source?.kind === "email" && text.trim() ? (
            <button
              class="btn reply-send"
              disabled={Boolean(busy)}
              onClick={() => {
                if (!to.trim()) return toast("Add who the email should go to first.");
                void act("review", async () => setReview({ body: (await api<{ body: string }>(`replies/${id}/preview`, { body: { text } })).body, to, text }));
              }}
            >
              Send
            </button>
          ) : null}
          {review ? (
            <div class="reply-review" role="group" aria-label="Send this reply?">
              <strong>Send this reply?</strong>
              <div>
                <strong>To:</strong> {review.to}
              </div>
              <div>
                <strong>Subject:</strong> {it.subject ? `Re: ${it.subject.replace(/^re:\s*/i, "")}` : "(same conversation)"}
              </div>
              <pre>{review.body}</pre>
              <div class="inline" style={{ gap: ".4rem" }}>
                <button
                  class="btn reply-send"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    act(
                      "send",
                      async () => {
                        // Approval is for exactly this text and recipient.
                        await api(`replies/${id}/approve`, { body: { text: review.text, to: review.to } });
                        setApproved(review.body);
                        await api(`replies/${id}/send`, { body: { text: review.text, to: review.to } });
                        setReview(null);
                      },
                      "Sent ✓",
                    )
                  }
                >
                  Yes, send
                </button>
                <button class="btn secondary reply-send" disabled={Boolean(busy)} onClick={() => setReview(null)}>
                  Don’t send
                </button>
              </div>
              {approved ? <p class="help">Approved this exact text.</p> : null}
            </div>
          ) : null}
          <div class="reply-buttons">
            {!compact ? <button class="btn secondary small" disabled={Boolean(busy)} onClick={draft}>
              {busy === "draft" ? "Drafting…" : "Draft replies"}
            </button> : null}
            {it.service === "whatsapp" ? (
              <button class="btn small" disabled={!text.trim() || Boolean(busy)} onClick={() => act("wa", () => api(`replies/${id}/whatsapp`, { body: { text } }), "WhatsApp opened with your reply — pick the chat and send.")}>
                Open in WhatsApp
              </button>
            ) : null}
            {svc.reply === "copy" || (svc.reply === "send" && it.source?.kind !== "email") ? (
              <button
                class="btn small"
                disabled={!text.trim() || Boolean(busy)}
                onClick={() =>
                  act("copy", async () => {
                    await copyText(text);
                    await api(`replies/${id}/copied`, { body: { text } });
                  }, "Reply copied — paste it in the conversation.")
                }
              >
                Copy reply
              </button>
            ) : null}
            {it.service !== "whatsapp" || !text ? (
              <button class="btn secondary small" disabled={Boolean(busy)} onClick={() => act("open", () => api(`replies/${id}/open`, { body: {} }))}>
                Open conversation
              </button>
            ) : null}
          </div>
          <div class="reply-buttons">
            {!compact ? <button class="btn secondary small" onClick={handled}>Handled</button> : null}
            <button class="btn secondary small" onClick={() => act("mark", () => api(`replies/${id}/mark`, { body: { status: "no-reply" } }), "No reply needed")}>
              No reply needed
            </button>
            {!compact ? <button class="btn secondary small" aria-expanded={snooze} onClick={() => setSnooze(!snooze)}>Remind me</button> : null}
            {done ? (
              <button class="btn secondary small" onClick={() => act("mark", () => api(`replies/${id}/mark`, { body: { status: "pending" } }))}>
                Back to pending
              </button>
            ) : null}
          </div>
        </>
      ) : null}

    </div>
  );
}

/** Reply Desk: everything that may need your reply, in one place. */
export function ReplyDesk({ focusId, onBack, openBot }: { focusId?: string; onBack: () => void; openBot?: (botId: string, text: string) => void }) {
  const [tab, setTab] = useState<"pending" | "other" | "snoozed" | "handled" | "no-reply">("pending");
  const [items, setItems] = useState<any[] | null>(null);
  const [src, setSrc] = useState<any | null>(null);
  const [setup, setSetup] = useState(false);
  const request = useRef(0);
  const [loadError, setLoadError] = useState(false);
  const load = () => {
    const current = ++request.current;
    const query = tab === "other" ? "status=pending&attention=other" : tab === "pending" ? "status=pending&attention=needs" : `status=${tab}`;
    void api(`replies?${query}`).then((r) => {
      if (current !== request.current) return;
      setItems(r.items);
      setLoadError(false);
    }).catch(() => {
      if (current === request.current) setLoadError(true);
    });
  };
  useEffect(() => {
    setItems(null);
    setLoadError(false);
    load();
  }, [tab]);
  useEffect(() => {
    if (!focusId) return;
    let active = true;
    void api(`replies/${focusId}`).then((item) => {
      if (active) setTab(item.status === "pending" && item.cardAttention === 0 ? "other" : item.status);
    }).catch(() => {});
    return () => { active = false; };
  }, [focusId]);
  useEffect(() => {
    void api("replies/sources").then(setSrc).catch(() => {});
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [tab]);
  const toggle = async (service: string, on: boolean) => setSrc(await api(`replies/sources/${service}`, { method: "PUT", body: { on } }).catch((e) => (toast(`⚠️ ${(e as Error).message}`), src)));
  return (
    <>
      <div class="topbar">
        <button class="icon-btn" onClick={onBack} aria-label="Back">
          <IconBack />
        </button>
        <h1>Reply Desk</h1>
        <button class="btn secondary small" onClick={() => void api("replies/refresh", { body: {} }).then((r) => (load(), toast(r.problems?.length ? `⚠️ ${r.problems[0]}` : `Email checked${r.added ? `: ${r.added} new` : ""}`)))}>
          Refresh
        </button>
        <button class="btn secondary small" onClick={() => setSetup(!setup)}>
          Sources
        </button>
      </div>
      <div class="page">
        {setup && src ? (
          <div class="section">
            <h2>What Reply Desk reads</h2>
            <p class="help">Email comes from Gmail in Connected apps (full messages, sending after your approval). Messaging apps are read from their notifications (previews only), and only the ones you switch on.{src.notificationAccess ? "" : " DanDroid needs notification access first: Settings → Phone → Notification reading."}</p>
            {src.services
              .filter((s: any) => s.installed || s.service === "gmail")
              .map((s: any) => (
                <label class="toggle">
                  <span>
                    <span class="dot" style={{ background: s.accent }} /> {s.label} <span class="muted">· {s.reply === "send" ? "send after approval" : s.reply === "prefill" ? "opens prefilled" : "copy + open"}</span>
                  </span>
                  {s.service === "gmail" ? <span class="muted">{s.reading ? "connected" : "connect in Settings → Connected apps"}</span> : <input type="checkbox" checked={s.reading} onChange={(e) => toggle(s.service, (e.target as HTMLInputElement).checked)} />}
                </label>
              ))}
          </div>
        ) : null}
        <div class="seg reply-tabs">
          {(
            [
              ["pending", "Needs attention"],
              ["other", "Other"],
              ["snoozed", "Snoozed"],
              ["handled", "Handled"],
              ["no-reply", "No reply"],
            ] as const
          ).map(([k, label]) => (
            <button key={k} class={tab === k ? "on" : ""} aria-pressed={tab === k} onClick={() => setTab(k)}>
              {label}
            </button>
          ))}
        </div>
        {loadError ? <p class="muted" role="status">Couldn’t load Reply Desk. Try Refresh.</p> : null}
        {!items && !loadError ? <p class="muted">Loading…</p> : null}
        {items?.length === 0 ? <p class="muted">{tab === "pending" ? "Nothing needs your reply or attention." : "Nothing here."}</p> : null}
        {items?.map((item) => <ReplyCard id={item.id} key={item.id} item={item} focus={focusId === item.id} openBot={openBot} onChange={load} />)}
      </div>
    </>
  );
}
