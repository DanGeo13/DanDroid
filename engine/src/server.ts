import { headsUps } from "./heads-up.ts";
import { retryWriting } from "./routine-scripts.ts";
import { enforce } from "./never.ts";
import * as learned from "./recipes/store.ts";
import { secret } from "./recipes/learn.ts";
import { library, runJob } from "./job-library/index.ts";
import { JobInputError } from "./job-library/read.ts";
import { proposeSlots } from "./routing/fill.ts";
import { saveSlots, slotsStatus, store as brainStore, clean as cleanModel } from "./routing/slots.ts";
import { tiers as brainTiers } from "./routing/types.ts";
import { reviewPrefs, saveReviewPrefs } from "./workflow/review-prefs.ts";
import { modelList, modelListStatus } from "./routing/model-list.ts";
import * as smartModels from "./model-router.ts";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { config } from "./config.ts";
import { oldModelFiles, deleteOldModelFiles } from "./old-models.ts";
import * as bots from "./bots.ts";
import { clearMarks } from "./shared-context.ts";
import { busyBots, isBusy, sendToBot, stopAll, stopRequest } from "./agent.ts";
import { currentSeq, subscribe, waitForEvents, emit } from "./events.ts";
import { pendingCards, settle } from "./approvals.ts";
import { clearAlerts, listAlerts, markAlertsRead, readRequestAlerts, notifyUser, unreadImportant } from "./notify.ts";
import { provider, publicSettings, updateSettings, settings } from "./settings.ts";
import { setSecret } from "./secrets.ts";
import { anthropicModels } from "./providers/anthropic.ts";
import { openaiModels } from "./providers/openai.ts";
import { getSecret } from "./secrets.ts";
import * as composio from "./composio.ts";
import { connectedApps, disconnectApp } from "./connected-apps.ts";
import * as skills from "./skills.ts";
import * as routines from "./routines.ts";
import * as improve from "./improve.ts";
import * as jobs from "./jobs.ts";
import * as workList from "./work-list.ts";
import { ongoing, stopOngoing } from "./ongoing.ts";
import * as helpers from "./helpers.ts";
import * as processLog from "./process-log.ts";
import * as todos from "./todos.ts";
import { buildTelemetry } from "./build-telemetry.ts";
import * as callSession from "./call-session.ts";
import * as share from "./share.ts";
import * as botAdmin from "./bot-admin.ts";
import * as selfupdate from "./selfupdate.ts";
import * as cloudKeys from "./cloud-keys.ts";
import * as phoneNotes from "./phone-notifications.ts";
import * as museWatch from "./muse-watch.ts";
import { setLearnsFrom, watchAssistants, type AssistantId } from "./assistants.ts";
import * as myGoals from "./my-goals.ts";
import * as compassSync from "./compass-sync.ts";
import * as playbook from "./playbook.ts";
import * as pairing from "./pairing.ts";
import { readMemory, writeMemory } from "./memory.ts";
import * as memCore from "./memory-layers/core.ts";
import * as memLayers from "./memory-layers/layers.ts";
import * as memRecall from "./memory-layers/recall.ts";
import * as memMirror from "./memory-layers/mirror.ts";
import { handleMemoryMcp } from "./memory-layers/mcp.ts";
import { bridge, bridgeAvailable } from "./bridge.ts";
import { handleMcp } from "./mcp-server.ts";
import { toolCatalog } from "./tools/index.ts";
import { collection } from "./store.ts";
import { errorText } from "./util.ts";
import { runRoutineNow } from "./scheduler.ts";
import { describeSchedule, nextOccurrence, validateSchedule } from "./schedule.ts";
import * as subs from "./subscriptions.ts";
import * as voice from "./voice.ts";
import * as spoken from "./spoken-updates.ts";
import { freeKeyChanged, freeView, startFreeAi } from "./free-ai.ts";
import * as dictation from "./dictation/words.ts";
import * as files from "./files.ts";
import * as calendar from "./calendar.ts";
import { CalendarPlanningError, checkCalendarPlan } from "./calendar-planning.ts";
import { CommitmentInputError, committedAppointments, recheckAppointment, reviewAppointment } from "./calendar-commitments.ts";
import * as brief from "./brief.ts";
import * as audio from "./audio-overview.ts";
import * as rd from "./reply-desk.ts";
import * as designs from "./designs.ts";
import * as web from "./live-browser.ts";
import { detailsView, saveDetails } from "./my-details.ts";
import { approveStep, dismissOffer, getOffer, openOffers, skipStep } from "./offers.ts";
import * as res from "./resources.ts";
import * as payday from "./payday.ts";
import * as frollo from "./frollo-import.ts";
import * as frolloEmail from "./frollo-email.ts";
import * as paydayReminders from "./payday-reminders.ts";
import * as paydayPayments from "./payday-payments.ts";
import * as places from "./places.ts";
import * as indexers from "./indexers.ts";
import * as prowlarr from "./prowlarr.ts";
import * as prowlarrBuiltin from "./prowlarr-builtin.ts";
import * as weather from "./weather.ts";
import * as journeys from "./journeys.ts";
import * as placeReminders from "./place-reminders.ts";
import * as wfSupervision from "./workflow/supervision.ts";
import * as wfAuthoring from "./workflow/authoring.ts";
import * as wfRegistry from "./workflow/registry.ts";
import * as wfRunner from "./workflow/runner.ts";
import * as wfTriggers from "./workflow/triggerManager.ts";
import * as wfFacts from "./workflow/facts.ts";
import { listAudit } from "./workflow/auditLog.ts";
import { describeWorkflow } from "./workflow/workflowEditor.ts";
import { pendingItems, resolveItem } from "./workflow/approvalQueue.ts";
import { llmStats } from "./workflow/llm.ts";
import { setPronunciations } from "./speech-style.ts";
import { PACE_VARIETIES } from "./pace.ts";
import { lendMic, micBack, pauseCallsFor } from "./mic.ts";
import { stripCues } from "./speech-style.ts";
import * as podcast from "./podcast-session.ts";
import { saveToDownloads } from "./downloads.ts";
import * as audit from "./audit.ts";
import * as location from "./location.ts";
import * as models from "./models.ts";
import * as calls from "./calls.ts";
import * as features from "./features.ts";
import { ledgerSummary, voiceSummary } from "./usage-ledger.ts";
import * as proactive from "./proactive/automations.ts";
import { savePolicy } from "./proactive/policy.ts";
import { heartbeat } from "./proactive/heartbeat.ts";
import { listRemembered, undoRemembered } from "./remembered.ts";
import { answerNote, NoteError } from "./conversation-notes.ts";
import * as localVoice from "./local-voice.ts";

export type Via = "local" | "tailnet" | "relay";
export interface Req {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string | undefined>;
  body: any;
  via: Via;
  prefix: string;
}
export interface Res {
  status: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

class HttpError extends Error {
  constructor(public status: number, msg: string) {
    super(msg);
  }
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Res => ({
  status,
  headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  body: JSON.stringify(data),
});

// ---- Authentication -------------------------------------------------------
const sessions = collection<Record<string, { device: string; expires: number }>>("web-sessions", {});
const attempts: number[] = [];

function cookies(h: Req["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (h.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(name: string, value: string, req: Req, maxAge: number) {
  const secure = req.via === "relay" ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=${req.prefix || "/"}; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`;
}

/** Who is calling: the phone itself, a paired + logged-in device, or nobody. */
function auth(req: Req): "owner" | "paired" | null {
  const c = cookies(req.headers);
  const bearer = (req.headers.authorization ?? "").replace(/^Bearer /i, "");
  if (req.via === "local" && (bearer === config.localToken || c.md_t === config.localToken)) return "owner";
  const dev = pairing.deviceForToken(c.md_dev);
  if (!dev) return null;
  const s = sessions.get()[c.md_sess ?? ""];
  if (s && s.device === dev.id && s.expires > Date.now()) return "owner";
  return "paired";
}

// ---- Static UI --------------------------------------------------------------
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json", ".ico": "image/x-icon", ".woff2": "font/woff2" };

/**
 * The app's screens. Each engine version's files have their own address
 * (app.js?v=…) and are re-checked on every load, so after an update the
 * phone never keeps showing an older version's screens.
 */
function serveStatic(p: string, ifNoneMatch?: string): Res {
  const rel = p === "/" ? "index.html" : p.replace(/^\/+/, "");
  const file = path.resolve(config.uiDir, rel);
  if (!file.startsWith(path.resolve(config.uiDir)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return rel === "index.html" ? { status: 404, body: "UI missing" } : serveStatic("/");
  }
  const st = fs.statSync(file);
  const etag = `"${config.version}-${st.size}-${Math.floor(st.mtimeMs)}"`;
  const common = {
    "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
    "content-security-policy": "default-src 'self'; img-src 'self' data: https: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
  };
  if (rel === "index.html") {
    const v = encodeURIComponent(config.version);
    const html = fs
      .readFileSync(file, "utf8")
      .replace('href="app.css"', `href="app.css?v=${v}"`)
      .replace('src="app.js"', `src="app.js?v=${v}"`)
      .replace("<head>", `<head>\n<meta name="md-version" content="${v}" />`);
    return { status: 200, headers: { ...common, "cache-control": "no-store" }, body: html };
  }
  if (ifNoneMatch === etag) return { status: 304, headers: { etag, "cache-control": "no-cache" } };
  return { status: 200, headers: { ...common, etag, "cache-control": "no-cache" }, body: fs.readFileSync(file) };
}

// ---- Routing -----------------------------------------------------------------
type Handler = (req: Req, params: string[]) => Promise<Res> | Res;
const routes: { method: string; re: RegExp; open?: boolean; h: Handler }[] = [];
const route = (method: string, pattern: string, h: Handler, open = false) =>
  routes.push({ method, re: new RegExp(`^${pattern.replace(/:([a-zA-Z]+)/g, "([^/]+)")}$`), h, open });

function state() {
  return {
    version: { engine: config.version, apk: config.apkVersion, platform: config.platform },
    bots: bots.listBots().map((b) => ({ ...b, last: bots.lastMessage(b.id) ?? null, busy: busyBots().includes(b.id) })),
    cards: pendingCards(),
    seq: currentSeq(),
    unreadAlerts: unreadImportant(),
    pendingReplies: rd.pendingCount(),
    tasksNeedYou: todos.needsYouCount(),
    onboardingDone: settings().onboardingDone,
    nativeBridge: bridgeAvailable(),
  };
}

// Pairing and login are the only open endpoints.
route("POST", "/api/pair/redeem", (req) => {
  const token = pairing.redeemPairingCode(String(req.body?.code ?? ""), String(req.body?.name ?? "Device"));
  return json({ ok: true, needsPassword: true }, 200, { "set-cookie": cookie("md_dev", token, req, 400 * 86400) });
}, true);

route("POST", "/api/login", (req) => {
  const c = cookies(req.headers);
  const dev = pairing.deviceForToken(c.md_dev);
  if (!dev) throw new HttpError(401, "This device isn't paired. Scan the QR code on the phone first.");
  const recent = attempts.filter((t) => t > Date.now() - 15 * 60_000);
  attempts.splice(0, attempts.length, ...recent);
  if (recent.length >= 8) throw new HttpError(429, "Too many tries. Wait 15 minutes.");
  attempts.push(Date.now());
  if (!pairing.checkWebsitePassword(String(req.body?.password ?? ""))) throw new HttpError(401, "Wrong password.");
  const sid = randomBytes(24).toString("base64url");
  sessions.update((s) => {
    for (const [k, v] of Object.entries(s)) if (v.expires < Date.now()) delete s[k];
    s[sid] = { device: dev.id, expires: Date.now() + 30 * 86400_000 };
  });
  return json({ ok: true }, 200, { "set-cookie": cookie("md_sess", sid, req, 30 * 86400) });
}, true);

route("GET", "/api/whoami", (req) => json({ auth: auth(req), via: req.via, passwordSet: publicSettings().website.passwordSet }), true);

route("POST", "/api/logout", (req) => {
  const c = cookies(req.headers);
  sessions.update((s) => void delete s[c.md_sess ?? ""]);
  return json({ ok: true }, 200, { "set-cookie": cookie("md_sess", "", req, 0) });
});

route("GET", "/api/state", () => json(state()));

// Only synchronous local reads here. Calendar, journeys and weather load separately.
function section<T>(read: () => T): T | null {
  try { return read(); } catch { return null; }
}
route("GET", "/api/for-you", () => json({
  name: section(() => callSession.userName()) || "",
  replies: section(() => {
    const items = rd.listItems({ attention: "needs" }).sort((a, b) => Number(!!b.likely) - Number(!!a.likely));
    return { count: items.length, items: items.slice(0, 3).map(({ id, sender, service, text, subject }) =>
      ({ id, sender, app: rd.serviceById(service)?.label ?? service, text: subject || text })) };
  }),
  tasks: section(() => {
    const g = todos.groups();
    const items = [...g.important, ...g.suggested.filter((t) => t.kind === "task")];
    // With nothing urgent, show a few open tasks without counting them as needing him.
    return { count: g.needsYou, items: (items.length ? items : g.canWait).slice(0, 3).map(({ id, title }) => ({ id, title })) };
  }),
  offers: section(() => openOffers()),
  headsUp: section(() => headsUps()),
  briefs: section(() => brief.listBriefings().map(({ id, date }) => ({ id, date }))),
  work: section(() => ongoing().map(({ id, title, status, needsYou, nextCheckAt }) => ({ id, title, status, needsYou, nextCheckAt }))),
}));
// Step-by-step offers: he approves or skips one step at a time. Bots have no way to approve.
const offerCall = async (fn: () => unknown, oid: string) => {
  try { await fn(); } catch (e) { throw new HttpError(409, errorText(e)); }
  return json(getOffer(oid));
};
route("GET", "/api/offers/:id", (_r, [id]) => {
  const o = getOffer(id);
  if (!o) throw new HttpError(404, "That offer is no longer there.");
  return json(o);
});
route("POST", "/api/offers/:id/dismiss", (_r, [id]) => offerCall(() => dismissOffer(id), id));
route("POST", "/api/offers/:id/steps/:sid/approve", (req, [id, sid]) => offerCall(() => approveStep(id, sid, req.body ?? {}), id));
route("POST", "/api/offers/:id/steps/:sid/skip", (_r, [id, sid]) => offerCall(() => skipStep(id, sid), id));
// Draft designs: he checks the words and layout before anything is made. Bots have no way to approve.
designs.onDecision((botId, text, instructions) => sendToBot(botId, text, "you", undefined, undefined, instructions));
const designCall = (id: string, version: unknown, fn: () => unknown) => {
  try {
    // His tap counts only for the version he was looking at.
    if (designs.getDraft(id)?.version !== version) throw new Error("The draft has just changed. Have another look first.");
    fn();
  } catch (e) { throw new HttpError(409, errorText(e)); }
  return json(designs.draftView(id));
};
route("GET", "/api/designs/:id", (_r, [id]) => {
  const d = designs.draftView(id);
  if (!d) throw new HttpError(404, "That draft is gone.");
  return json(d);
});
route("POST", "/api/designs/:id/approve", (req, [id]) => designCall(id, req.body?.version, () => designs.approve(id, req.body?.texts)));
route("POST", "/api/designs/:id/change", (req, [id]) => designCall(id, req.body?.version, () => designs.change(id, req.body?.note, req.body?.texts)));
route("POST", "/api/designs/:id/drop", (req, [id]) => designCall(id, req.body?.version, () => designs.drop(id)));
// The browser card: a page a bot has open. Everything here is the person's own tap; bots have no way in.
web.onCarryOn((botId, text, instructions) => sendToBot(botId, text, "you", undefined, undefined, instructions));
const webCall = async (id: string, fn: () => unknown) => {
  let r: unknown;
  try { r = await fn(); } catch (e) { throw new HttpError(409, errorText(e)); }
  return json({ ...(await web.card(id)), ...(r && typeof r === "object" ? { result: r } : {}) });
};
route("GET", "/api/browser/:id", async (_r, [id]) => {
  try { return json(await web.card(id)); } catch (e) { throw new HttpError(404, errorText(e)); }
});
route("GET", "/api/browser/:id/picture", async (_r, [id]) => {
  try { return json(await web.picture(id)); } catch (e) { throw new HttpError(409, errorText(e)); }
});
route("POST", "/api/browser/:id/take", (_r, [id]) => webCall(id, () => web.take(id)));
route("POST", "/api/browser/:id/back", (_r, [id]) => webCall(id, () => web.giveBack(id)));
route("POST", "/api/browser/:id/fill", (_r, [id]) => webCall(id, () => web.fill(id)));
route("POST", "/api/browser/:id/answer", (req, [id]) => webCall(id, () => web.answer(id, Array.isArray(req.body?.answers) ? req.body.answers : [], req.body?.remember === true)));
route("POST", "/api/browser/:id/next", (req, [id]) => webCall(id, () => web.next(id, String(req.body?.label ?? ""))));
route("POST", "/api/browser/:id/carry-on", (_r, [id]) => webCall(id, () => web.carryOn(id)));
route("POST", "/api/browser/:id/close", (_r, [id]) => webCall(id, () => web.close(id)));
route("POST", "/api/browser-tab/:tab/back", async (_r, [tab]) => { await web.tabHandedBack(tab); return json({ ok: true }); });
route("GET", "/api/my-details", () => json(detailsView()));
route("PUT", "/api/my-details", async (req) => {
  try { return json(await saveDetails(req.body)); } catch (e) { throw new HttpError(400, errorText(e)); }
});
route("GET", "/api/job-library", () => json(library()));
route("POST", "/api/job-library/run", async (req) => {
  try { return json(await runJob(String(req.body?.id ?? ""), req.body?.values)); } catch (e) { throw new HttpError(e instanceof JobInputError ? 400 : 502, errorText(e)); }
});
const safeAnswerText = (s: string) => secret(s) ? "[hidden]" : s;
route("GET", "/api/learned", () => json(learned.list().map(r => {
  const state = r.disabled ? "off" : r.stats.failsInARow >= 3 ? "resting" : "on";
  const reads = new Set<string>();
  for (const tool of r.tools) {
    if (tool.startsWith("calendar_")) reads.add("your calendar");
    if (tool === "reply_desk_list") reads.add("your messages");
    if (tool === "phone_notifications") reads.add("your phone's notifications");
    if (tool === "file_read") reads.add("a file");
    if (tool === "web_fetch") for (const host of r.hosts)
      reads.add(/^[\w.-]+(:\d+)?$/.test(host) && !secret(host) ? `a web page (${host})` : "a web page");
  }
  return {
    id: r.id, bot: safeAnswerText(bots.getBot(r.botId)?.name ?? "Unknown bot"),
    title: safeAnswerText(r.title), example: safeAnswerText(r.match.examples?.[0] ?? ""),
    createdAt: r.createdAt, runs: r.stats.runs, worked: r.stats.ok, failsInARow: r.stats.failsInARow,
    lastUsed: r.stats.lastRunAt ?? null, aiCallsSaved: r.stats.aiCallsSaved, state,
    reason: state === "resting" ? "It failed three times in a row. The AI answers for now, and DanDroid tries to fix it after a good answer." : undefined,
    reads: [...reads], code: safeAnswerText(r.source),
  };
})));

for (const method of ["POST", "DELETE"]) route(method, "/api/learned/:id", (req, [id]) => {
  const r = learned.get(id);
  if (!r) throw new HttpError(404, "Saved answer not found.");
  const on = req.body?.on;
  if (method === "DELETE") learned.remove(id);
  else {
    if (typeof on !== "boolean") throw new HttpError(400, "Choose On or Off.");
    const reset = on && (r.disabled || r.stats.failsInARow >= 3);
    learned.update(id, { disabled: !on, ...(reset ? { stats: { ...r.stats, failsInARow: 0 }, needsRewrite: undefined } : {}) });
  }
  const action = method === "DELETE" ? "Deleted" : on ? "Turned on" : "Turned off";
  processLog.logAction({ who: "you", by: "You", what: action + " saved answer: " + safeAnswerText(r.title), why: "Changed in Settings", tools: [], outcome: "done" });
  return json({ ok: true });
});

// Bots
route("POST", "/api/bots", (req) => json(bots.createBot(req.body ?? {})));
route("PATCH", "/api/bots/:id", (req, [id]) => {
  const { id: _i, createdAt: _c, ...patch } = req.body ?? {};
  const b = bots.updateBot(id, patch);
  if (b.providerId && b.model) models.rememberModel(b.providerId, b.model);
  return json(b);
});
route("DELETE", "/api/bots/:id", (_r, [id]) => {
  stopAll(id);
  bots.deleteBot(id);
  clearMarks(id);
  return json({ ok: true });
});
route("GET", "/api/bots/:id/messages", (req, [id]) => json(bots.messages(id, req.query.get("before") ?? undefined)));
const attachmentsFrom = (ids: unknown): files.Attachment[] => (Array.isArray(ids) ? ids.map((x) => files.getFile(String(x && typeof x === "object" ? (x as any).id : x))).filter((x): x is files.Attachment => Boolean(x)) : []);
route("POST", "/api/bots/:id/messages", (req, [id]) => json(sendToBot(id, String(req.body?.text ?? ""), "you", attachmentsFrom(req.body?.attachments))));
// Small files as JSON (the website and the assistant use this): { name, mime, b64 }.
route("POST", "/api/files/json", (req) => {
  const b = req.body ?? {};
  const data = Buffer.from(String(b.b64 ?? ""), "base64");
  if (!data.length) throw new HttpError(400, "Empty file");
  const saved = files.saveFile(String(b.name ?? "file"), b.mime, data, b.note);
  void wfTriggers.handleFile(saved).catch(() => {});
  return json(saved);
});
route("GET", "/api/files/:id/info", (_r, [id]) => {
  const a = files.getFile(id);
  if (!a) throw new HttpError(404, "No such file");
  return json(a);
});
route("GET", "/api/files/:id", (req, [id]) => {
  const a = files.getFile(id);
  if (!a) throw new HttpError(404, "No such file");
  const headers: Record<string, string> = { "content-type": a.mime, "content-disposition": `inline; filename="${a.name.replace(/"/g, "")}"`, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "sandbox", "accept-ranges": "bytes" };
  const body = fs.readFileSync(files.filePath(a));
  // Audio and video players ask for parts of the file (so you can skip ahead).
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, body.length - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
    if (start >= body.length || start > end) return { status: 416, headers: { "content-range": `bytes */${body.length}` }, body: "" };
    return { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${body.length}` }, body: body.subarray(start, end + 1) };
  }
  return { status: 200, headers, body };
});
// Save one of DanDroid's files to the phone's Downloads (checked on the phone).
route("POST", "/api/files/:id/save-to-downloads", async (_r, [id]) => {
  const a = files.getFile(id);
  if (!a) throw new HttpError(404, "No such file");
  return json(await saveToDownloads(a));
});
route("POST", "/api/bots/:id/messages/:mid/note", (req, [id, mid]) => {
  try {
    return json(answerNote(id, mid, req.body?.action));
  } catch (e) {
    if (e instanceof NoteError) throw new HttpError(400, e.message);
    throw e;
  }
});
route("POST", "/api/bots/:id/stop", (_r, [id]) => (stopAll(id), json({ ok: true })));
/** Stops one request in a chat; the others carry on. */
route("POST", "/api/bots/:id/messages/:mid/stop", (_r, [id, mid]) => json({ stopped: stopRequest(id, mid) }));
route("POST", "/api/bots/:id/archive", (_r, [id]) => {
  if (!bots.getBot(id)) throw new HttpError(404, "No such bot");
  if (isBusy(id) || callSession.anyLiveCall()) throw new HttpError(409, "Wait until the bot and calls have finished.");
  const chat = bots.archiveChat(id);
  helpers.chatChanged(id);
  return json({ archived: Boolean(chat) });
});
route("GET", "/api/bots/:id/archives", (_r, [id]) => {
  if (!bots.getBot(id)) throw new HttpError(404, "No such bot");
  return json(bots.chatList(id));
});
/** Carry on an earlier chat: the current one goes into the list first (nothing is lost). */
route("POST", "/api/bots/:id/archives/:chat/reopen", (_r, [id, chat]) => {
  if (!bots.getBot(id) || !bots.archivedChats(id).some((c) => c.id === chat)) throw new HttpError(404, "No such saved chat");
  if (isBusy(id) || callSession.anyLiveCall()) throw new HttpError(409, "Wait until the bot and calls have finished.");
  bots.reopenChat(id, chat);
  helpers.chatChanged(id);
  return json({ ok: true });
});
route("GET", "/api/bots/:id/archives/:chat", (_r, [id, chat]) => {
  const saved = bots.archivedChats(id).find((item) => item.id === chat);
  if (!saved || !bots.getBot(id)) throw new HttpError(404, "No such saved chat");
  return json(saved);
});
route("DELETE", "/api/bots/:id/archives/:chat", (_r, [id, chat]) => {
  if (!bots.getBot(id) || !bots.deleteArchivedChat(id, chat)) throw new HttpError(404, "No such saved chat");
  return json({ ok: true });
});
route("POST", "/api/bots/:id/clear", (_r, [id]) => (bots.clearChat(id), json({ ok: true })));
route("POST", "/api/bots/:id/read", (_r, [id]) => (readRequestAlerts(id), json(bots.updateBot(id, { unread: 0 }))));

// Events (long poll; SSE is handled directly by the HTTP server)
route("GET", "/api/events/poll", async (req) => json({ events: await waitForEvents(Number(req.query.get("since") ?? 0), 25_000), seq: currentSeq() }));

// Cards & alerts
route("GET", "/api/cards", () => json(pendingCards()));
route("POST", "/api/cards/:id", (req, [id]) => json({ ok: settle(id, { allow: Boolean(req.body?.allow), answer: req.body?.answer, always: Boolean(req.body?.always) }) }));
route("GET", "/api/alerts", () => json(listAlerts()));
route("POST", "/api/alerts/read", (req) => (markAlertsRead(req.body?.ids), json({ ok: true, unread: unreadImportant() })));
route("POST", "/api/alerts/clear", (req) => json({ cleared: clearAlerts(req.body?.tier) }));

// Settings
route("GET", "/api/old-models", () => json(oldModelFiles()));
route("POST", "/api/old-models/delete", () => json(deleteOldModelFiles()));
route("GET", "/api/settings", () => json(publicSettings()));
route("PUT", "/api/settings/general", (req) => {
  const b = req.body ?? {};
  // The backup order: a list of known AI ids with no repeats. It only orders AIs; it never switches one on or changes a key.
  let order: string[] | undefined;
  if ("providerOrder" in b) {
    const ids = b.providerOrder;
    if (!Array.isArray(ids) || ids.some((x: unknown) => typeof x !== "string" || !provider(x))) throw new HttpError(400, "That backup order has an AI that doesn't exist.");
    order = [...new Set<string>(ids)];
  }
  updateSettings((s) => {
    if ("defaultProvider" in b) s.defaultProvider = b.defaultProvider;
    if (order) s.providerOrder = order;
    if (b.timeZone) s.timeZone = b.timeZone;
    if ("quietHours" in b) s.quietHours = b.quietHours;
    if ("notifyUpdates" in b) s.notifyUpdates = Boolean(b.notifyUpdates);
    if ("onboardingDone" in b) s.onboardingDone = Boolean(b.onboardingDone);
  });
  emit("settings.changed");
  return json(publicSettings());
});
route("PUT", "/api/settings/providers/:id", async (req, [id]) => {
  if (id === "local") throw new HttpError(404, "No such AI provider");
  const b = req.body ?? {};
  if (!provider(id) && b.kind) {
    updateSettings((s) => void s.providers.push({ id, label: b.label ?? id, kind: b.kind, baseUrl: b.baseUrl, defaultModel: b.defaultModel ?? "", models: [], enabled: false, needsKey: Boolean(b.needsKey) }));
  }
  if (!provider(id)) throw new HttpError(404, "No such AI provider");
  if (typeof b.key === "string") await setSecret(`provider:${id}`, b.key.trim() || null);
  if (typeof b.computerToken === "string") await setSecret(`computer:${id}`, b.computerToken.trim() || null);
  updateSettings((s) => {
    const p = s.providers.find((x) => x.id === id)!;
    for (const k of ["enabled", "baseUrl", "defaultModel", "models", "runOn", "computerUrl", "label", "needsKey"] as const) if (k in b) (p as any)[k] = b[k];
    if (p.enabled && !s.defaultProvider) s.defaultProvider = p.id;
  });
  if (typeof b.key === "string" || "enabled" in b || "baseUrl" in b) freeKeyChanged(id);
  emit("settings.changed");
  return json(publicSettings());
});
route("POST", "/api/settings/providers/:id/models", async (_r, [id]) => {
  const p = provider(id);
  if (!p) throw new HttpError(404, "No such AI provider");
  const key = getSecret(`provider:${id}`);
  const models = p.kind === "anthropic" ? await anthropicModels(key ?? "") : p.kind === "openai" ? await openaiModels(p.baseUrl!, key) : p.models;
  updateSettings((s) => void (s.providers.find((x) => x.id === id)!.models = models));
  return json({ models });
});
// Models per AI (for choosing a model per bot), checks, and your own endpoints
route("GET", "/api/ai-brain/models", async (req) => {
  await modelList(req.query.get("refresh") === "1");
  return json(modelListStatus());
});
route("GET", "/api/ai-brain", () => json({
  slots: slotsStatus(), list: modelListStatus(), recent: brainStore.get().log.slice(-100).reverse(),
}));
route("POST", "/api/ai-brain/propose", () => json(proposeSlots(modelListStatus().models)));
route("PUT", "/api/ai-brain", (req) => {
  const slots = req.body?.slots;
  if (!slots || typeof slots !== "object" || Array.isArray(slots)) throw new HttpError(400, "Choose your slots first.");
  const { models } = modelListStatus();
  try {
    for (const tier of brainTiers) {
      const slot = slots[tier];
      if (slot === undefined) continue;
      if (!slot || typeof slot !== "object" || Array.isArray(slot) ||
          (slot.model !== undefined && typeof slot.model !== "string")) throw new Error("Choose a model for " + tier + ".");
      const id = cleanModel(slot.model);
      const model = models.find(m => m.id === id);
      if (models.length && id && !model) throw new Error("Choose a model from your plan for " + tier + ".");
      if (slot.effort !== undefined && slot.effort !== "" && !model?.efforts.some(e => e.effort === slot.effort))
        throw new Error("Choose a listed effort or Automatic for " + tier + ".");
    }
    return json({ slots: saveSlots(slots) });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("GET", "/api/models/smart", () => json({ ...smartModels.smartModelSettings(), free: Object.fromEntries(settings().providers.map((p) => [p.id, smartModels.freeModels(p)])) }));
route("PUT", "/api/models/smart", (req) => {
  try {
    if (req.body?.provider) return json({ ladder: smartModels.saveLadder(String(req.body.provider), req.body?.ladder ?? {}) });
    return json({ chatgpt: smartModels.saveChatgptLadder(req.body?.chatgpt ?? {}) });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("GET", "/api/models/:provider", (_r, [pid]) => {
  const p = provider(pid);
  if (!p) throw new HttpError(404, "No such AI");
  return json({ provider: p.id, defaultModel: p.defaultModel, groups: models.modelGroups(p) });
});
// Update-plan feature flags (all off by default) and the always-on usage ledger (read-only).
route("GET", "/api/features", () => json(features.listFeatures()));
route("PUT", "/api/features", (req) => {
  try {
    if (req.body?.cacheTTLSeconds !== undefined) return json(features.setCacheTTL(Number(req.body.cacheTTLSeconds)));
    return json(features.setFeature(String(req.body?.name ?? ""), req.body?.on === true));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("POST", "/api/features/disable-all", () => json(features.disableAllFeatures()));
// Phase 2: Automations (guard rails, check-ins, decision log, approvals with edits, suggested routines, MEMORY.md).
route("GET", "/api/automations", () => json(proactive.automationsOverview()));
route("GET", "/api/automations/schedule", (req) => json(proactive.upcoming(Number(req.query.get("days") ?? 7) || 7)));
route("PUT", "/api/automations/policy", (req) => {
  try {
    return json(savePolicy(req.body ?? {}));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("POST", "/api/automations/templates/:id", (_r, [id]) => {
  try {
    return json(proactive.addTemplate(id), 201);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("POST", "/api/automations/heartbeat", async () => {
  if (!features.feature("proactive.heartbeats")) throw new HttpError(400, "Check-ins are switched off.");
  return json(await heartbeat());
});
route("GET", "/api/memory-export.md", () => ({ status: 200, headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store" }, body: proactive.memoryMarkdown() }));
route("GET", "/api/goals/:id/hook", (req, [id]) => goalErr(() => json(wfTriggers.hookFor(id, req.query.get("rotate") === "1"))));
// The webhook itself: no sign-in, but the workflow's secret is required (header x-dandroid-hook, or ?key=).
route(
  "POST",
  "/api/hooks/:id",
  async (req, [id]) => {
    const secret = String(req.headers["x-dandroid-hook"] ?? req.query.get("key") ?? "");
    const r = await wfTriggers.handleWebhook(id, secret, req.body);
    return json({ message: r.message, ...(r.runId ? { runId: r.runId } : {}) }, r.status);
  },
  true,
);
route("GET", "/api/usage-ledger", (req) => json(ledgerSummary(Math.min(365, Math.max(1, Number(req.query.get("days") ?? 30) || 30)))));
route("GET", "/api/usage-ledger/voice", (req) => json(voiceSummary(Math.min(365, Math.max(1, Number(req.query.get("days") ?? 30) || 30)))));
route("POST", "/api/models/check", async (req) => json(await models.checkModel(String(req.body?.provider ?? ""), String(req.body?.model ?? "").trim() || provider(String(req.body?.provider ?? ""))?.defaultModel || "default")));
route("POST", "/api/endpoints", (req) => {
  const b = req.body ?? {};
  try {
    return json({ id: models.addEndpoint(String(b.label ?? ""), String(b.baseUrl ?? ""), Boolean(b.needsKey)) });
  } catch (e) {
    throw new HttpError(400, errorText(e));
  }
});
route("DELETE", "/api/endpoints/:id", (_r, [id]) => {
  try {
    models.removeEndpoint(id);
  } catch (e) {
    throw new HttpError(400, errorText(e));
  }
  return json(publicSettings());
});
route("PUT", "/api/settings/github", async (req) => {
  await setSecret("github", String(req.body?.token ?? "").trim() || null);
  return json(publicSettings());
});

// Subscriptions: sign in with your ChatGPT account (no API keys). Claude Code was removed in 0.17.87.
const subId = (id: string): subs.SubId => {
  if (!(id in subs.SUBS)) throw new HttpError(404, "Unknown subscription");
  return id as subs.SubId;
};
route("GET", "/api/subs", () => json(subs.allSubs()));
// Signing in switches the subscription on, and makes it the default if none is set.
subs.onSignedIn((sid) => {
  updateSettings((st) => {
    const p = st.providers.find((x) => x.id === sid);
    if (p) p.enabled = true;
    st.defaultProvider ??= sid;
  });
  emit("settings.changed");
});
route("POST", "/api/subs/:id/signin", (req, [id]) => {
  const sid = subId(id);
  const opener = async (url: string) => {
    if (req.via === "local" && bridgeAvailable()) await bridge("/open-url", { url });
  };
  void subs.signIn(sid, opener);
  return json(subs.subStatus(sid));
});
route("POST", "/api/subs/:id/code", (req, [id]) => (subs.sendCode(subId(id), String(req.body?.code ?? "")), json(subs.subStatus(subId(id)))));
route("POST", "/api/subs/:id/cancel", (_r, [id]) => (subs.cancelSignIn(subId(id)), json(subs.subStatus(subId(id)))));
route("POST", "/api/subs/:id/signout", async (_r, [id]) => {
  await subs.signOut(subId(id));
  return json(subs.subStatus(subId(id)));
});
route("POST", "/api/subs/:id/uninstall", async (_r, [id]) => {
  await subs.uninstall(subId(id));
  return json(subs.subStatus(subId(id)));
});

// Voice & digital assistant
route("GET", "/api/free-ai", () => json({ ...freeView(), answered: ledgerSummary(7).freeAnswers }));
route("PUT", "/api/free-ai", (req) => {
  if (typeof req.body?.on === "boolean") updateSettings((s) => void (s.freeFirst = req.body.on));
  startFreeAi();
  return json({ ...freeView(), answered: ledgerSummary(7).freeAnswers });
});
route("GET", "/api/spoken-updates", async () => json(await spoken.spokenView()));
route("PUT", "/api/spoken-updates", async (req) => {
  spoken.saveSpoken(req.body ?? {});
  emit("settings.changed");
  return json(await spoken.spokenView());
});
route("POST", "/api/spoken-updates/try", async () => json(await spoken.trySpoken()));
route("PUT", "/api/settings/voice", (req) => {
  const b = req.body ?? {};
  updateSettings((st) => {
    if (b.readReplies) st.voice.readReplies = b.readReplies;
    if (typeof b.rate === "number") st.voice.rate = Math.min(2, Math.max(0.5, b.rate));
    if (typeof b.pitch === "number") st.voice.pitch = Math.min(2, Math.max(0.5, b.pitch));
    if (typeof b.ttsEngine === "string") st.voice.ttsEngine = b.ttsEngine;
    if (typeof b.voiceName === "string") st.voice.voiceName = b.voiceName;
    if (Array.isArray(b.pronunciations))
      st.voice.pronunciations = b.pronunciations
        .slice(0, 100)
        .map((p: any) => ({ from: String(p?.from ?? "").trim().slice(0, 60), to: String(p?.to ?? "").trim().slice(0, 80) }))
        .filter((p: { from: string; to: string }) => p.from && p.to);
    // Speech recognition service ("" = automatic: Google first, then the phone's default).
    if (typeof b.recognizer === "string") st.voice.recognizer = b.recognizer;
    if (b.listenEngine === "phone" || b.listenEngine === "local") st.voice.listenEngine = b.listenEngine;
    if ("assistantBotId" in b) st.assistant.botId = b.assistantBotId || null;
    if ("assistantSpeak" in b) st.assistant.speak = Boolean(b.assistantSpeak);
    if (b.speech && typeof b.speech === "object") {
      const cur = { ...(st.voice.speech ?? {}) } as Record<string, unknown>;
      for (const k of ["natural", "reactions", "smartWaiting", "interruptByVoice", "holdByVoice", "delegate", "humanStyle", "naturalConversation", "emotionalDelivery", "naturalPauses", "breaths"]) if (k in b.speech) cur[k] = Boolean(b.speech[k]);
      if (["quick", "normal", "relaxed"].includes(b.speech.beat)) cur.beat = b.speech.beat;
      if (["brief", "adaptive", "detailed"].includes(b.speech.responseLength)) cur.responseLength = b.speech.responseLength;
      if (["subtle", "balanced", "expressive"].includes(b.speech.expressiveness)) cur.expressiveness = b.speech.expressiveness;
      if ((PACE_VARIETIES as readonly unknown[]).includes(b.speech.paceVariety)) cur.paceVariety = b.speech.paceVariety;
      st.voice.speech = cur;
    }
  });
  setPronunciations(settings().voice.pronunciations);
  emit("settings.changed");
  return json(publicSettings());
});
// About to talk outside a call: DanDroid goes quiet and lets go of the microphone for whoever is listening.
route("POST", "/api/voice/hush", async (req) => {
  const [ok] = await Promise.all([voice.hush(), lendMic(Math.min(60_000, Math.max(1000, Number(req.body?.micMs) || 45_000)))]);
  return json({ ok });
});
route("POST", "/api/voice/mic-back", async () => (await micBack(), json({ ok: true })));
route("POST", "/api/voice/listen", async (req) => {
  const words = dictation.hints();
  const own = await localVoice.ownEars();
  if (!own && req.body?.ownOnly) return json({ unavailable: true });
  const options: { name: string; run: () => Promise<any> }[] = [];
  // DanDroid's own microphone and recognizer: no pop-up, no beeps. It stops when you tap again, or after a real pause.
  if (own)
    options.push({
      name: "DanDroid on-phone recognizer",
      run: () => bridge("/voice/listen-local", { engine: "moonshine", dictate: true, prerollMs: 0, silenceMs: 2200, timeoutSec: 12, words }, 240_000).catch((e) => ({ text: "", error: errorText(e) })),
    });
  // Busy / disconnected / timed-out listens are retried twice; if it still fails, one plain message.
  if (!req.body?.ownOnly)
    options.push({
      name: "phone speech service",
      run: async () => (await lendMic(200_000), bridge("/voice/listen", { soft: Boolean(req.body?.soft), service: settings().voice.recognizer ?? "", listenEngine: settings().voice.listenEngine ?? "phone", words }, 60_000).catch((e) => ({ text: "", error: errorText(e) }))),
    });
  pauseCallsFor(240_000);
  await voice.hush();
  const res = await (await import("./listen-retry.ts")).listenWithRetry(options).finally(() => void micBack());
  const reply = res.reply as typeof res.reply & dictation.HeardWords;
  return json({ ...reply, ...(reply.text ? { text: dictation.understand(reply) } : {}), ...(res.message ? { error: res.message } : {}) });
});
/** You tapped the mic again: use what was said so far. */
/** Yes to DanDroid's own listener: use it, and fetch it if it isn't here yet. */
route("POST", "/api/voice/ears", async (req) => {
  localVoice.setListen("local");
  if (req.body?.better || !(await localVoice.ownEars())) await localVoice.download("listen");
  return json({ ok: true });
});
route("POST", "/api/voice/listen-done", async () => json(await bridge("/voice/listen-done", {}).catch(() => ({}))));
route("GET", "/api/voice/level", async () => json(await bridge("/voice/level", {}, 1000).catch(() => ({ level: -90, speaking: false }))));
/** "Check my hearing" (Settings): how the last listening went, from the phone. No sound and no words are kept. */
route("GET", "/api/voice/hearing", async () => json(await bridge("/voice/mic-report", {}, 3000).catch(() => ({ old: true }))));
/** Can DanDroid hear by itself, and if not, could it (a one-time download)? */
route("GET", "/api/voice/ears", async () => {
  const st = await localVoice.status();
  const best = localVoice.bestEars(st);
  const parts = st.models.filter((m) => m.id === best || m.id === "silero-vad");
  const wanted = parts.filter((m) => !m.installed);
  const ready = await localVoice.ownEars();
  const downloading = Boolean(st.download && parts.some((m) => m.id === st.download!.id));
  return json({
    // It hears already, but this phone could hear much better.
    ready, better: ready && wanted.some((m) => m.id === best), canGet: !ready && st.available && st.library, // (also when the phone's listener was chosen once: then it only needs switching on)
    bytes: wanted.reduce((n, m) => n + m.bytes, 0), downloading,
    progress: downloading && st.download!.total > 0 ? st.download!.done / st.download!.total : null, error: wanted.find((m) => m.error)?.error ?? null,
  });
});
// Dictation: "Words I use", and turning what the phone heard into what was meant (plain code, no AI).
route("GET", "/api/dictation/words", () => json({ words: dictation.listWords(), hints: dictation.hints(), suggestions: dictation.suggestions(), max: dictation.MAX_WORDS }));
route("POST", "/api/dictation/words", (req) => {
  try {
    return json(dictation.putWord(req.body ?? {}));
  } catch (e) {
    if (e instanceof dictation.WordError) throw new HttpError(400, e.message);
    throw e;
  }
});
route("DELETE", "/api/dictation/words/:word", (_r, [word]) => (dictation.removeWord(decodeURIComponent(word)), json({ ok: true })));
route("POST", "/api/dictation/tidy", (req) => json({ text: dictation.understand(req.body ?? {}) }));
route("POST", "/api/dictation/compare", (req) => json({ offer: dictation.fixedWord(String(req.body?.before ?? "").slice(0, 10_000), String(req.body?.after ?? "").slice(0, 10_000)) }));
route("POST", "/api/dictation/decline", (req) => (dictation.decline(String(req.body?.word ?? "").slice(0, 60)), json({ ok: true })));
/** How the last spoken reply went: how long each part took, and where the sound came out. */
route("GET", "/api/voice/last-reply", async () => json({ reply: (await import("./call-session.ts")).lastVoiceReply() }));
route("GET", "/api/voice/recognizers", async () => json(await bridge("/voice/recognizers", {})));
route("GET", "/api/voice/engines", async () => json(await bridge("/voice/engines", {})));
route("POST", "/api/voice/voices", async (req) => json(await bridge("/voice/voices", { engine: String(req.body?.engine ?? "") }, 20_000)));
route("POST", "/api/voice/speak", async (req) => (await voice.speak(String(req.body?.text ?? ""), Boolean(req.body?.wait), undefined, voice.justAsked()), json({ ok: true })));
// Voice self-checks: criteria, results, check now, find the best voice.
route("GET", "/api/voice/checks", async () => {
  const vc = await import("./voice-check.ts");
  return json({ criteria: vc.voiceCriteria(), results: vc.recentChecks(30), summary: vc.voiceSummary(7) });
});
route("PUT", "/api/voice/criteria", async (req) => json((await import("./voice-check.ts")).saveCriteria(req.body ?? {})));
route("POST", "/api/voice/check", async (req) => json(await (await import("./voice-check.ts")).checkVoice({ voice: req.body?.voice, rate: req.body?.rate, text: req.body?.text ? String(req.body.text) : undefined })));
route("POST", "/api/voice/audition", async () => json(await (await import("./voice-check.ts")).audition()));
// Reply Desk
route("GET", "/api/replies", (req) => {
  const status = (req.query.get("status") as rd.ItemStatus | "all") || "pending";
  const attention = req.query.get("attention");
  const items = rd.listItems({ status, attention: attention === "needs" || attention === "other" ? attention : undefined });
  return json({
    items: items.map((item) => ({ ...item, cardAttention: rd.itemAttention(item), cardPreview: rd.replyCardPreview(item), serviceInfo: rd.serviceById(item.service) })),
    pending: rd.pendingCount(),
    services: rd.SERVICES.map(({ id, label, accent, reply }) => ({ id, label, accent, reply })),
  });
});
route("GET", "/api/replies/sources", async () => json(await rd.sources()));
route("PUT", "/api/replies/sources/:service", async (req, [svc]) => json(await rd.setReading(svc, Boolean(req.body?.on))));
route("POST", "/api/replies/refresh", async () => json(await rd.refreshEmail()));
route("GET", "/api/replies/:id", (_r, [id]) => {
  const it = rd.getItem(id);
  if (!it) throw new HttpError(404, "No such message in Reply Desk.");
  return json({ ...it, cardAttention: rd.itemAttention(it), cardPreview: rd.replyCardPreview(it), serviceInfo: rd.serviceById(it.service) });
});
route("POST", "/api/replies/:id/draft", async (req, [id]) => {
  const botId = String(req.body?.botId || (await import("./playbook.ts")).getMainBotId() || "");
  if (!botId) throw new HttpError(400, "No bot to draft with.");
  return json(await rd.draftWithBot(id, botId, {
    two: req.body?.two === true,
    automatic: req.body?.automatic === true,
    instruction: typeof req.body?.instruction === "string" ? req.body.instruction : undefined,
    mode: req.body?.mode === "new" ? "new" : "revise",
    current: typeof req.body?.current === "string" ? req.body.current : undefined,
  }));
});
route("PUT", "/api/replies/:id/draft", (req, [id]) => json(rd.saveDraft(id, String(req.body?.text ?? ""), req.body?.to ? String(req.body.to) : undefined)));
route("POST", "/api/replies/:id/mark", (req, [id]) => json(rd.mark(id, req.body?.status, req.body?.status === "snoozed" ? (typeof req.body?.until === "string" ? req.body.until : rd.snoozeTime(String(req.body?.snooze ?? "hour"))) : undefined)));
route("POST", "/api/replies/:id/preview", async (req, [id]) => json(await rd.finalEmail(id, String(req.body?.text ?? ""))));
route("POST", "/api/replies/:id/approve", async (req, [id]) => json(await rd.approveSend(id, String(req.body?.text ?? ""), String(req.body?.to ?? ""))));
route("POST", "/api/replies/:id/send", async (req, [id]) => json(await rd.sendApproved(id, String(req.body?.text ?? ""), String(req.body?.to ?? ""))));
route("POST", "/api/replies/:id/open", async (_r, [id]) => json({ opened: await rd.openConversation(id) }));
route("POST", "/api/replies/:id/whatsapp", async (req, [id]) => (await rd.openWhatsApp(id, String(req.body?.text ?? "")), json({ ok: true })));
route("POST", "/api/replies/:id/copied", async (req, [id]) => (await rd.copied(id, String(req.body?.text ?? "")), json({ ok: true })));

// Indexers (Torznab): your own list, and Prowlarr's indexers. API keys are never sent back.
const bad = async <T>(fn: () => T | Promise<T>) => {
  try {
    return await fn();
  } catch (e) {
    throw e instanceof HttpError ? e : new HttpError(400, errorText(e));
  }
};
const num = (s: string) => {
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, "Bad indexer number.");
  return n;
};
route("GET", "/api/indexers", () => json({ indexers: indexers.listIndexers() }));
route("POST", "/api/indexers", async (req) => json(await bad(() => indexers.addIndexer({ ...req.body, source: "manual", prowlarrId: undefined })), 201));
route("PUT", "/api/indexers/:id", async (req, [id]) => json(await bad(() => indexers.updateIndexer(id, req.body ?? {}))));
route("DELETE", "/api/indexers/:id", async (_r, [id]) => (await bad(() => indexers.removeIndexer(id)), json({ ok: true })));
route("POST", "/api/indexers/:id/test", async (_r, [id]) => json(await bad(() => indexers.testIndexer(id))));
route("GET", "/api/prowlarr", () => json({ connection: prowlarr.connection(), builtin: prowlarrBuiltin.builtinStatus() }));
route("POST", "/api/prowlarr/connect", async (req) => json(await bad(() => prowlarr.connectRemote(req.body?.url, req.body?.apiKey))));
route("POST", "/api/prowlarr/disconnect", async () => (await prowlarr.disconnect(), json({ ok: true })));
// Installing and starting take minutes: they carry on in the background and the screen follows "prowlarr.builtin" events.
route("POST", "/api/prowlarr/builtin/install", async () => (await bad(() => void prowlarrBuiltin.install().catch(() => {})), json(prowlarrBuiltin.builtinStatus())));
route("POST", "/api/prowlarr/builtin/start", async () => (await bad(() => void prowlarrBuiltin.start().catch(() => {})), json(prowlarrBuiltin.builtinStatus())));
route("POST", "/api/prowlarr/builtin/stop", async () => json(await prowlarrBuiltin.stop()));
route("POST", "/api/prowlarr/builtin/uninstall", async () => json(await prowlarrBuiltin.uninstall()));
route("GET", "/api/prowlarr/indexers", async () => json({ indexers: await bad(() => prowlarr.listProwlarrIndexers()) }));
route("GET", "/api/prowlarr/catalogue", async (req) => json(await bad(() => prowlarr.catalogue(String(req.query.get("q") ?? "")))));
route("GET", "/api/prowlarr/catalogue/:def", async (_r, [def]) => json(await bad(() => prowlarr.catalogueEntry(decodeURIComponent(def)))));
route("POST", "/api/prowlarr/indexers/test-new", async (req) => json(await bad(() => prowlarr.testNew(String(req.body?.definition ?? ""), req.body?.values ?? {}, req.body?.name))));
route("POST", "/api/prowlarr/indexers", async (req) => json(await bad(() => prowlarr.addProwlarrIndexer(String(req.body?.definition ?? ""), req.body?.values ?? {}, req.body?.name)), 201));
route("POST", "/api/prowlarr/indexers/:id/test", async (_r, [id]) => json(await bad(() => prowlarr.testProwlarrIndexer(num(id)))));
route("PUT", "/api/prowlarr/indexers/:id", async (req, [id]) => json(await bad(() => prowlarr.setProwlarrEnabled(num(id), req.body?.enabled === true))));
route("DELETE", "/api/prowlarr/indexers/:id", async (_r, [id]) => (await bad(() => prowlarr.removeProwlarrIndexer(num(id))), json({ ok: true })));
route("POST", "/api/prowlarr/indexers/:id/save", async (_r, [id]) => json(await bad(() => prowlarr.saveToMyList(num(id))), 201));

// Resources: links and documents, by keyword; archived ones still searchable.
// Places and weather (Stage 2). Plans come from the calendar; position is only a one-time check Dan starts.
const placeErr = (e: unknown) => {
  if (e instanceof places.PlaceError) throw new HttpError(400, e.message);
  throw e;
};
route("GET", "/api/places", () => json({ places: places.listPlaces(), settings: places.placeSettings(), districts: places.NSW_DISTRICTS }));
route("POST", "/api/places", (req) => { try { return json(places.savePlace(req.body), 201); } catch (e) { return placeErr(e); } });
route("PUT", "/api/places/settings", (req) => json(places.setPlaceSettings(req.body)));
route("PUT", "/api/places/:id", (req, [id]) => { try { return json(places.savePlace({ ...req.body, id })); } catch (e) { return placeErr(e); } });
route("GET", "/api/place-reminders", () => json({ reminders: placeReminders.listPlaceReminders().map((r) => ({ id: r.id, place: r.placeName, when: r.when, text: r.text, repeat: r.repeat })) }));
// Goals / workflows: authored once (one AI call), approved by the person, then run with no AI.
const goalErr = async (fn: () => unknown): Promise<Res> => {
  try {
    return (await fn()) as Res;
  } catch (e) {
    throw new HttpError(400, errorText(e));
  }
};
// DanDroid's own goals (standing-goals.ts), each with its current check.
route("GET", "/api/standing-goals", async () => json((await import("./standing-goals.ts")).goalReport()));
// Dan's own goals (my-goals.ts): kept up to date by talking to a bot; this screen shows them and works by hand too.
const goalBot = () => bots.mainBot()?.id ?? "";
const goalOut = (g: myGoals.MyGoal | null) => ({ goal: g ? myGoals.goalView(g) : null, ...myGoals.goalsView() });
route("GET", "/api/my-goals", () => json(myGoals.goalsView()));
route("POST", "/api/my-goals", (req) => goalErr(() => json(goalOut(myGoals.addGoal(req.body ?? {})), 201)));
route("PATCH", "/api/my-goals/:id", (req, [id]) => goalErr(() => json(goalOut(myGoals.updateGoal(id, req.body ?? {}, goalBot())))));
route("POST", "/api/my-goals/:id/start", (_r, [id]) => goalErr(() => json(goalOut(myGoals.startPlan(id, goalBot())))));
route("POST", "/api/my-goals/:id/undo", (_r, [id]) => goalErr(() => json(goalOut(myGoals.undoGoal(id, goalBot())))));
route("GET", "/api/goals", () =>
  json({
    workflows: wfRegistry.listWorkflows().map((r) => {
      let preview = null;
      try {
        preview = describeWorkflow(wfRegistry.loadVersion(r.id).json);
      } catch {
        /* shown without a preview */
      }
      const last = wfRunner.listRuns(300).find((x) => x.workflowId === r.id);
      return { ...r, preview, supervision: wfSupervision.reviewStatus(r.id), lastRun: last ? { status: last.status, summary: last.summary, at: last.endedAt ?? last.startedAt } : null };
    }),
    drafts: wfAuthoring.listDrafts(),
    proposedTools: wfAuthoring.listProposedTools(),
    waiting: pendingItems(),
    ai: llmStats(),
  }),
);
route("GET", "/api/goals/:id/code", (_r, [id]) => goalErr(() => {
  const v = wfRegistry.loadVersion(id);
  return json({ json: v.json, code: v.code });
}));
route("POST", "/api/goals/draft", (req) => goalErr(async () => json(await wfAuthoring.draftWorkflow(String(req.body?.goal ?? "")))));
route("POST", "/api/goals/drafts/:id/approve", (_r, [id]) => goalErr(() => json(wfAuthoring.approveDraft(id).record)));
route("DELETE", "/api/goals/drafts/:id", (_r, [id]) => (wfAuthoring.discardDraft(id), json({ ok: true })));
route("POST", "/api/goals/run-text", (req) => goalErr(async () => json(await wfTriggers.runGoalText(String(req.body?.text ?? "")))));
route("POST", "/api/goals/tools/:id", (req, [id]) => goalErr(() => json(wfAuthoring.decideProposedTool(id, req.body?.approve === true))));
route("POST", "/api/goals/approvals/:id", (req, [id]) => json({ ok: resolveItem(id, req.body?.approve === true ? "approved" : req.body?.answer ? "answered" : "denied", req.body?.answer, req.body?.approve === true && req.body?.edits && typeof req.body.edits === "object" ? req.body.edits : undefined) }));
route("POST", "/api/goals/:id/change", (req, [id]) => goalErr(async () => json(await wfAuthoring.draftChange(id, String(req.body?.change ?? "")))));
route("POST", "/api/goals/:id/run", (_r, [id]) => goalErr(async () => json(await wfRunner.startRun(id, { manual: true }))));
route("POST", "/api/goals/:id/review", (req, [id]) => goalErr(async () =>
  json(await wfSupervision.superviseRun(id, String(req.body?.run ?? ""), req.body?.provider))));
route("POST", "/api/goals/:id/report-failure", (_req, [id]) => goalErr(async () => {
  const supervision = wfSupervision.reportFailure(id);
  const prefs = reviewPrefs();
  if (prefs.external !== "blocked" && prefs.workflowReviewer) {
    try {
      const repair = await wfSupervision.investigateFailure(id, "", prefs.workflowReviewer);
      return json({ supervision, ...repair });
    } catch {
      return json({ supervision, diagnosis: "Suspended safely. The independent investigation needs attention in Goals." });
    }
  }
  return json({ supervision });
}));
route("POST", "/api/goals/:id/investigate", (req, [id]) => goalErr(async () =>
  json(await wfSupervision.investigateFailure(id, String(req.body?.description ?? ""), req.body?.provider))));
route("PUT", "/api/goals/:id", (req, [id]) => goalErr(() => json(wfRegistry.setEnabled(id, req.body?.enabled !== false))));
route("DELETE", "/api/goals/:id", (_r, [id]) => json({ ok: wfRegistry.removeWorkflow(id) }));
route("GET", "/api/activity", () => json({ audit: listAudit(200), runs: wfRunner.listRuns(50), facts: wfFacts.listFacts(), summaries: wfFacts.listSummaries() }));
route("POST", "/api/memory/facts", (req) => goalErr(() => json(wfFacts.addFact(String(req.body?.category ?? ""), String(req.body?.text ?? "")), 201)));
// What was remembered lately, where it came from, and Undo.
route("GET", "/api/remembered", () => json(listRemembered()));
route("POST", "/api/remembered/:id/undo", (_r, [id]) => goalErr(() => json(undoRemembered(id))));
// Must come before /api/memory/:id (that one forgets a fact by id).
route("DELETE", "/api/memory/links", (req) => json({ ok: memLayers.removeLink(String(req.body?.from ?? ""), String(req.body?.rel ?? ""), String(req.body?.to ?? "")) }));
route("DELETE", "/api/memory/:id", (_r, [id]) => json({ ok: wfFacts.forget(id) }));
route("DELETE", "/api/place-reminders/:id", (_r, [id]) => (placeReminders.cancelPlaceReminder(id), json({ ok: true })));
route("DELETE", "/api/places/:id", (_r, [id]) => (places.deletePlace(id), json({ ok: true })));
route("GET", "/api/places/expected", async (req) => {
  const day = req.query.get("day") === "tomorrow" ? "tomorrow" : "today";
  const cached = places.cachedDay(day);
  const fresh = req.query.get("refresh") === "1" || !cached || Date.now() - Date.parse(cached.checkedAt) > 15 * 60_000;
  return json(fresh ? await places.expectedDay(day) : cached);
});
route("POST", "/api/places/venue", (req) => { try { places.confirmVenue(String(req.body?.key ?? ""), req.body ?? {}); return json({ ok: true }); } catch (e) { return placeErr(e); } });
route("POST", "/api/places/check-location", async (req) => {
  const r = await location.getLocation("Places: check location once", 60_000);
  if (r.error || typeof r.latitude !== "number" || typeof r.longitude !== "number") return json({ ok: false, problem: location.describeLocationError(r) ?? "The phone couldn't get a location." });
  if (req.body?.saveTo) {
    try { places.setPlacePosition(String(req.body.saveTo), r.latitude, r.longitude); } catch (e) { return placeErr(e); }
  }
  const at = places.placeAt(r.latitude, r.longitude);
  return json({ ok: true, at: at ? { id: at.id, name: at.name } : null, accuracy_m: r.accuracy_m ?? null, savedTo: req.body?.saveTo ?? null });
});
// Journeys (Stage 3): TomTom driving and Transport for NSW. Keys stay in the secret store.
const journeyErr = (e: unknown) => {
  if (e instanceof journeys.JourneyError || e instanceof places.PlaceError) throw new HttpError(400, e.message);
  throw e;
};
route("GET", "/api/journeys", async () => json(await journeys.journeyList()));
route("GET", "/api/journeys/settings", () => json(journeys.journeySettings()));
route("PUT", "/api/journeys/settings", async (req) => { try { return json(await journeys.saveJourneySettings(req.body)); } catch (e) { return journeyErr(e); } });
route("POST", "/api/journeys/test-key", async (req) => json(await journeys.testKey(req.body?.provider === "tfnsw" ? "tfnsw" : "tomtom")));
route("GET", "/api/journeys/drive", async (req) => {
  try {
    const r = await journeys.drive(String(req.query.get("key") ?? ""), req.query.get("refresh") === "1");
    return json({ ...r, lateMessage: journeys.lateMessage(r) });
  } catch (e) { return journeyErr(e); }
});
route("GET", "/api/journeys/transit", async (req) => { try { return json(await journeys.transit(String(req.query.get("key") ?? ""), req.query.get("refresh") === "1")); } catch (e) { return journeyErr(e); } });
route("POST", "/api/journeys/on-my-way", (req) => (journeys.onMyWay(String(req.body?.key ?? "")), json({ ok: true })));
route("POST", "/api/journeys/check", async () => json({ sent: await journeys.checkDepartures() }));
route("GET", "/api/weather", () => json(weather.weatherView()));
route("POST", "/api/weather/refresh", async () => json(await weather.checkWeather()));
route("PUT", "/api/weather/settings", (req) => json(weather.setWeatherEnabled(req.body?.enabled !== false)));
route("DELETE", "/api/payday/transactions/email", () => json(frolloEmail.stopEmailImport()));
route("GET", "/api/payday/transactions/email/connections", async () => json(await frolloEmail.exportMailboxes()));
route("GET", "/api/payday/transactions/email", () => json(frolloEmail.emailImportStatus()));
route("PUT", "/api/payday/transactions/email", async (req) => json(await frolloEmail.configureEmailImport(req.body)));
route("POST", "/api/payday/transactions/email/check", async () => json(await frolloEmail.checkExportEmails()));
route("POST", "/api/payday/transactions/import", (req) => {
  if (req.body?.commit !== undefined && typeof req.body.commit !== "boolean") throw new payday.PaydayInputError("Commit must be true or false.");
  return json(frollo.importFrollo(req.body?.csv, req.body?.commit === true));
});
route("GET", "/api/payday/transactions/summary", () => json(frollo.transactionSummary()));
route("GET", "/api/payday/transactions/checks", () => json(frollo.transactionChecks()));
route("GET", "/api/payday", () => json({ ...payday.overview(), reminders: paydayReminders.reminders(), payments: paydayPayments.paymentStatuses() }));
route("POST", "/api/payday/settings", (req) => json(payday.setPay(req.body)));
route("POST", "/api/payday/expenses", (req) => json(payday.addExpense(req.body), 201));
route("POST", "/api/payday/expenses/:id/complete", (req, [id]) => {
  const expense = payday.completeExpense(id, req.body);
  paydayReminders.clearReminder(id, req.body?.dueDate);
  if (payday.outstandingExpense(id)?.dueDate !== req.body?.dueDate) paydayPayments.cancelReview(id);
  return json(expense);
});
route("POST", "/api/payday/expenses/:id/reminder", (req, [id]) => json(paydayReminders.setReminder(id, req.body)));
route("DELETE", "/api/payday/expenses/:id/reminder", (req, [id]) => {
  paydayReminders.clearReminder(id, req.body?.dueDate);
  return json({ ok: true });
});
route("POST", "/api/payday/goals", (req) => json(payday.addGoal(req.body), 201));
route("POST", "/api/payday/goals/:id/entries", (req, [id]) => json(payday.addEntry(id, req.body), 201));

route("POST", "/api/payday/expenses/:id/payment/review", (req, [id]) => json(paydayPayments.startReview(id, req.body)));
route("GET", "/api/payday/expenses/:id/payment/review", (req, [id]) => json(paydayPayments.reviewStatus(id, req.query.get("dueDate"))));
route("POST", "/api/payday/expenses/:id/payment/open", (req, [id]) => json(paydayPayments.openAmp(id, req.body?.dueDate)));
route("POST", "/api/payday/expenses/:id/payment/scheduled", (req, [id]) => json(paydayPayments.markScheduled(id, req.body?.dueDate)));

route("GET", "/api/resources", (req) => json({ items: res.listResources({ query: req.query.get("q") ?? undefined, keyword: req.query.get("keyword") ?? undefined, archived: req.query.get("archived") === "1" ? true : req.query.get("archived") === "all" ? "all" : false }), keywords: res.keywordGroups(req.query.get("archived") === "1") }));
route("POST", "/api/resources", (req) => json(res.saveResource(req.body ?? {})));
route("POST", "/api/resources/delete", async (req) => json(await res.deleteResources({ ids: req.body?.ids, keyword: req.body?.keyword, query: req.body?.query })));
route("POST", "/api/resources/:id/open", (_r, [id]) => (res.touchResource(id), json(res.getResource(id) ?? {})));
route("POST", "/api/resources/:id/tag", (req, [id]) => json(res.tagResource(id, req.body?.keywords ?? [], Boolean(req.body?.replace))));
route("POST", "/api/resources/:id/archive", (req, [id]) => (res.archiveResource(id, req.body?.archived !== false), json({ ok: true })));

// Share: clipboard, apps (prefilled where they support it), a readable page for Chrome.
const shareViews = new Map<string, { title: string; text: string; at: number }>();
route("POST", "/api/share/copy", async (req) => (bridgeAvailable() ? await bridge("/clipboard", { text: String(req.body?.text ?? "") }) : null, json({ ok: true })));
route("GET", "/api/share/targets", async () => {
  const apps: [string, string, string, string][] = [["whatsapp", "WhatsApp", "#25D366", "com.whatsapp"], ["messenger", "Messenger", "#0084FF", "com.facebook.orca"], ["telegram", "Telegram", "#229ED9", "org.telegram.messenger"], ["signal", "Signal", "#3A76F0", "org.thoughtcrime.securesms"], ["instagram", "Instagram", "#E1306C", "com.instagram.android"], ["slack", "Slack", "#4A154B", "com.Slack"]];
  const inst = bridgeAvailable() ? ((await bridge<{ installed: string[] }>("/apps/installed", { packages: [...apps.map((a) => a[3]), "com.whatsapp.w4b", "com.android.chrome"] }).catch(() => ({ installed: [] }))).installed ?? []) : [];
  const prefill = new Set(["whatsapp", "telegram", "signal", "slack"]);
  return json({
    chrome: inst.includes("com.android.chrome"),
    apps: [
      ...apps.filter(([id, , , pkg]) => inst.includes(pkg) || (id === "whatsapp" && inst.includes("com.whatsapp.w4b"))).map(([id, label, accent, pkg]) => ({ id, label, accent, pkg, prefill: prefill.has(id) })),
      { id: "sms", label: "Messages (SMS)", accent: "#1A73E8", prefill: true },
      { id: "email", label: "Email", accent: "#EA4335", prefill: true },
      { id: "other", label: "Other apps…", accent: "#777", prefill: true },
    ],
  });
});
route("POST", "/api/share/app", async (req) => {
  const b = req.body ?? {};
  const text = String(b.text ?? "");
  if (!bridgeAvailable()) throw new HttpError(400, "Sharing to apps works in the Android app.");
  const kind = b.app === "whatsapp" ? "whatsapp" : b.app === "sms" ? "sms" : b.app === "email" ? "email" : b.app === "other" ? "chooser" : b.prefill ? "package" : "open";
  if (kind === "open") {
    // No prefill for this app: the text goes on the clipboard and the app opens, ready to paste.
    await bridge("/clipboard", { text });
    await bridge("/conversation/open", { pkg: String(b.pkg ?? "") });
    return json({ done: "copied-and-opened" });
  }
  return json(await bridge("/share/send", { kind, text, pkg: b.pkg, subject: b.subject }));
});
route("POST", "/api/share/view", async (req) => {
  const token = randomBytes(18).toString("base64url");
  shareViews.set(token, { title: String(req.body?.title ?? "DanDroid"), text: String(req.body?.text ?? ""), at: Date.now() });
  for (const [k, v] of shareViews) if (Date.now() - v.at > 30 * 60_000) shareViews.delete(k);
  const url = `http://127.0.0.1:${config.port}/api/view/${token}`;
  if (bridgeAvailable() && req.body?.open !== false) await bridge("/share/send", { kind: "url", text: url, pkg: "com.android.chrome" }).catch(() => {});
  return json({ url });
});
// A readable page of a response (opened in Chrome; the link only works for 30 minutes).
route(
  "GET",
  "/api/view/:token",
  async (_r, [token]) => {
    const v = shareViews.get(token);
    if (!v) throw new HttpError(404, "This page has expired.");
    const { renderMarkdownHtml } = await import("./share-page.ts");
    return { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }, body: renderMarkdownHtml(v.title, v.text) };
  },
  true,
);
// Compare voice engines: the same sample in one engine (and voice), with natural delivery.
route("POST", "/api/voice/sample", async (req) => {
  const b = req.body ?? {};
  await voice.speak(String(b.text || "Hi! {pause 200}This is how I'd sound on a call. {chuckle} Not bad, right? {pause 250}{slower}And this is me being careful with something important."), false, { engine: String(b.engine ?? ""), voice: String(b.voice ?? "") });
  return json({ ok: true });
});
route("POST", "/api/voice/stop", async () => json(await bridge("/voice/stop", {}).catch(() => ({}))));
route("GET", "/api/voice/state", async () => json(bridgeAvailable() ? await bridge("/voice/state", {}).catch(() => ({ speaking: false })) : { speaking: false }));
route("POST", "/api/bots/:id/voice", (req, [id]) => json(voice.sendByVoice(id, String(req.body?.text ?? ""))));
route("GET", "/api/assistant", () => {
  const b = voice.assistantBot();
  return json({ botId: b?.id ?? null, botName: b?.name ?? null, emoji: b?.emoji ?? null, color: b?.color ?? null, speak: settings().assistant.speak, recognizer: settings().voice.recognizer ?? "", words: dictation.hints() });
});
route("POST", "/api/assistant/ask", async (req) => json(await voice.askAssistant(dictation.understand(req.body ?? {}), attachmentsFrom(req.body?.attachments), req.body?.screen)));

// Calendars (Google Calendar through Composio, all connected accounts)
route("GET", "/api/calendars", async (req) => json({ destination: calendar.getDestination(), ...(req.query.get("refresh") === "0" && calendar.lastDiscovery() ? calendar.lastDiscovery()! : await calendar.discoverCalendars()) }));
// Compass classes added to the main calendar (Compass itself is only ever read).
route("GET", "/api/compass-sync", async () => (calendar.lastDiscovery() || (await calendar.discoverCalendars().catch(() => null)), json(compassSync.status())));
route("PUT", "/api/compass-sync", (req) => {
  return json(compassSync.configure(req.body));
});
route("POST", "/api/compass-sync/run", async () => {
  const ran = await compassSync.syncCompass();
  return json({ ...compassSync.status(), ran });
});
route("GET", "/api/calendars/commitments", () => json({ appointments: committedAppointments() }));
route("POST", "/api/calendars/commitments/review", (req) => {
  try {
    return json(reviewAppointment(req.body));
  } catch (error) {
    if (error instanceof CommitmentInputError) throw new HttpError(400, error.message);
    throw error;
  }
});
route("POST", "/api/calendars/commitments/:id/recheck", (_req, [id]) => {
  try {
    recheckAppointment(id);
    return json({ ok: true });
  } catch (error) {
    if (error instanceof CommitmentInputError) throw new HttpError(400, error.message);
    throw error;
  }
});
route("POST", "/api/calendars/check-plan", async (req) => {
  try {
    return json(await checkCalendarPlan(req.body));
  } catch (error) {
    if (error instanceof CalendarPlanningError) throw new HttpError(400, error.message);
    throw error;
  }
});
route("PUT", "/api/calendars/destination", (req) => {
  const b = req.body ?? {};
  if (!b.accountId || !b.calendarId) {
    calendar.setDestination(null);
    return json({ destination: null });
  }
  const c = calendar.lastDiscovery()?.calendars.find((x) => x.accountId === b.accountId && x.calendarId === b.calendarId);
  if (!c) throw new HttpError(400, "Refresh the calendar list first.");
  if (!c.writable) throw new HttpError(400, `"${c.name}" is read-only for ${c.accountAlias}.`);
  calendar.setDestination({ accountId: c.accountId, calendarId: c.calendarId, name: c.name, accountAlias: c.accountAlias });
  return json({ destination: calendar.getDestination() });
});
route("POST", "/api/calendars/test-write", async (req) => json(await calendar.testWrite(req.body?.accountId ? req.body : undefined)));
// The person approves an event on screen (e.g. a Morning Brief proposal).
route("POST", "/api/calendars/events", async (req) => {
  const b = req.body ?? {};
  return json(await calendar.createEvent({ summary: b.summary, start: b.start, durationMinutes: b.durationMinutes, description: b.description, location: b.location, timeZone: b.timeZone }, b.calendar ? { name: b.calendar } : undefined));
});

// Location: permission state, active requests, recent uses (no coordinates kept)
route("GET", "/api/location", async () =>
  json({
    permission: bridgeAvailable() ? (await bridge("/location/permission").catch(() => ({ permission: "unavailable" }))).permission : "unavailable",
    active: location.activeLocationRequests(),
    recent: location.recentLocationUses(),
  }),
);

// Calls with Maus
route("GET", "/api/calls", () => {
  const b = calls.callBot();
  return json({ settings: calls.callSettings(), knownName: callSession.userName(), bot: b ? { id: b.id, name: b.name, emoji: b.emoji } : null, log: calls.callLog() });
});
route("PUT", "/api/calls/settings", (req) => json(calls.saveCallSettings(req.body ?? {})));
route("GET", "/api/calls/may", async () => json(await calls.mayCall()));
route("POST", "/api/calls/start", (req) => json(calls.startOutgoing(req.body?.botId ? String(req.body.botId) : undefined)));
route("GET", "/api/calls/:id", (_r, [id]) => {
  const c = calls.getCall(id);
  if (!c) throw new HttpError(404, "No such call");
  return json(c);
});
route("POST", "/api/calls/:id/answer", (req, [id]) => json(calls.answerCall(id, req.body?.answer !== false)));
route("POST", "/api/calls/:id/turn", async (req, [id]) => {
  try {
    return json(await calls.callTurn(id, String(req.body?.text ?? "")));
  } catch (e) {
    throw new HttpError(400, errorText(e));
  }
});
route("POST", "/api/calls/:id/end", async (_r, [id]) => (await callSession.hangUp(id), json(calls.getCall(id) ?? {})));
route("POST", "/api/calls/:id/typed", (req, [id]) => json(badRequest(() => callSession.typedReply(id, String(req.body?.text ?? "")))));
route("POST", "/api/calls/:id/mute", async (req, [id]) => json((await callSession.setMuted(id, Boolean(req.body?.on))) ?? {}));
route("POST", "/api/calls/:id/resume", (_r, [id]) => json(callSession.resumeHold(id) ?? {}));
route("POST", "/api/calls/:id/run", (_r, [id]) => json(badRequest(() => callSession.runCall(id))));
route("GET", "/api/calls/:id/live", (_r, [id]) => json(callSession.liveCall(id) ?? { callId: id, phase: "ended", lines: [], note: "", active: false }));
route("POST", "/api/calls/test", async (req) => json(await calls.ringUser(String(req.body?.reason ?? "Test call"), "Hi, this is a test call from DanDroid.")));

// Weekly audit reports and wiki status
route("GET", "/api/audits", () => json(audit.listAudits().map(({ scored, ...a }) => ({ ...a, candidates: scored.length }))));
route("GET", "/api/audits/wiki", async () => json(await audit.checkWiki()));

// Morning Brief: settings, briefings, approvals of proposed events
route("GET", "/api/brief/settings", () => json(brief.briefSettings()));
route("PUT", "/api/brief/settings", (req) => json(brief.saveBriefSettings(req.body ?? {})));
route("GET", "/api/briefings", () => json(brief.listBriefings()));
// Weekly audio overviews (Morning Brief screen)
route("GET", "/api/audio-overviews", () => json({ overviews: audio.listOverviews(), settings: audio.audioSettings(), routine: routines.listRoutines().find((r) => r.system === audio.AUDIO_SYSTEM) ?? null }));
route("PUT", "/api/audio-overviews/settings", (req) => json(audio.saveAudioSettings(req.body ?? {})));
// Hands-free listening: "pause, explain that last bit", "continue"; tap a line to jump there.
route("POST", "/api/audio-overviews/:id/listen", (req, [id]) => json(badRequest(() => podcast.startPodcast(id, Number(req.body?.fromMs ?? 0)))));
route("GET", "/api/audio-overviews/:id/listen", (_r, [id]) => json(podcast.podcastSession(id) ?? { overviewId: id, state: "ended", active: false }));
route("POST", "/api/audio-overviews/:id/listen/stop", async (_r, [id]) => json((await podcast.stopPodcast(id)) ?? {}));
route("POST", "/api/audio-overviews/:id/ask", async (req, [id]) => {
  const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
  const positionMs = req.body?.positionMs;
  if (!question || typeof positionMs !== "number" || !Number.isFinite(positionMs) || positionMs < 0) {
    throw new HttpError(400, "Enter a question about this part of the overview.");
  }
  const result = await podcast.askPodcast(id, positionMs, question);
  return json({ ...result, answer: stripCues(result.answer) });
});
// A transcript line's source: open the PDF at its page with the quote highlighted (phone only).
route("POST", "/api/audio-overviews/:id/source", async (req, [id]) => {
  const o = audio.getOverview(id);
  const sg = o?.segments?.[Number(req.body?.index)];
  const pdfId = req.body?.index === undefined ? o?.pdfs?.find((pdf) => pdf.kind === "source")?.fileId : sg?.source?.pdf;
  const f = pdfId ? files.getFile(pdfId) : null;
  if (!f) throw new HttpError(404, "There’s no saved PDF for this source.");
  const page = sg?.source?.page;
  if (req.via !== "local" || !bridgeAvailable()) return json({ open: `api/files/${f.id}${page === undefined ? "" : `#page=${page + 1}`}` });
  await bridge("/pdf/open", { path: files.filePath(f), page: page ?? 0, quote: sg?.source?.quote, title: f.name });
  return json({ ok: true });
});
route("DELETE", "/api/audio-overviews/:id", (_r, [id]) => (audio.deleteOverview(id), json({ ok: true })));
// Make one now from this week's Staff Update (runs the routine, even if this update already had one).
route("POST", "/api/audio-overviews/make", async () => {
  const r = routines.listRoutines().find((x) => x.system === audio.AUDIO_SYSTEM);
  if (!r) throw new HttpError(400, "The Weekly Audio Overview routine is missing.");
  const { file, warnings } = await brief.latestStaffUpdate();
  if (!file) throw new HttpError(400, warnings[0] ?? "No current Staff Update found in Google Drive.");
  const run = runRoutineNow(r.id, `\nThe Staff Update:\nName: ${file.name}\nDrive file id: ${file.id}\nLink: ${file.webViewLink ?? ""}`);
  return json({ ok: true, run, staffUpdate: file.name });
});
route("GET", "/api/briefings/:id", (_r, [id]) => {
  const b = brief.getBriefing(id);
  if (!b) throw new HttpError(404, "No such briefing");
  return json(b);
});
route("POST", "/api/briefings/:id/events/:eid", async (req, [id, eid]) => json(await brief.decideEvent(id, eid, Boolean(req.body?.approve))));
route("POST", "/api/brief/prepare", async (req) => json(await brief.prepareBrief(req.body?.date)));
/** The Morning Brief routine (made on first use: weekdays 6:30 am, owned by the pinned bot), run now. */
function morningBriefRoutine(create: boolean) {
  const existing = routines.listRoutines().find((r) => r.system === "morning-brief");
  if (existing || !create) return existing;
  const bots = listBotsForBrief();
  const owner = bots.find((b) => b.pinned) ?? bots[0];
  if (!owner) throw new HttpError(400, "Create a bot first.");
  return routines.createRoutine({ botId: owner.id, title: "Morning Brief", prompt: brief.MORNING_BRIEF_PROMPT, schedule: { kind: "weekly", days: [1, 2, 3, 4, 5], time: "06:30", timeZone: settings().timeZone?.includes("/") ? settings().timeZone : undefined }, system: "morning-brief", timeoutMinutes: 20 });
}
const listBotsForBrief = () => bots.listBots().filter((b) => !b.hidden);
route("GET", "/api/brief/routine", () => json(morningBriefRoutine(false) ? routines.routineDetails(morningBriefRoutine(false)!) : null));
route("POST", "/api/brief/routine", () => json(routines.routineDetails(morningBriefRoutine(true)!)));
route("POST", "/api/brief/refresh", () => json(runRoutineNow(morningBriefRoutine(true)!.id)));

// Connected apps (Composio)
route("POST", "/api/composio/key", async (req) => (await composio.connectComposio(String(req.body?.key ?? "")), json(publicSettings())));
route("DELETE", "/api/composio/key", async () => (await composio.disconnectComposio(), json(publicSettings())));
route("GET", "/api/composio/toolkits", async (req) => json(await composio.listToolkits(req.query.get("search") ?? "", req.query.get("cursor") ?? undefined)));
// Every app DanDroid can reach, what each was used for this week, and Disconnect (connected-apps.ts).
route("GET", "/api/connected-apps", async () => json(await connectedApps()));
route("POST", "/api/connected-apps/:id/disconnect", async (_r, [id]) => json({ done: await disconnectApp(decodeURIComponent(id)) }));
route("GET", "/api/composio/connections", async () => json(await composio.listConnections()));
route("POST", "/api/composio/link", async (req) => {
  const { url } = await composio.linkToolkit(String(req.body?.toolkit), req.body?.alias);
  if (req.via === "local" && bridgeAvailable()) await bridge("/open-url", { url }).catch(() => {});
  return json({ url });
});
route("GET", "/api/composio/toolkits/:slug/auth", async (_r, [slug]) => json(await composio.toolkitAuth(decodeURIComponent(slug))));
route("POST", "/api/composio/toolkits/:slug/auth", async (req, [slug]) => {
  try {
    return json(await composio.setupCustomAuth(decodeURIComponent(slug), String(req.body?.mode ?? "OAUTH2"), req.body?.credentials ?? {}));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("DELETE", "/api/composio/toolkits/:slug/auth", async (_r, [slug]) => (await composio.removeCustomAuth(decodeURIComponent(slug)), json({ ok: true })));
route("DELETE", "/api/composio/connections/:id", async (_r, [id]) => json({ done: await disconnectApp(id) }));

// Skills marketplace
route("GET", "/api/skills", () => json(skills.listSkills().map(({ dir, ...s }) => s)));
route("POST", "/api/skills", (req) => json({ name: skills.saveSkill(String(req.body?.name), String(req.body?.md)) }));
route("DELETE", "/api/skills/:name", (_r, [name]) => (skills.removeSkill(decodeURIComponent(name)), json({ ok: true })));
route("GET", "/api/skills/market", async (req) => json(await skills.searchMarketplace(req.query.get("q") ?? "")));
route("GET", "/api/skills/repo", async (req) => {
  const r = await skills.listRepoSkills(req.query.get("ref") ?? "");
  return json({ repo: `${r.owner}/${r.repo}`, branch: r.branch, skills: r.dirs });
});
route("POST", "/api/skills/install", async (req) => json({ installed: await skills.installFromGitHub(String(req.body?.ref), req.body?.only) }));

// Routines
// The person manages every routine from the screen (bots only their own, via tools).
const badRequest = (fn: () => unknown) => {
  try {
    return fn();
  } catch (e) {
    throw new HttpError(400, errorText(e));
  }
};
// Tools: every tool, which bots have it (bot editor + Apps and skills → Tools), and bot changes made by bots.
route("GET", "/api/tools", () =>
  json({
    tools: toolCatalog(),
    bots: bots.listBots().filter((b) => !b.hidden).map((b) => ({ id: b.id, name: b.name, emoji: b.emoji, tools: b.tools, disabledTools: b.disabledTools ?? [] })),
  }),
);
route("POST", "/api/tools/:name/bots", (req, [name]) => {
  botAdmin.setToolForBots(decodeURIComponent(name), (req.body?.botIds ?? []).map(String), req.body?.enabled !== false);
  return json({ ok: true });
});
route("GET", "/api/bot-changes", () => json(botAdmin.listBotChanges()));
route("POST", "/api/bot-changes/:id/undo", (_r, [id]) => json(badRequest(() => botAdmin.undoBotChange(id))));
// Notifications read from apps you choose (e.g. Meta's Muse), read-only.
let firstReviewTimer: NodeJS.Timeout | null = null;
function reviewAssistants(only?: AssistantId[]): { botId: string; reviewed: number } {
  const items = phoneNotes.assistantHelp({ limit: 150, only });
  if (!items.length) throw new HttpError(400, "No notifications from Muse, Duet or Dots have been read yet. Allow notification access, then tap Read pending notifications.");
  const bot = improve.improverBot();
  if (!bot) throw new HttpError(400, "No Improver bot.");
  phoneNotes.markReviewed([...new Set(items.map((n) => n.from))]);
  sendToBot(bot.id, phoneNotes.REVIEW_PROMPT(items), "notifications");
  return { botId: bot.id, reviewed: items.length };
}
route("POST", "/api/notifications/incoming", (req) => {
  const r = phoneNotes.addIncoming(req.body?.items ?? []);
  // The first notifications read from each assistant: Improver reviews them once, a minute later.
  if (r.added && !firstReviewTimer && museWatch.status().enabled && phoneNotes.toReview().length)
    firstReviewTimer = setTimeout(() => {
      firstReviewTimer = null;
      const fresh = phoneNotes.toReview();
      if (fresh.length) {
        try {
          reviewAssistants(fresh);
        } catch {
          /* tried again next time */
        }
      }
    }, Number(process.env.MAUSDROID_FIRST_REVIEW_MS ?? 60_000));
  return json(r);
});
route("GET", "/api/notifications/phone", async (req) => {
  const native = bridgeAvailable() ? await bridge("/notifications/status", {}).catch(() => null) : null;
  return json({ native, counts: phoneNotes.counts(), help: phoneNotes.assistantHelp({ limit: 1 }).length > 0, recent: phoneNotes.recent({ app: req.query.get("app") ?? undefined, limit: 50 }) });
});
route("POST", "/api/notifications/allow", async () => json(await bridge("/notifications/open-settings", {})));
route("PUT", "/api/notifications/watch", async (req) => json(await bridge("/notifications/watch", { packages: (req.body?.packages ?? []).map(String) })));
route("POST", "/api/notifications/rescan", async () => json(await bridge("/notifications/rescan", {})));
route("POST", "/api/notifications/review", () => json(reviewAssistants()));
// Learning from Muse, Duet and Dots: DanDroid does by itself what they anticipate (read-only or notify-only), with Undo.
route("GET", "/api/muse-watch", () => json(museWatch.status()));
route("PUT", "/api/muse-watch", async (req) => {
  if (typeof req.body?.enabled === "boolean") museWatch.setEnabled(req.body.enabled);
  if (req.body?.assistant !== undefined) await setLearnsFrom(String(req.body.assistant) as AssistantId, req.body.on === true).catch((e) => { throw new HttpError(400, errorText(e)); });
  if (museWatch.status().enabled) await watchAssistants();
  return json(museWatch.status());
});
route("POST", "/api/muse-watch/:id/undo", (_r, [id]) => json(badRequest(() => museWatch.undo(id))));
// Your playbook (kept only on this phone).
route("GET", "/api/playbook", () => json({ ...playbook.playbookState(), mainBotId: playbook.getMainBotId() }));
route("GET", "/api/playbook/:id/text", (_r, [id]) => json({ text: playbook.readDoc(id) }));
route("POST", "/api/playbook/import", (req) => {
  try {
    return json(playbook.importDoc(String(req.body?.name ?? "playbook.md"), Buffer.from(String(req.body?.b64 ?? ""), "base64")));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("PATCH", "/api/playbook/:id", (req, [id]) => (playbook.updateDoc(id, { mode: req.body?.mode }), json(playbook.playbookState())));
route("DELETE", "/api/playbook/:id", (_r, [id]) => (playbook.removeDoc(id), json(playbook.playbookState())));
route("PUT", "/api/playbook/settings", (req) => (playbook.setAppliesTo(req.body?.appliesTo), json(playbook.playbookState())));
route("POST", "/api/playbook/review", () => {
  const bot = improve.improverBot();
  if (!bot) throw new HttpError(400, "No Improver bot.");
  if (!playbook.playbookState().docs.length) throw new HttpError(400, "Import your playbook first.");
  sendToBot(bot.id, playbook.REVIEW_PROMPT, "playbook");
  return json({ botId: bot.id });
});
route("POST", "/api/share", (req) => {
  const rec = badRequest(() => share.receiveShare({ text: req.body?.text, attachments: attachmentsFrom(req.body?.attachments) })) as share.ShareRecord;
  const bot = bots.getBot(rec.botId);
  return json({ ...rec, botName: bot?.name ?? "Maus" });
});
route("GET", "/api/shares", () => json(share.listShares()));
route("GET", "/api/improve", () => json(improve.overview()));
route("PUT", "/api/improve/settings", (req) => json(badRequest(() => improve.saveImproveSettings(req.body ?? {}))));
route("POST", "/api/improve/run", () => {
  const r = improve.improveRoutine();
  if (!r) throw new Error("The nightly check routine is missing.");
  return json(runRoutineNow(r.id));
});
route("POST", "/api/improve/reveal", async () => json(await improve.revealDue(new Date(), true)));
// Setting up cloud builds from the phone.
route("GET", "/api/improve/cloud", async () => json({ checklist: await cloudKeys.checklist(), codex: cloudKeys.codexConnectState() }));
route("POST", "/api/improve/cloud/codex/connect", async (req) => {
  const opener = async (url: string) => {
    if (req.via === "local" && bridgeAvailable()) await bridge("/open-url", { url });
  };
  if (!getSecret("github")) throw new HttpError(400, "Save a GitHub token first (Settings → Memory → GitHub token).");
  void cloudKeys.startCodexConnect(opener).catch(() => {});
  return json(cloudKeys.codexConnectState());
});
route("POST", "/api/improve/cloud/codex/cancel", () => (cloudKeys.cancelCodexConnect(), json(cloudKeys.codexConnectState())));
route("POST", "/api/improve/cloud/secret", async (req) => {
  try {
    await cloudKeys.addSecret(String(req.body?.name ?? ""), String(req.body?.value ?? ""));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  return json({ checklist: await cloudKeys.checklist() });
});
route("POST", "/api/improve/rollback", (req) => json(badRequest(() => {
  const r = selfupdate.rollBack(req.body?.version ? String(req.body.version) : undefined);
  improve.recordApplied(`Rolled back ${r.from} → ${r.to}`, `Went back from ${r.from} to ${r.to}.`, "code");
  return r;
})));
route("POST", "/api/improve/build", async (req) => json(await improve.requestBuild(String(req.body?.title ?? "Change"), String(req.body?.spec ?? ""))));
// Read-only: how a cloud build is going, from GitHub Actions. Changes nothing.
route("GET", "/api/improve/:id/telemetry", async (_r, [id]) => {
  const p = improve.overview().building.find((x: any) => x.id === id);
  return json(await buildTelemetry(id, p?.build?.attempt ?? 1));
});
route("POST", "/api/improve/check-builds", async () => (await improve.checkBuilds(), json(improve.overview())));
route("POST", "/api/improve/:id/answer", async (req, [id]) => {
  try {
    return json(await improve.answerBuild(id, String(req.body?.answers ?? "")));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("POST", "/api/improve/:id/approve", async (_r, [id]) => json(await improve.approve(id)));
route("POST", "/api/improve/:id/undo", async (_r, [id]) => {
  try {
    return json(await improve.undoAuto(id));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("POST", "/api/improve/:id/snooze", (_r, [id]) => json(badRequest(() => improve.snooze(id))));
route("POST", "/api/improve/:id/dismiss", (_r, [id]) => json(badRequest(() => improve.dismiss(id))));
route("POST", "/api/improve/:id/complete", (req, [id]) => json(badRequest(() => improve.setCompletionByPerson(id, "complete", String(req.body?.note ?? ""), req.body?.expectStatus))));
route("POST", "/api/improve/:id/reopen", (req, [id]) => json(badRequest(() => improve.setCompletionByPerson(id, "reopen", String(req.body?.note ?? ""), req.body?.expectStatus))));
// Jobs: read-only monitoring. The only writes are Jobs' own flags (On hold, Verified); nothing is started, approved or installed.
// The work list (work-list.ts): give a bot a task, follow it, stop it, run it again.
route("GET", "/api/work", () => json({ on: workList.workListOn(), tasks: workList.listTasks(), ongoing: ongoing() }));
route("POST", "/api/work", (req) =>
  json(badRequest(() => workList.assignTask({ botId: String(req.body?.botId ?? ""), request: String(req.body?.request ?? ""), key: req.body?.key ? String(req.body.key) : undefined }))),
);
route("POST", "/api/work/schedule", (req) => json(badRequest(() => workList.scheduleTask(req.body ?? {}))));
route("POST", "/api/work/:id/stop", (_r, [id]) => json(badRequest(() => workList.stopTask(id))));
route("POST", "/api/work/:id/again", (_r, [id]) => json(badRequest(() => workList.runAgain(id))));
route("POST", "/api/ongoing/:id/stop", (_r, [id]) => json(badRequest(() => stopOngoing(id))));
route("GET", "/api/jobs", () => json(jobs.overview()));
route("PUT", "/api/jobs/:key/hold", (req, [key]) => json(badRequest(() => jobs.hold(decodeURIComponent(key), String(req.body?.reason ?? "")))));
route("DELETE", "/api/jobs/:key/hold", (_r, [key]) => json(badRequest(() => jobs.clearHold(decodeURIComponent(key)))));
route("POST", "/api/jobs/:id/verified", (_r, [id]) => json(badRequest(() => jobs.verify(id))));
route("GET", "/api/routines", (req) => json(routines.listRoutines(req.query.get("bot") ?? undefined).map(routines.routineDetails)));
route("GET", "/api/routines/script-stats", () => json({ scriptRunsThisWeek: routines.scriptRunsThisWeek() }));
route("POST", "/api/routines", (req) => json(routines.routineDetails(badRequest(() => routines.createRoutine(req.body, true)) as routines.Routine)));
route("PATCH", "/api/routines/:id", (req, [id]) => json(routines.routineDetails(badRequest(() => routines.updateRoutine(id, req.body ?? {}, true)) as routines.Routine)));
route("DELETE", "/api/routines/:id", (_r, [id]) => (routines.deleteRoutine(id), json({ ok: true })));
route("POST", "/api/routines/:id/run", (_r, [id]) => json(runRoutineNow(id)));
route("POST", "/api/routines/:id/pause", (_r, [id]) => json(routines.routineDetails(routines.pauseRoutine(id))));
// Paused saved code: have another go at writing it, now if there is a good AI run to learn from.
route("POST", "/api/routines/:id/write-code", (_r, [id]) => {
  if (!retryWriting(id)) throw new HttpError(409, "There's nothing to rewrite for this routine right now.");
  return json({ ok: true });
});
route("POST", "/api/routines/:id/resume", (_r, [id]) => json(routines.routineDetails(routines.resumeRoutine(id))));
route("GET", "/api/routines/:id/runs", (req, [id]) => json(routines.listRuns(id, Number(req.query.get("limit") ?? 30))));
// Live preview while editing: readable text, problems, and the next few times.
route("POST", "/api/routines/preview", (req) => {
  const sc = req.body?.schedule ?? {};
  const problems = validateSchedule(sc);
  const upcoming: string[] = [];
  if (!problems.length) {
    let from = new Date();
    for (let i = 0; i < 3; i++) {
      const o = nextOccurrence(sc, from);
      if (!o) break;
      upcoming.push(o.at.toISOString());
      from = o.at;
    }
  }
  return json({ text: problems.length ? null : describeSchedule(sc), problems, upcoming });
});
// Alerts from outside (other apps, Composio events, automations) can start "Upon Alert" routines.
route("POST", "/api/alerts/incoming", async (req) => {
  const b = req.body ?? {};
  if (!b.title && !b.body) throw new HttpError(400, "Send at least a title or body.");
  const a = await notifyUser({ title: String(b.title ?? ""), body: String(b.body ?? ""), type: String(b.type ?? "external"), source: b.source ? String(b.source) : undefined, priority: ["low", "normal", "high"].includes(b.priority) ? b.priority : "normal", eventId: b.id ? String(b.id) : undefined, silentRecord: b.notify === false });
  return json(a);
});

// Layered memory (Phase 3). Registered before /api/memory/:scope so these names never become notes files.
const memOn = () => ({ layered: features.feature("memory.eidetic"), pinned: features.feature("memory.lettaCoreBlock"), history: features.feature("memory.gbrain"), mcp: features.feature("memory.mcpService") });
const memErr = <T>(fn: () => T) => {
  try {
    return fn();
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
};
route("GET", "/api/memory/layers", (req) => {
  const botId = req.query.get("bot") || bots.listBots()[0]?.id || "";
  const block = memCore.coreBlock(botId);
  return json({
    on: memOn(),
    capTokens: memCore.CORE_MAX_TOKENS,
    bot: botId,
    block,
    core: memCore.coreSections(),
    sections: memCore.SECTIONS,
    counts: { saved: memLayers.structured(botId).length, scenes: memLayers.scenes(botId).length, links: memLayers.graph(botId).length },
    links: memLayers.graph(botId).slice(0, 100),
    kinds: memLayers.KINDS,
  });
});
route("PUT", "/api/memory/core", (req) => json(memErr(() => memCore.updateCore(req.body?.section, String(req.body?.text ?? ""), req.body?.mode ?? "replace"))));
route("GET", "/api/memory/search", (req) => {
  const q = req.query.get("q") ?? "";
  const botId = req.query.get("bot") || null;
  return json(req.query.get("deep") === "1" ? memRecall.deep(botId, q) : { hits: memRecall.recall(botId, q, 12) });
});
route("POST", "/api/memory/links", (req) => json(memErr(() => memLayers.addLink(String(req.body?.from ?? ""), String(req.body?.relation ?? ""), String(req.body?.to ?? ""))), 201));
route("GET", "/api/memory/history", () => json({ on: memOn().history, versions: memMirror.listVersions() }));
route("GET", "/api/memory/history/:name", (_r, [name]) => json(memErr(() => memMirror.readVersion(name))));
route("POST", "/api/memory/mirror", async () => {
  if (!memOn().history) throw new HttpError(400, "Markdown memory with history is switched off.");
  return json(await memMirror.mirrorNow());
});
// Shared memory over MCP (memory.mcpService): signed-in clients only; 404 while switched off.
route("POST", "/api/mcp/memory", async (req) => {
  if (!memOn().mcp) throw new HttpError(404, "Not found");
  const r = await handleMemoryMcp(req.body);
  return json(r.body, r.status);
});

// Memory
route("GET", "/api/memory/:scope", (_r, [scope]) => json({ text: readMemory(scope) }));
route("PUT", "/api/memory/:scope", (req, [scope]) => (writeMemory(scope, String(req.body?.text ?? "")), json({ ok: true })));

// Devices, website, pairing
route("GET", "/api/devices", () => json(pairing.listDevices()));
route("DELETE", "/api/devices/:id", (_r, [id]) => (pairing.revokeDevice(id), json({ ok: true })));
route("POST", "/api/pair/link", async (req) => {
  try {
    return json(await pairing.linkDevice(String(req.body?.text ?? "")));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("POST", "/api/pair/create", () => {
  const base = pairing.websiteBase();
  if (!base) throw new HttpError(400, "Turn on the website (or Tailscale) first so other devices have an address to open.");
  const c = pairing.createPairingCode();
  return json({ ...c, link: pairing.pairingLink(c.code, base) });
});
route("PUT", "/api/website", async (req) => {
  const b = req.body ?? {};
  if (b.password) await pairing.setWebsitePassword(String(b.password));
  if ("relayUrl" in b || "enabled" in b) pairing.configureWebsite(String(b.relayUrl ?? settings().website.relayUrl ?? ""), Boolean(b.enabled));
  emit("settings.changed");
  return json(publicSettings());
});

// Native features passed through to the Android shell
route("GET", "/api/tailscale", async () => json(bridgeAvailable() ? await bridge("/tailscale/status") : { state: "Unavailable" }));
route("PUT", "/api/tailscale", async (req) => {
  const b = req.body ?? {};
  if (typeof b.authKey === "string") await setSecret("tailscale:authkey", b.authKey.trim() || null);
  updateSettings((s) => {
    if ("enabled" in b) s.tailscale.enabled = Boolean(b.enabled);
    if (b.hostname) s.tailscale.hostname = String(b.hostname).toLowerCase().replace(/[^a-z0-9-]/g, "-");
  });
  const s = settings().tailscale;
  if (bridgeAvailable()) await bridge(s.enabled ? "/tailscale/start" : "/tailscale/stop", { hostname: s.hostname, authKey: getSecret("tailscale:authkey") ?? "" });
  return json(publicSettings());
});
route("GET", "/api/shared-context", () => json({ acrossBots: settings().sharedContext?.acrossBots !== false }));
route("PUT", "/api/shared-context", (req) => {
  const b = req.body ?? {};
  if (typeof b.acrossBots === "boolean") updateSettings((s) => void (s.sharedContext = { ...(s.sharedContext ?? {}), acrossBots: b.acrossBots }));
  return json({ acrossBots: settings().sharedContext?.acrossBots !== false });
});
route("GET", "/api/review-prefs", () => json(reviewPrefs()));
route("PUT", "/api/review-prefs", (req) => json(saveReviewPrefs(req.body ?? {})));
// Share results: every answer in one file, saved to Downloads, then the share sheet with the scores.
// Tasks (todos.ts): the person's list, with suggestions. Start hands a task to Main as the person's own message.
const replySuggestions = () => rd.listItems({ attention: "needs" }).map((r) => ({ id: r.id, sender: r.sender, text: r.text, subject: r.subject, reason: r.reason, convKey: r.convKey }));
route("GET", "/api/todos", () => json(todos.groups(replySuggestions())));
route("POST", "/api/todos", (req) => json(todos.addTodo({ title: String(req.body?.title ?? ""), note: req.body?.note, due: req.body?.due, important: Boolean(req.body?.important) })));
route("POST", "/api/todos/:id", (req, [id]) => {
  const b = req.body ?? {};
  return json(todos.updateTodo(id, { title: b.title, note: b.note, due: b.due, important: b.important, done: b.done, dismiss: b.dismiss, accept: b.accept }));
});
route("POST", "/api/todos/:id/start", (_req, [id]) => {
  const main = bots.mainBot();
  if (!main) throw new HttpError(400, "There's no Main bot to hand this to.");
  const t = todos.startTodo(id);
  todos.linkRequest(id, sendToBot(main.id, todos.startMessage(t), "you", undefined, undefined, todos.START_NOTE).id);
  return json({ ok: true, botId: main.id });
});
// "What I did" (process-log.ts): one record of everything, who started it, tools and results.
route("GET", "/api/process-log", async (req) => json(await processLog.processLog(Math.min(90, Math.max(1, Number(req.query.get("days") ?? 7) || 7)))));
route("POST", "/api/process-log/share", async (req) => {
  const days = Math.min(90, Math.max(1, Number(req.body?.days ?? 7) || 7));
  const text = await processLog.processLogReport(days, config.version);
  const { counts, failures } = await processLog.processLog(days);
  const name = `What DanDroid did ${new Date().toISOString().slice(0, 10)}.md`;
  const file = files.saveFile(name, "text/markdown", Buffer.from(text, "utf8"));
  if (!bridgeAvailable()) return json({ file: file.id, name: file.name, location: null, shared: false });
  const saved = await (await import("./downloads.ts")).saveToDownloads(file);
  const summary = `What DanDroid did (last ${days} days): you asked ${counts.you}, on its own ${counts.dandroid}, routines ${counts.routine}, failures ${failures}.\nFull log: ${saved.location}`;
  const shared = await bridge("/share/send", { kind: "chooser", text: summary }).then(() => true, () => false);
  return json({ file: file.id, name: saved.name, location: saved.location, shared });
});
// Settings DanDroid looks after for you (self-settings.ts): shown read-only; change them by asking in chat.
route("GET", "/api/self-settings", async () => json((await import("./self-settings.ts")).listSelfSettings()));
// Short-lived helpers (helpers.ts).
route("GET", "/api/helpers", () => json(helpers.helperList()));
route("POST", "/api/helpers/:id/close", (_r, [id]) => {
  if (!helpers.closeHelper(id, "you closed it")) throw new HttpError(404, "No such helper.");
  return json({ ok: true });
});
// Decision Intelligence settings and test requests.
route("GET", "/api/decision", async () => json(await (await import("./decision/manager.ts")).decisionStatus()));
route("PUT", "/api/decision", async (req) => {
  const m = await import("./decision/manager.ts");
  m.saveDecisionPrefs(req.body ?? {});
  return json(await m.decisionStatus());
});
route("POST", "/api/decision/unload", async () => {
  const m = await import("./decision/manager.ts");
  return json(await m.decisionStatus());
});
route("POST", "/api/decision/test", async (req) => {
  const { TASKS } = await import("./decision/tasks.ts");
  const type = String(req.body?.type ?? "") as keyof typeof TASKS;
  const state = String(req.body?.state ?? "").trim().slice(0, 2000);
  if (!TASKS[type]) throw new HttpError(400, "Choose a kind of decision.");
  if (!state) throw new HttpError(400, "Type the situation to decide about.");
  const task = TASKS[type](state);
  // Background tests respect live calls.
  const r = await (await import("./decision/manager.ts")).decide(task, { urgent: req.body?.background !== true, source: "test" });
  return json({ ...r, options: task.options, question: task.question });
});
const retiredRouting = () => json({ on: false, calls: false, phoneModel: false, today: { onPhone: 0, passedOn: 0 }, recent: [] });
route("GET", "/api/local-first", retiredRouting);
route("PUT", "/api/local-first", retiredRouting);
route("GET", "/api/local-voice", async () => json(await localVoice.status()));
route("POST", "/api/local-voice/download", async (req) => {
  try {
    return json({ ok: true, id: await localVoice.download(String(req.body?.id ?? "")) });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("POST", "/api/local-voice/import", async (req) => {
  try {
    return json(await localVoice.importFiles(req.body?.uris));
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("POST", "/api/local-voice/cancel", async () => json(await bridge("/local-voice/cancel", {})));
route("POST", "/api/local-voice/delete", async (req) => {
  try {
    const id = await localVoice.remove(String(req.body?.id ?? ""));
    emit("settings.changed");
    return json({ ok: true, id });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
route("GET", "/api/update", async () => json({
  ...(bridgeAvailable() ? await bridge("/update/status") : { state: "dev" }),
  versions: selfupdate.engineVersions(),
}));
route("POST", "/api/update/check", async () => json(await bridge("/update/check", {}, 300_000)));
route("POST", "/api/update/apply", async () => {
  const result = await bridge<{ restarting: boolean }>("/update/apply", {}, 300_000);
  if (!result.restarting) throw new HttpError(409, "There’s no update ready to install. Tap Check now and try again.");
  return json(result);
});
route("GET", "/api/system", async () => json({ ...(bridgeAvailable() ? await bridge("/device/info").catch(() => ({})) : {}), engine: config.version }));
route("POST", "/api/system/:action", async (req, [action]) => json(await bridge(`/device/${action}`, req.body ?? {})));
route("POST", "/api/browser/login", async (req) => {
  enforce("browser_ask_login", req.body);
  return json(await bridge("/login/show", { url: req.body?.url }));
});

export async function handle(req: Req): Promise<Res> {
  try {
    if (!req.path.startsWith("/api/")) return serveStatic(req.path, req.headers["if-none-match"]);
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = req.path.match(r.re);
      if (!m) continue;
      if (!r.open) {
        const who = auth(req);
        if (who !== "owner") throw new HttpError(401, who === "paired" ? "Enter your password." : "Not signed in.");
      }
      return await r.h(req, m.slice(1));
    }
    return json({ error: "Not found" }, 404);
  } catch (e) {
    const status = e instanceof HttpError || e instanceof payday.PaydayInputError ? e.status : 500;
    return json({ error: errorText(e) }, status);
  }
}

// ---- HTTP server ----------------------------------------------------------------
export function startServer() {
  const server = http.createServer(async (inc, out) => {
    const url = new URL(inc.url ?? "/", "http://x");
    const via: Via = inc.headers["x-mausdroid-via"] === "tailnet" ? "tailnet" : "local";
    // First load inside the app: ?t=<token> becomes a cookie, then the token leaves the URL.
    if (via === "local" && url.searchParams.get("t") === config.localToken) {
      out.writeHead(302, { location: "/", "set-cookie": `md_t=${config.localToken}; Path=/; HttpOnly; SameSite=Strict` });
      return out.end();
    }
    // Large files (videos, documents) stream straight to disk: POST /api/files with the raw bytes.
    if (url.pathname === "/api/files" && inc.method === "POST") {
      const headers0 = Object.fromEntries(Object.entries(inc.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : v]));
      if (auth({ method: "POST", path: url.pathname, query: url.searchParams, headers: headers0, body: undefined, via, prefix: "/" }) !== "owner") return out.writeHead(401).end();
      const name = decodeURIComponent(String(inc.headers["x-file-name"] ?? "file"));
      const up = files.startUpload(name, String(inc.headers["content-type"] ?? ""));
      let size = 0;
      inc.on("data", (c: Buffer) => {
        size += c.length;
        if (size > 500 * 1024 * 1024) inc.destroy();
      });
      inc.pipe(up.stream);
      up.stream.on("finish", () => {
        up.finish(size);
        void wfTriggers.handleFile({ ...up.attachment, size }).catch(() => {});
        out.writeHead(200, { "content-type": "application/json" });
        out.end(JSON.stringify({ ...up.attachment, size }));
      });
      up.stream.on("error", () => out.writeHead(500).end());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of inc) {
      size += c.length;
      if (size > 25 * 1024 * 1024) return out.writeHead(413).end();
      chunks.push(c);
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: any = undefined;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = raw;
    }
    const headers = Object.fromEntries(Object.entries(inc.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : v]));
    const req: Req = { method: inc.method ?? "GET", path: url.pathname, query: url.searchParams, headers, body, via, prefix: "/" };

    const mcp = url.pathname.match(/^\/mcp\/([^/]+)$/);
    if (mcp) return void handleMcp(mcp[1], inc, out, body).catch((e) => out.writeHead(500).end(errorText(e)));

    if (req.path === "/api/events" && req.method === "GET") {
      if (auth(req) !== "owner") return out.writeHead(401).end();
      out.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      out.write(`event: hello\ndata: ${JSON.stringify({ seq: currentSeq() })}\n\n`);
      const off = subscribe((e) => out.write(`data: ${JSON.stringify(e)}\n\n`));
      const ping = setInterval(() => out.write(": ping\n\n"), 20_000);
      inc.on("close", () => {
        off();
        clearInterval(ping);
      });
      return;
    }
    const res = await handle(req);
    out.writeHead(res.status, res.headers ?? {});
    out.end(res.body);
  });
  server.listen(config.port, "127.0.0.1");
  return server;
}

// ---------------- Live activity and who did the work (activity.ts, policy.ts) ----------------
route("GET", "/api/live-activity", async (req) => {
  const a = await import("./activity.ts");
  const botId = req.query.get("botId") ?? "";
  return json(a.tasksFor(botId, Math.min(60, Math.max(1, Number(req.query.get("limit") ?? 20) || 20))));
});
/** About how long the task running now has left, from similar finished tasks (null when there's no honest estimate). */
route("GET", "/api/live-activity/task/:id/estimate", async (_req, [id]) => {
  const t = (await import("./activity.ts")).getTask(id);
  if (!t) throw new HttpError(404, "That task is no longer kept.");
  if (t.endedAt) return json({ estimate: null });
  const caps = t.steps.filter((s) => !["understand", "respond", "complete"].includes(s.stage)).map((s) => s.capability ?? "");
  return json({ estimate: processLog.estimate(caps, Date.now() - Date.parse(t.at)) });
});
route("GET", "/api/live-activity/task/:id", async (_req, [id]) => {
  const t = (await import("./activity.ts")).getTask(id);
  if (!t) throw new HttpError(404, "That task is no longer kept.");
  return json(t);
});
async function policyStatus() {
  const a = await import("./activity.ts");
  return { localOnly: false, localAvailable: false, usage: a.usage(Math.min(60, 7)), labels: a.PROVIDER_LABEL };
}
route("GET", "/api/policy", async () => json(await policyStatus()));
route("PUT", "/api/policy", async () => json(await policyStatus()));
