import type { Bot } from "./bots.ts";
import { notifyUser } from "./notify.ts";
import { logAction } from "./process-log.ts";
import type { Routine } from "./routines.ts";
import { settings, updateSettings } from "./settings.ts";
import { collection } from "./store.ts";
import { isSignedIn } from "./subscriptions.ts";

const migrations = collection<{ localAiRemoved?: string }>("migrations", {});

// Older installs still need this check after the phone runner is removed.
const isPhoneRunner = (url?: string) => /^http:\/\/127\.0\.0\.1:87(?:[4-5]\d|60)\/v1\/?$/.test(url ?? "");

export async function migrateLocalAi() {
  if (migrations.get().localAiRemoved) return;

  const s = settings();
  const phone = new Set(["local"]);
  for (const p of s.providers) {
    if (p?.id && typeof p.baseUrl === "string" && isPhoneRunner(p.baseUrl)) phone.add(p.id);
  }
  const fallback = s.defaultProvider ?? s.providers.find(p => p?.enabled)?.id;
  const moved: string[] = [];
  const changes: string[] = [];
  const movedIds = new Set<string>();
  const bots = collection<Bot[]>("bots", []);
  for (const bot of bots.get()) {
    if (!bot || !phone.has(bot.providerId ?? fallback ?? "")) continue;
    bot.providerId = "chatgpt";
    bot.model = "auto";
    if (bot.id) movedIds.add(bot.id);
    moved.push(typeof bot.name === "string" && bot.name ? `bot "${bot.name}"` : "an unnamed bot");
  }
  if (moved.length) bots.set(bots.get());

  // Routines inherit their bot's choice. Leave schedules and past runs intact.
  for (const r of collection<Routine[]>("routines", []).get()) {
    if (r && movedIds.has(r.botId)) {
      moved.push(typeof r.title === "string" && r.title ? `routine "${r.title}"` : "an unnamed routine");
    }
  }
  updateSettings(current => {
    const prefs = current as Omit<typeof current, "gateway"> & { gateway?: string; localFirst?: { on?: boolean; calls?: boolean }; policy?: { localOnly?: boolean } };
    if (prefs.defaultProvider && phone.has(prefs.defaultProvider)) {
      prefs.defaultProvider = "chatgpt";
      moved.push("the default AI");
    }
    if (prefs.localFirst?.on || prefs.localFirst?.calls) {
      changes.push("Turned off phone model first");
    }
    if (prefs.policy?.localOnly === true) {
      changes.push("Turned off local AI only");
    }
    delete prefs.localFirst;
    delete prefs.policy;
    if (prefs.gateway === "local") {
      prefs.gateway = "off";
      changes.push("Turned off the phone AI tool gateway");
    }
    for (const p of prefs.providers) {
      if (p?.id && phone.has(p.id) && p.enabled !== false) {
        p.enabled = false;
        changes.push("Turned off " + (p.label || p.id));
      }
      if (moved.length && p?.id === "chatgpt" && !p.enabled) {
        p.enabled = true;
        changes.push("Enabled ChatGPT");
      }
    }
  });

  const actions = moved.map(name => `Moved ${name} from the phone's AI to ChatGPT (smart model choice)`);
  for (const what of [...actions, ...changes]) {
    logAction({ who: "dandroid", by: "DanDroid", what, why: "The phone's own AI was removed in this update.", tools: [], outcome: "done" });
  }
  if (actions.length || changes.length) {
    const items = [...moved, ...changes];
    let body = moved.length ? "Moved to ChatGPT with smart model choice: " : "";
    for (const [i, item] of items.entries()) {
      if (body.length + item.length > 300) {
        body += i ? ` and ${items.length - i} more` : `${items.length} items`;
        break;
      }
      body += (i === 0 ? "" : i < moved.length ? ", " : ". ") + item;
    }
    body += ".";
    if (!isSignedIn("chatgpt")) body += " Sign in to ChatGPT in Settings → AI if you haven't.";
    await notifyUser({ title: moved.length ? "DanDroid now uses ChatGPT" : "Phone AI settings changed", body, priority: "low" });
  }
  migrations.update(m => { m.localAiRemoved = new Date().toISOString(); });
}
