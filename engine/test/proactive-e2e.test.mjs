// Phase 2 end to end on the built engine: Automations API, policy validation, the webhook URL (secret, switch), MEMORY.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeModel, startEngine, useModel } from "./_engine.mjs";

const HOOK = {
  id: "form-ping",
  name: "Tell me when my form posts",
  goal: "When my form posts, tell me",
  trigger: { type: "webhook", match: {} },
  steps: [{ id: "tell", tool: "notifyUser", inputs: { title: "Form: {{trigger.webhook.title}}", body: "From the webhook" } }],
  permissions: { notify: true },
};

test("automations over HTTP: overview, policy, check-ins switch, webhook with secret, MEMORY.md", { timeout: 60000 }, async () => {
  const model = await fakeModel(() => ({ text: "```json\n" + JSON.stringify({ workflow: HOOK }) + "\n```" }));
  const e = await startEngine();
  try {
    await useModel(e, model.url);
    let o = (await e.call("/api/automations")).data;
    assert.equal(o.guardRails.on, false, "off after install");
    assert.equal(o.heartbeat.on, false);
    assert.deepEqual(o.waiting, []);
    assert.equal(o.templates.length, 2);

    assert.equal((await e.call("/api/automations/policy", "PUT", { consent: { send: "auto" } })).status, 400);
    assert.equal((await e.call("/api/automations/policy", "PUT", { dailyActionLimit: 5, consent: { draft: "ask" } })).status, 200);
    o = (await e.call("/api/automations")).data;
    assert.equal(o.guardRails.dailyActionLimit, 5);
    assert.equal(o.guardRails.consent.find((c) => c.kind === "draft").value, "ask");
    assert.equal((await e.call("/api/automations/heartbeat", "POST")).status, 400, "check-ins off → refused");
    assert.equal((await e.call("/api/automations/templates/nope", "POST")).status, 400);

    // A webhook workflow, written once and approved.
    const draft = (await e.call("/api/goals/draft", "POST", { goal: HOOK.goal })).data;
    assert.deepEqual(draft.errors, [], JSON.stringify(draft));
    assert.equal((await e.call(`/api/goals/drafts/${draft.id}/approve`, "POST")).status, 200);
    const hook = (await e.call(`/api/goals/${HOOK.id}/hook`)).data;
    assert.equal(hook.path, `/api/hooks/${HOOK.id}`);
    assert.equal(hook.on, false);
    const post = (secret, body = { title: "Hi" }) => fetch(e.base + hook.path, { method: "POST", headers: { "content-type": "application/json", ...(secret ? { "x-dandroid-hook": secret } : {}) }, body: JSON.stringify(body) });

    assert.equal((await post(hook.secret)).status, 404, "switch off → 404");
    await e.call("/api/features", "PUT", { name: "proactive.codo", on: true });
    assert.equal((await post("")).status, 404, "no secret → 404");
    assert.equal((await post("bad")).status, 404, "wrong secret → 404");
    const ok = await post(hook.secret, { title: "Booking" });
    assert.equal(ok.status, 202);
    await e.until(async () => (await e.call("/api/automations")).data.decisions.some((d) => d.source === "webhook" && d.outcome === "ran"), "webhook run logged");
    const qs = await fetch(`${e.base}${hook.path}?key=${hook.secret}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(qs.status, 202, "?key= works too");

    await e.call("/api/features", "PUT", { name: "proactive.heartbeats", on: true });
    assert.equal((await e.call("/api/automations/heartbeat", "POST")).status, 200);

    const md = await fetch(`${e.base}/api/memory-export.md`, { headers: { authorization: "Bearer t" } });
    assert.match(md.headers.get("content-type"), /text\/markdown/);
    assert.match(await md.text(), /^# MEMORY\.md/m);
    assert.equal((await fetch(`${e.base}/api/memory-export.md`)).status, 401, "needs sign-in");

    await e.call("/api/features/disable-all", "POST");
    assert.equal((await post(hook.secret)).status, 404, "disable-all turns webhooks off");
  } finally {
    await e.stop().catch(() => {});
    model.close();
  }
});
