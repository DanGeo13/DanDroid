// Improver opens and merges its own pull request, only after the phone-style tests pass; the description reports
// what really happened (tests with skips, files, the run, Claude Code's summary). Merging never publishes.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const pr = await import(path.join(root, ".github/scripts/improver-pr-body.mjs"));
const why = await import(path.join(root, ".github/scripts/improver-why.mjs"));
const wf = fs.readFileSync(path.join(root, ".github/workflows/improver.yml"), "utf8");

test("improver PR description: real test counts, skips, failures, files and Claude Code's summary", () => {
  const tap = "ok 1 - a\nok 2 - relay # SKIP no relay running\nnot ok 3 - broken thing\n# tests 3\n# pass 1\n# fail 1\n# skipped 1\n";
  const log = JSON.stringify([{ type: "system" }, { type: "result", subtype: "success", result: "Changed the bottom bar and added a test." }]);
  const b = pr.body({ id: "imp_x", request: "Do the thing", runUrl: "https://example.invalid/run/1", version: "0.17.18", files: ["ui/src/main.tsx", "engine/test/nav.test.mjs"], tap, summary: pr.agentSummary(log) });
  for (const s of ["imp_x", "0.17.18", "3 total: 1 passed, 1 failed, 1 skipped", "`ui/src/main.tsx`", "broken thing", "relay (no relay running)", "Changed the bottom bar and added a test.", "https://example.invalid/run/1", "Do the thing", "nothing reaches the phone until Dan approves a release"]) assert.ok(b.includes(s), s);
  assert.ok(!/All tests passed/.test(b), "no blanket claim");
  assert.match(pr.body({ id: "i", request: "r", runUrl: "", version: "", files: [], tap: "", summary: pr.agentSummary("not json") }), /no test summary found/);
});

test("improver workflow: opens and merges only after the tests, merge can be switched off, Improver can't edit .github", () => {
  const steps = wf.split("\n      - name: ");
  const idx = (n) => steps.findIndex((s) => s.startsWith(n));
  const tests = idx("Build and test like the phone");
  const open = idx("Open the pull request and merge it");
  assert.ok(tests > 0 && open > tests, "merge step comes after the test step");
  const types = idx("Typecheck the engine and the screens");
  assert.ok(types > 0 && types < open, "a typecheck step runs before the pull request is opened");
  assert.match(steps[types], /npx tsc --noEmit -p \.\.\/ui/, "the screens are typechecked with the engine's packages");
  assert.doesNotMatch(wf, /cd \.\.\/ui && npx tsc/, "the instructions don't send the agent to a folder without packages");
  assert.match(steps[tests], /set -o pipefail/, "a failed test run fails the step");
  assert.match(steps[open], /if: steps\.q\.outputs\.asked != 'true'/);
  assert.match(steps[open], /gh pr merge "improve\/\$ID" --squash --delete-branch/);
  assert.match(steps[open], /AUTOMERGE" = "false"/);
  assert.match(wf, /automerge:\n\s+description: [^\n]+\n\s+required: false\n\s+default: "true"/);
  assert.doesNotMatch(wf, /All tests passed/);
  assert.match(wf, /grep -vE '\^\(engine\/src\/\|engine\/test\/\|ui\/src\/\|ui\/public\/\)'/, "the path guard still keeps Improver out of .github and scripts");
  assert.doesNotMatch(wf, /RELEASE_GATE_LIVE|release\.yml|MAUSDROID_UPDATE_KEY/, "Improver can't publish");
});

test("improver: when Claude Code fails, the run says why (only the stop reason, with a plain hint)", () => {
  const log = (result) => JSON.stringify([{ type: "system", subtype: "init" }, { type: "assistant", message: { content: [{ type: "text", text: "secret plan details" }] } }, { type: "result", subtype: "success", is_error: true, result }]);
  assert.deepEqual(why.stopReason(log("Claude AI usage limit reached|1764662400")).kind, "usage-limit");
  assert.equal(why.stopReason(log("API Error: 429 rate_limit_error")).kind, "rate-limit");
  assert.equal(why.stopReason(log("API Error: 529 Overloaded")).kind, "service");
  assert.equal(why.stopReason(log("Invalid API key · Please run /login")).kind, "sign-in");
  assert.equal(why.stopReason(JSON.stringify([{ type: "result", subtype: "error_max_turns", is_error: true }])).kind, "max-turns");
  const r = why.stopReason(log("Claude AI usage limit reached"));
  assert.ok(!r.message.includes("secret plan details"), "only the stop reason, not the conversation");
  assert.deepEqual(why.stopReason("not json"), { message: "", kind: "unknown" });
  const steps = wf.split("\n      - name: ");
  const i = steps.findIndex((x) => x.startsWith("Why Claude Code stopped"));
  assert.ok(i > 0 && steps[i - 1].startsWith("Claude Code makes the change"), "runs right after the agent step");
  assert.match(steps[i], /if: failure\(\) && inputs\.platform == 'claude'/);
});

test("improver: when a check fails, the work is kept on a side branch (never main)", () => {
  const steps = wf.split("\n      - name: ");
  const i = steps.findIndex((x) => x.startsWith("Keep the work for review if a check failed"));
  const open = steps.findIndex((x) => x.startsWith("Open the pull request and merge it"));
  const tests = steps.findIndex((x) => x.startsWith("Build and test like the phone"));
  assert.ok(i > tests && i < open, "after the tests, before the PR step");
  assert.match(steps[i], /if: \(failure\(\) \|\| cancelled\(\)\) && steps\.q\.outputs\.asked != 'true'/, "also when a run is stopped");
  assert.match(steps[tests], /timeout-minutes: 30/, "a hung test can't block the queue");
  assert.match(steps[i], /git push -qf origin "improve\/\$ID-failed"/);
  assert.doesNotMatch(steps[i], /origin main|:main\b|refs\/heads\/main|gh pr (create|merge)/, "never pushes main, never a pull request");
});
