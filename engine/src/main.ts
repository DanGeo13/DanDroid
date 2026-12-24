import { startAutoUpdate } from "./auto-update.ts";
import fs from "node:fs";
import path from "node:path";
import { installNodeFetch } from "./net-fetch.ts";
import { config } from "./config.ts";

// On the phone, use DanDroid's own fetch (see net-fetch.ts) before anything else runs.
if (config.platform === "android" || process.env.MAUSDROID_NODE_FETCH === "1" || typeof (globalThis as any).WebAssembly === "undefined") installNodeFetch();

const statusFile = () => path.join(config.dataDir, "engine-status.json");
const steps: { step: string; ok: boolean; error?: string; at: string }[] = [];
function record(step: string, error?: unknown) {
  steps.push({ step, ok: !error, error: error ? (error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error)) : undefined, at: new Date().toISOString() });
  try {
    fs.writeFileSync(statusFile(), JSON.stringify({ version: config.version, steps }, null, 1));
  } catch {
    /* data folder not ready */
  }
  if (error) console.error(`[startup] ${step} failed:`, error);
  else console.log(`[startup] ${step} ok`);
}

/** Each start-up step is independent: one failing (e.g. no network) never stops the app from opening. */
async function step(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
    record(name);
  } catch (e) {
    record(name, e);
  }
}

async function main() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  record("begin");
  // Loaded lazily so a problem in one module shows up in the status file.
  const { initSecrets } = await import("./secrets.ts");
  const { ensureDefaultBots } = await import("./bots.ts");
  const { startServer } = await import("./server.ts");
  const { startScheduler } = await import("./scheduler.ts");
  const { startRelayClient } = await import("./relay-client.ts");
  const { startEgressProxy } = await import("./proxy.ts");
  const { initMcpServer } = await import("./mcp-server.ts");
  const { flushAll } = await import("./store.ts");
  const { bridge, bridgeAvailable } = await import("./bridge.ts");
  const { settings } = await import("./settings.ts");
  const { getSecret } = await import("./secrets.ts");

  for (const sig of ["SIGTERM", "SIGINT"] as const)
    process.on(sig, () => {
      flushAll();
      process.exit(0);
    });
  process.on("exit", flushAll);

  // A task left "running" when DanDroid last stopped can't still be running (live activity history).
  await step("activity", async () => (await import("./activity.ts")).settleInterrupted());
  await step("requests", async () => (await import("./agent.ts")).settleRequests());
  await step("server", () => startServer());
  await step("secrets", () => initSecrets());
  await step("bots", () => ensureDefaultBots());
  await step("move phone AI", async () => (await import("./migrate-local-ai.ts")).migrateLocalAi());
  // How to say names the voice gets wrong (Settings → Voice).
  const { setPronunciations } = await import("./speech-style.ts");
  setPronunciations(settings().voice.pronunciations);
  const { ensureBuiltinSkills } = await import("./skills.ts");
  await step("skills", () => ensureBuiltinSkills());
  await step("mcp", () => initMcpServer());
  await step("proxy", () => startEgressProxy(config.port + 3));
  const { ensureAuditRoutine } = await import("./audit-setup.ts");
  await step("audit-routine", () => ensureAuditRoutine());
  // Reply Desk (messages that may need a reply) and Resources (links and documents).
  const { startReplyDesk } = await import("./reply-desk.ts");
  const { startOffers } = await import("./offers.ts");
  await step("offers", async () => { const { sendToBot } = await import("./agent.ts"); startOffers((botId, text) => void sendToBot(botId, text, "offer")); });
  await step("asked of me", async () => (await import("./asked-of-me.ts")).startAskedOfMe());
  await step("reply-desk", () => startReplyDesk());
  const { onTurnEnd } = await import("./agent.ts");
  const res = await import("./resources.ts");
  const { messages } = await import("./bots.ts");
  await step("resources", () =>
    onTurnEnd((botId, reply, info) => {
      if (!reply) return;
      const asked = info.asked ?? messages(botId, undefined, 20).filter((m) => m.role === "user").at(-1)?.text ?? "";
      try {
        res.captureLinks(reply, asked, botId);
      } catch {
        /* never blocks a reply */
      }
    }),
  );
  const { ensureAudioRoutine } = await import("./audio-setup.ts");
  await step("audio-overview", () => ensureAudioRoutine());
  // Claude Code was removed in 0.17.87: free its download and sign-in from the phone (once; nothing else is touched).
  await step("remove Claude Code", async () => void (await (await import("./subscriptions.ts")).removeClaudeCode()));
  // Prowlarr inside DanDroid (experiment): start it again if it was running last time.
  await step("prowlarr", async () => (await import("./prowlarr-builtin.ts")).resumeBuiltin());
  const { ensureImprover, startImprover } = await import("./improve.ts");
  await step("improver", () => ensureImprover());
  await step("free AI first", async () => (await import("./free-ai.ts")).startFreeAi());
  await step("scheduler", () => startScheduler());
  await step("work list", async () => (await import("./work-list.ts")).startWorkList());
  await step("request updates", async () => (await import("./request-updates.ts")).startRequestUpdates());
  await step("spoken updates", async () => (await import("./spoken-updates.ts")).startSpokenUpdates());
  await step("helpers", async () => (await import("./helpers.ts")).startHelpers());
  await step("tasks", async () => (await import("./todos.ts")).startTodos());
  await step("tool gateway", async () => (await import("./gateway.ts")).markInterrupted());
  // Repeating jobs the AI already does well become saved code (once, a few minutes after start-up, one at a time).
  setTimeout(() => void import("./routine-scripts.ts").then((m) => m.catchUpScripts()).catch(() => {}), 3 * 60_000).unref?.();
  const { startWeather } = await import("./weather.ts");
  await step("weather", () => startWeather());
  const { startJourneys } = await import("./journeys.ts");
  await step("journeys", () => startJourneys());
  const { startTriggers } = await import("./workflow/triggerManager.ts");
  await step("workflows", () => startTriggers());
  const { startHeartbeats } = await import("./proactive/heartbeat.ts");
  await step("check-ins", () => startHeartbeats());
  const { startMemoryLayers } = await import("./memory-layers/mirror.ts");
  await step("memory", () => startMemoryLayers());
  const { startPlaceReminders } = await import("./place-reminders.ts");
  await step("place-reminders", () => startPlaceReminders());
  const { startCommitmentSync } = await import("./calendar-commitments.ts");
  await step("calendar-commitments", () => startCommitmentSync());
  const { startPaydayReminders } = await import("./payday-reminders.ts");
  await step("tracker-reminders", () => startPaydayReminders());
  const { startExportEmailChecks } = await import("./frollo-email.ts");
  await step("frollo-email", () => startExportEmailChecks());
  await step("improver-reveal", () => startImprover());
  const { startMuseWatch } = await import("./muse-watch.ts");
  await step("muse-watch", () => startMuseWatch());
  const { startCompassSync } = await import("./compass-sync.ts");
  await step("compass-sync", () => startCompassSync());
  await step("website", () => startRelayClient());
  await step("auto-update", () => startAutoUpdate());
  const ts = settings().tailscale;
  if (bridgeAvailable() && ts.enabled) await step("tailscale", () => bridge("/tailscale/start", { hostname: ts.hostname, authKey: getSecret("tailscale:authkey") ?? "" }));
  if (bridgeAvailable()) await step("ready", () => bridge("/engine/ready", { version: config.version, port: config.port }));
  console.log(`DanDroid engine ${config.version} on http://127.0.0.1:${config.port}/?t=${config.platform === "desktop-dev" ? config.localToken : "…"}`);
}

process.on("uncaughtException", (e) => record("uncaught", e));
process.on("unhandledRejection", (e) => record("unhandled", e));

main().catch((e) => record("main", e));
