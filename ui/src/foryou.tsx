import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "./api.ts";
import { CardView } from "./chat.tsx";
import type { Bot, Card } from "./types.ts";
import { IconCheck } from "./icons.tsx";
import { ScreenHeader } from "./nav/header.tsx";
import { feature, forYouItems, parseLink, type Feature, type NavContext, type Route } from "./nav/registry.ts";
import { PlanRows, todayDate, upcomingPlans, useDay, useRoute } from "./payday.tsx";

type Preview<T> = { count: number; items: T[] };
type Feed = {
  replies: Preview<{ id: string; sender: string; app: string; text: string }> | null;
  tasks: Preview<{ id: string; title: string }> | null;
  alerts: { id: string; title: string; body: string; cardId?: string; botId?: string; link?: string }[] | null;
  work: { id: string; title: string; status: string; canStop: boolean }[] | null;
  briefs: { id: string; date: string }[] | null;
};
type Go = (v: Route) => void;
type Retry = () => void;

function Problem({ name, retry }: { name: string; retry: Retry }) {
  return <div class="feed-line" role="alert">Couldn't load {name}. <button onClick={retry}>Try again</button></div>;
}

function Action({ path, done, title }: { path: string; done: Retry; title?: string }) {
  const [status, setStatus] = useState("");
  const run = async () => {
    setStatus("busy");
    try {
      await api(path, { body: title ? { done: true } : {} });
      done();
      setStatus("done");
    } catch { setStatus("failed"); }
  };
  return <button class="feed-action" aria-label={title ? `Mark "${title}" done` : undefined}
    disabled={status === "busy" || status === "done"} onClick={run}>
    {status === "failed" ? "Try again" : status === "done" ? "Done" : title ? <span class="tick"><IconCheck /></span> : "Stop"}
  </button>;
}

function Day({ go, briefs, retry }: { go: Go; briefs?: Feed["briefs"]; retry: Retry }) {
  const day = useDay();
  const plans = upcomingPlans(day);
  const brief = briefs?.find((b) => b.date === todayDate());
  const { todayPlans, journeys, weather, warning, journeyKeys } = day;
  const problem = todayPlans.error || todayPlans.data?.problem;
  if (!plans.length && !warning && !brief && !problem && !journeys.error && !weather.error && briefs !== null) return null;
  return <section>
    <h2>Today</h2>
    {todayPlans.data?.connect ? <button class="feed-item" onClick={() => go({ kind: "settings", tab: "Connected apps" })}>Connect your calendar<small>See today's plans here</small></button>
      : problem && <Problem name="your calendar" retry={todayPlans.retry} />}
    {journeys.error && <Problem name="journeys" retry={journeys.retry} />}
    <PlanRows plans={plans} journeyKeys={journeyKeys} openJourney={(key) => go({ kind: "journey", key })} openPlaces={() => go({ kind: "places" })} />
    {weather.error && <Problem name="weather" retry={weather.retry} />}
    {warning && <button class="feed-item" onClick={() => go({ kind: "weather" })}>{warning.title}</button>}
    {briefs === null && <Problem name="Morning Brief" retry={retry} />}
    {brief && <button class="feed-item" onClick={() => go({ kind: "briefing", id: brief.id })}>Morning Brief</button>}
    <button onClick={() => go({ kind: "today" })}>See your whole day</button>
  </section>;
}

export function ForYou({ ctx, cards, bots, open, go, refresh, onCounts }: {
  ctx: NavContext; cards: Card[]; bots: Bot[];
  open: (f: Feature) => void; go: Go; refresh: Retry; onCounts: (replies: number, tasks: number) => void;
}) {
  const { data, error, retry } = useRoute<Feed>("for-you");
  const { replies, tasks, alerts, work, briefs } = data ?? {};
  const heads = alerts?.filter((a) => !cards.some((c) => c.id === a.cardId)).slice(0, 3);
  const [cardError, setCardError] = useState(false);
  const cached = useRef(data);
  useEffect(() => {
    // A saved copy from an earlier visit may be old, so it never sets the badge.
    if (replies && tasks && data !== cached.current) onCounts(replies.count, tasks.count);
  }, [data]);
  useEffect(() => {
    let timer = 0;
    const update = () => {
      if (!timer) timer = window.setTimeout(() => { timer = 0; retry(); }, 400);
    };
    window.addEventListener("dandroid-feed", update);
    return () => { clearTimeout(timer); window.removeEventListener("dandroid-feed", update); };
  }, []);
  const todo = !!tasks?.items.length && <section>
    <h2>To do</h2>
    {tasks.items.map((t) => <div class="feed-line" key={t.id}>
      <Action path={`todos/${t.id}`} title={t.title} done={retry} />{t.title}
    </div>)}
    <button onClick={() => go({ kind: "tasks" })}>{tasks.count > 1 ? `See all ${tasks.count}` : "See all"}</button>
  </section>;
  const links = [...forYouItems(ctx), feature("jobs")!];
  return <>
    <ScreenHeader title="For you" />
    <div class="page for-you">
      {cards.length > 0 && <section>
        <h2>Needs your OK</h2>
        {cardError && <p role="alert">Couldn't save your answer. Try again.</p>}
        {cards.map((card) => <div key={card.id}>
          <strong>{bots.find((b) => b.id === card.botId)?.name}</strong>
          <CardView card={card} onError={() => setCardError(true)} onDone={() => { setCardError(false); refresh(); }} />
        </div>)}
      </section>}
      {error ? <Problem name="your updates" retry={retry} /> : !data && <p role="status">Loading updates…</p>}
      {replies === null && <Problem name="messages" retry={retry} />}
      {!!replies?.count && <section>
        <h2>Messages to reply to</h2>
        {replies.items.map((r) => <button key={r.id} class="feed-item" onClick={() => go({ kind: "replydesk", id: r.id })}>
          {r.sender} · {r.app}<small>{r.text}</small>
        </button>)}
        <button onClick={() => go({ kind: "replydesk" })}>{replies.count > 1 ? `See all ${replies.count}` : "See all"}</button>
      </section>}
      {tasks === null && <Problem name="tasks" retry={retry} />}
      {!!tasks?.count && todo}
      {alerts === null && <Problem name="notifications" retry={retry} />}
      {!!heads?.length && <section>
        <h2>Heads-up</h2>
        {heads.map((a) => <button key={a.id} class="feed-item" onClick={() => {
          void api("alerts/read", { body: { ids: [a.id] } }).catch(() => {});
          go((a.link && parseLink(a.link)) || (a.botId ? { kind: "chat", botId: a.botId } : { kind: "alerts" }));
        }}>{a.title}<small>{a.body}</small></button>)}
        <button onClick={() => go({ kind: "alerts" })}>See all</button>
      </section>}
      {!cards.length && replies?.count === 0 && tasks?.count === 0 && heads?.length === 0 && !error &&
        <p role="status">Nothing needs you right now.</p>}
      <Day go={go} briefs={briefs} retry={retry} />
      {!tasks?.count && todo}
      {work === null && <Problem name="ongoing jobs" retry={retry} />}
      {!!work?.length && <section>
        <h2>Working on it</h2>
        {work.map((w) => <div class="feed-line" key={w.id}>
          <span>{w.title}<small>{w.status === "queued" ? "Waiting to start" : "Running"}</small></span>
          {w.canStop && <Action path={`work/${w.id}/stop`} done={retry} />}
        </div>)}
        <button onClick={() => go({ kind: "jobs" })}>See all</button>
      </section>}
      <nav aria-label="All destinations" class="feed-links">
        {links.map((f) => <button key={f.id} onClick={() => open(f)}>{f.name}</button>)}
      </nav>
    </div>
  </>;
}
