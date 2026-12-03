// Release gate (scripts/release-gate.mjs) with local git repos and throwaway keys only.
// These are MOCK results: they prove the gate's own checks. GitHub's environment approvals, branch rules and
// secret scoping are configured in the repository and are checked separately (docs/RELEASING.md).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const gate = await import(path.join(root, "scripts/release-gate.mjs"));
const gateCli = path.join(root, "scripts/release-gate.mjs");

const sh = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const gitc = (cwd, msg) => sh(cwd, "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-am", msg);

function keypair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { pem: privateKey.export({ type: "pkcs8", format: "pem" }), pub: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}
function signed(payload, pem) {
  const text = JSON.stringify(payload);
  return JSON.stringify({ payload: text, signature: crypto.sign("sha256", Buffer.from(text), crypto.createPrivateKey(pem)).toString("base64") });
}
const TAP_OK = "TAP version 13\nok 1 - a\nok 2 - b # SKIP needs a phone\n1..2\n# tests 2\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n";

/** A source repo (0.17.15 published from commit B, then two changes and a bump to 0.17.16), a bare channel repo, a bundle. */
function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-test-"));
  const key = keypair();
  const src = path.join(dir, "src");
  fs.mkdirSync(src);
  sh(src, "init", "-q", "-b", "main");
  const ver = (e) => fs.writeFileSync(path.join(src, "version.json"), JSON.stringify({ engine: e, apk: "0.17.4", minApkForEngine: 600 }, null, 2) + "\n");
  ver("0.17.14");
  sh(src, "add", ".");
  gitc(src, "start");
  ver("0.17.15");
  gitc(src, "Improver: Staff Update matching (#41)");
  const publishedSource = sh(src, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(src, "a.txt"), "x");
  sh(src, "add", ".");
  gitc(src, "Direct fix without a PR");
  gitc(src, "Merge pull request #42 from someone/branch");
  ver("0.17.16");
  gitc(src, "Bump engine to 0.17.16 (#43)");

  const channel = path.join(dir, "channel.git");
  sh(dir, "init", "-q", "--bare", channel);
  const work = path.join(dir, "chwork");
  fs.mkdirSync(work);
  sh(work, "init", "-q", "-b", "gate-local");
  const apk = { versionName: "0.17.4", versionCode: 1704, url: "https://example.invalid/DanDroid-0.17.4.apk", sha256: "ab".repeat(32) };
  fs.writeFileSync(path.join(work, "update.json"), signed({ createdAt: "2026-12-01T00:00:00Z", engine: { version: "0.17.15", url: "x", sha256: "cd".repeat(32), size: 1, minApk: 600 }, apk }, key.pem));
  for (const v of ["0.17.13", "0.17.14", "0.17.15"]) fs.writeFileSync(path.join(work, `engine-${v}.zip`), v);
  sh(work, "add", ".");
  gitc(work, "Release 0.17.15");
  sh(work, "push", "-q", channel, "HEAD:refs/heads/updates-gate-test");
  sh(work, "push", "-q", channel, "HEAD:refs/heads/updates"); // read-only stand-in for the live channel (prepare never writes)

  const bundle = path.join(dir, "engine-0.17.16.zip");
  fs.writeFileSync(bundle, crypto.randomBytes(2048));
  return { dir, key, src, channel, bundle, publishedSource, work };
}

const channelRev = (w) => sh(w.dir, "ls-remote", w.channel, "refs/heads/updates-gate-test").split(/\s+/)[0];
const ENV_OK = (name) => ({ name, can_admins_bypass: false, deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }, protection_rules: [{ type: "required_reviewers", prevent_self_review: false, reviewers: [{ type: "User", reviewer: { login: "DanGeo13" } }] }, { type: "branch_policy" }] });
const approve = (env, comment, login = "DanGeo13", state = "approved") => ({ environments: [{ name: env }], state, user: { login }, comment });

function makePreview(w, extra = {}) {
  return gate.prepare({ repoDir: w.src, bundlePath: w.bundle, tapText: TAP_OK, channel: "test", repository: "example/dandroid", remote: w.channel, trustedKeys: [w.key.pub], ...extra });
}
function check(w, preview, over = {}) {
  return gate.checkRelease({
    preview,
    bundlePath: w.bundle,
    repoDir: w.src,
    channel: "test",
    repository: "example/dandroid",
    observedChannelRevision: channelRev(w),
    ref: "refs/heads/main",
    expectedSource: preview.sourceCommit,
    approvals: [approve(gate.SIGNING_ENVIRONMENT, `Looks right. ${preview.approvalCode}`)],
    environment: gate.SIGNING_ENVIRONMENT,
    environmentConfig: ENV_OK(gate.SIGNING_ENVIRONMENT),
    triggeringActor: "DanGeo13",
    ...over,
  });
}

test("release gate: prepare is read-only and shows version, source, every change, tests with skips, SHA-256, destination, channel revision", (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const before = channelRev(w);
  const p = makePreview(w);
  assert.equal(channelRev(w), before, "prepare writes nothing to the channel");
  assert.equal(p.version, "0.17.16");
  assert.equal(p.sourceCommit, sh(w.src, "rev-parse", "HEAD"));
  assert.equal(p.bundle.sha256, crypto.createHash("sha256").update(fs.readFileSync(w.bundle)).digest("hex"));
  assert.equal(p.bundle.sha256.length, 64);
  assert.deepEqual(p.destination, { channel: "test", repository: "example/dandroid", branch: "updates-gate-test", file: "update.json" });
  assert.equal(p.expectedChannelRevision, before);
  assert.equal(p.previous.version, "0.17.15");
  assert.equal(p.previous.sourceCommit, w.publishedSource);
  assert.match(p.previous.basis, /inferred/);
  assert.deepEqual(p.changes.map((c) => [c.subject, c.pr]), [["Direct fix without a PR", null], ["Merge pull request #42 from someone/branch", 42], ["Bump engine to 0.17.16 (#43)", 43]]);
  assert.deepEqual({ ...p.tests, skippedNames: undefined }, { tests: 2, pass: 1, fail: 0, cancelled: 0, skipped: 1, todo: 0, skippedNames: undefined });
  assert.deepEqual(p.tests.skippedNames, ["b (needs a phone)"]);
  assert.match(p.approvalCode, /^gate-[0-9a-f]{16}$/);
  const md = gate.previewMarkdown(p);
  for (const s of [p.bundle.sha256, p.sourceCommit, p.expectedChannelRevision, p.approvalCode, "1 skipped", "(direct commit)", "#42", "updates-gate-test"]) assert.ok(md.includes(s), `preview shows ${s}`);
});

test("release gate: prepare refuses failed tests, a missing summary, a version that isn't newer, an APK change and an untrusted channel", (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  assert.throws(() => makePreview(w, { tapText: TAP_OK.replace("# fail 0", "# fail 1") }), /did not pass/);
  assert.throws(() => makePreview(w, { tapText: "crashed" }), /No test summary/);
  assert.throws(() => makePreview(w, { trustedKeys: [keypair().pub] }), /signature is not valid/);
  fs.writeFileSync(path.join(w.src, "version.json"), JSON.stringify({ engine: "0.17.15", apk: "0.17.4" }));
  gitc(w.src, "not newer");
  const same = path.join(w.dir, "engine-0.17.15.zip");
  fs.writeFileSync(same, "same version");
  assert.throws(() => makePreview(w, { bundlePath: same, channel: "live" }), /not newer/, "live never repeats a version");
  assert.equal(makePreview(w, { bundlePath: same }).version, "0.17.15", "the test channel may repeat a version for acceptance tests");
  fs.writeFileSync(path.join(w.src, "version.json"), JSON.stringify({ engine: "0.17.16", apk: "0.17.5" }));
  gitc(w.src, "apk bump");
  assert.throws(() => makePreview(w), /build it \(unsigned\) and pass --apk/, "an APK bump needs the APK");
});

test("release gate: a plain approve is enough; missing, rejected and mismatched approvals stop before signing", (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const p = makePreview(w);
  const S = gate.SIGNING_ENVIRONMENT;
  const ok = check(w, p);
  assert.equal(ok.ok, true, ok.problems.join("; "));
  assert.equal(ok.approval.label, "single-person approval (not independent review)");
  assert.equal(check(w, p, { triggeringActor: "someone-else" }).approval.label, "independent review");

  const cases = {
    "no approval at all": [{ approvals: [] }, /No approval/],
    "approvals unreadable": [{ approvals: null }, /Can't read this run's approvals/],
    rejected: [{ approvals: [approve(S, p.approvalCode, "DanGeo13", "rejected")] }, /rejected/],
    "approved in a different environment": [{ approvals: [approve("something-else", p.approvalCode)] }, /No approval/],
    "approval for another commit": [{ expectedSource: "f".repeat(40) }, /Source commit changed/],
    "another destination": [{ channel: "live" }, /Destination changed/],
    "manual dispatch from a branch": [{ ref: "refs/heads/feature" }, /only from main/],
  };
  // A plain Approve (no code, empty comment) is enough: approval belongs to this run, whose bundle can't change.
  assert.equal(check(w, p, { approvals: [approve(S, "")] }).ok, true, "plain approve");
  assert.equal(check(w, p, { approvals: [approve(S, undefined)] }).ok, true, "no comment at all");
  for (const [name, [over, re]] of Object.entries(cases)) {
    const r = check(w, p, over);
    assert.equal(r.ok, false, name);
    assert.match(r.problems.join(" | "), re, name);
  }
  // A preview edited after approval (e.g. pointed at another version or destination) no longer matches its code.
  const edited = { ...p, version: "0.17.99" };
  assert.match(check(w, edited).problems.join(" | "), /changed after it was prepared/);
});

test("release gate: a substituted bundle and a moved channel revision stop the release", (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const p = makePreview(w);
  fs.writeFileSync(w.bundle, crypto.randomBytes(2048));
  assert.match(check(w, p).problems.join(" | "), /Bundle changed after preparation/);
  const w2 = world();
  t.after(() => fs.rmSync(w2.dir, { recursive: true, force: true }));
  const p2 = makePreview(w2);
  fs.writeFileSync(path.join(w2.work, "other.txt"), "someone else released");
  sh(w2.work, "add", ".");
  gitc(w2.work, "another release landed");
  sh(w2.work, "push", "-q", w2.channel, "HEAD:refs/heads/updates-gate-test");
  assert.match(check(w2, p2).problems.join(" | "), /Stale/);
});

test("release gate: a missing or unprotected environment fails closed (as far as the gate can see)", (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const p = makePreview(w);
  const S = gate.SIGNING_ENVIRONMENT;
  const noReviewers = { ...ENV_OK(S), protection_rules: [] };
  const anyBranch = { ...ENV_OK(S), deployment_branch_policy: null };
  const bypass = { ...ENV_OK(S), can_admins_bypass: true };
  assert.match(check(w, p, { environmentConfig: { missing: true } }).problems.join(), /Can't confirm/);
  assert.match(check(w, p, { environmentConfig: null }).problems.join(), /Can't confirm/);
  assert.match(check(w, p, { environmentConfig: noReviewers }).problems.join(), /no required reviewer/);
  assert.match(check(w, p, { environmentConfig: anyBranch }).problems.join(), /allows every branch/);
  const b = check(w, p, { environmentConfig: bypass });
  assert.equal(b.ok, true);
  assert.match(b.warnings.join(), /bypass/);
  // An admin-bypassed or auto-created environment leaves no matching approval: still refused.
  assert.equal(check(w, p, { environmentConfig: bypass, approvals: [] }).ok, false);
  // The write step also needs its own protected environment and its own approval.
  const P = gate.PUBLISH_ENVIRONMENT;
  assert.match(check(w, p, { alsoApprovedIn: P, alsoEnvironmentConfig: ENV_OK(P) }).problems.join(), /No approval in "update-channel"/);
  assert.match(check(w, p, { alsoApprovedIn: P, alsoEnvironmentConfig: { unavailable: true }, approvals: [approve(S, p.approvalCode), approve(P, "go")] }).problems.join(), /Can't confirm the "update-channel"/);
  assert.equal(check(w, p, { alsoApprovedIn: P, alsoEnvironmentConfig: ENV_OK(P), approvals: [approve(S, p.approvalCode), approve(P, "go")] }).ok, true);
});

test("release gate: signing refuses a key the phones don't trust; publish refuses a manifest for another bundle", (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const p = makePreview(w);
  assert.throws(() => gate.signManifest({ preview: p, keyPem: keypair().pem, trustedKeyB64: w.key.pub }), /does not match/);
  const other = { ...p, bundle: { ...p.bundle, sha256: "00".repeat(32) } };
  const { manifestText, record } = gate.signManifest({ preview: other, keyPem: w.key.pem, trustedKeyB64: w.key.pub });
  const before = channelRev(w);
  assert.throws(() => gate.publish({ preview: p, bundlePath: w.bundle, manifestText, recordText: JSON.stringify(record), trustedKeyB64: w.key.pub, remote: w.channel }), /not for the approved bundle/);
  assert.equal(channelRev(w), before);
});

test("release gate: the live channel and network remotes can't be written from tests or by hand", (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const clean = { PATH: process.env.PATH };
  assert.throws(() => gate.liveGuard({ remote: w.channel, branch: "updates", env: clean }), /live channel/);
  assert.throws(() => gate.liveGuard({ remote: w.channel, branch: "updates", env: { ...clean, RELEASE_GATE_LIVE: "1" } }), /live channel/, "the flag alone isn't enough");
  assert.throws(() => gate.liveGuard({ remote: w.channel, branch: "updates", env: { RELEASE_GATE_LIVE: "1", GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/feature" } }), /live channel/);
  assert.throws(() => gate.liveGuard({ remote: "https://github.com/example/dandroid.git", branch: "updates-gate-test", env: clean }), /network remote/);
  assert.doesNotThrow(() => gate.liveGuard({ remote: w.channel, branch: "updates-gate-test", env: clean }));
  // The guard runs before anything is fetched: a live preview can't be published from here.
  const p = makePreview(w);
  const live = { ...p, destination: { ...p.destination, channel: "live", branch: "updates" } };
  assert.throws(() => gate.publish({ preview: live, bundlePath: w.bundle, manifestText: "{}", recordText: "{}", trustedKeyB64: w.key.pub, remote: w.channel, env: clean }), /live channel/);
});

test("release gate: rejection writes nothing; a fresh approval of the same unchanged bundle writes exactly it to the test channel", (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const p = makePreview(w);
  const S = gate.SIGNING_ENVIRONMENT;
  const P = gate.PUBLISH_ENVIRONMENT;
  const before = channelRev(w);
  const rejected = check(w, p, { approvals: [approve(S, p.approvalCode, "DanGeo13", "rejected")] });
  assert.equal(rejected.ok, false);
  assert.equal(channelRev(w), before, "rejection writes nothing");

  // Fresh run: same bundle, same channel revision → same approval code; approve it in both environments.
  const p2 = makePreview(w);
  assert.equal(p2.approvalCode, p.approvalCode, "an unchanged bundle keeps its code");
  const approvals = [approve(S, `Approve ${p2.approvalCode}`), approve(P, "write it")];
  const r = check(w, p2, { approvals, alsoApprovedIn: P, alsoEnvironmentConfig: ENV_OK(P) });
  assert.equal(r.ok, true, r.problems.join("; "));
  const { manifestText, record } = gate.signManifest({ preview: p2, keyPem: w.key.pem, trustedKeyB64: w.key.pub, approval: r.approval });
  const next = gate.publish({ preview: p2, bundlePath: w.bundle, manifestText, recordText: JSON.stringify(record), trustedKeyB64: w.key.pub, remote: w.channel, env: { PATH: process.env.PATH } });

  assert.equal(channelRev(w), next);
  assert.equal(sh(w.dir, "--git-dir", w.channel, "rev-parse", `${next}^`), before, "one commit on top of the approved revision");
  const changed = sh(w.dir, "--git-dir", w.channel, "diff", "--name-status", before, next).split("\n").sort();
  assert.deepEqual(changed, ["A\tengine-0.17.16.zip", "A\trelease-record.json", "D\tengine-0.17.13.zip", "M\tupdate.json"]);
  const pubBundle = execFileSync("git", ["--git-dir", w.channel, "show", `${next}:engine-0.17.16.zip`]);
  assert.ok(pubBundle.equals(fs.readFileSync(w.bundle)), "exactly the prepared bundle");
  const payload = gate.verifyManifest(sh(w.dir, "--git-dir", w.channel, "show", `${next}:update.json`), [w.key.pub]);
  assert.equal(payload.engine.sha256, p2.bundle.sha256);
  assert.equal(payload.engine.url, "https://raw.githubusercontent.com/example/dandroid/updates-gate-test/engine-0.17.16.zip");
  assert.equal(payload.apk.versionName, "0.17.4", "keeps offering the current APK");
  const rec = JSON.parse(sh(w.dir, "--git-dir", w.channel, "show", `${next}:release-record.json`));
  assert.equal(rec.approvalCode, p2.approvalCode);
  assert.deepEqual(rec.approval, { by: "DanGeo13", environment: S, code: p2.approvalCode, label: "single-person approval (not independent review)" });
  assert.match(sh(w.dir, "--git-dir", w.channel, "log", "-1", "--format=%s", next), /single-person approval/);

  // Publishing the same approval again is stale: the channel moved.
  assert.throws(() => gate.publish({ preview: p2, bundlePath: w.bundle, manifestText, recordText: JSON.stringify(record), trustedKeyB64: w.key.pub, remote: w.channel, env: { PATH: process.env.PATH } }), /Stale/);
  // The next preview uses the record for its base instead of guessing.
  const p3base = gate.readChannel({ remote: w.channel, branch: "updates-gate-test" });
  assert.equal(p3base.record.sourceCommit, p2.sourceCommit);
});

test("release gate: command line — sign stops with no approval and writes no signed files", (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const p = makePreview(w, { trustedKeys: [] });
  assert.equal(p.version, "0.17.16", "the test channel can be prepared without the trusted key");
  const files = path.join(w.dir, "f");
  fs.mkdirSync(files);
  fs.writeFileSync(path.join(files, "preview.json"), JSON.stringify(p));
  fs.writeFileSync(path.join(files, "approvals.json"), "[]");
  fs.writeFileSync(path.join(files, "env.json"), JSON.stringify(ENV_OK(gate.SIGNING_ENVIRONMENT)));
  fs.writeFileSync(path.join(files, "key.txt"), w.key.pub);
  const run = (approvals) => {
    fs.writeFileSync(path.join(files, "approvals.json"), JSON.stringify(approvals));
    try {
      execFileSync(process.execPath, [gateCli, "sign", "--channel", "test", "--repository", "example/dandroid", "--remote", w.channel, "--repo", w.src, "--preview", path.join(files, "preview.json"), "--bundle", w.bundle, "--approvals", path.join(files, "approvals.json"), "--environment-config", path.join(files, "env.json"), "--trusted-key-file", path.join(files, "key.txt"), "--out", path.join(files, "signed")], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: process.env.PATH, GITHUB_REF: "refs/heads/main", GITHUB_SHA: p.sourceCommit, GITHUB_TRIGGERING_ACTOR: "DanGeo13", GATE_SIGNING_KEY_PEM: w.key.pem },
      });
      return { code: 0 };
    } catch (e) {
      return { code: e.status, out: String(e.stdout) };
    }
  };
  const none = run([]);
  assert.equal(none.code, 1);
  assert.match(none.out, /No approval/);
  assert.equal(fs.existsSync(path.join(files, "signed")), false, "nothing signed");
  assert.equal(run([approve(gate.SIGNING_ENVIRONMENT, p.approvalCode)]).code, 0);
  assert.ok(fs.existsSync(path.join(files, "signed", "update.json")));

  // A test run signs with a temporary key even when a production-like key is present in the job.
  const testPub = fs.readFileSync(path.join(files, "signed", "test-public-key.txt"), "utf8").trim();
  assert.notEqual(testPub, w.key.pub);
  const manifest = fs.readFileSync(path.join(files, "signed", "update.json"), "utf8");
  assert.throws(() => gate.verifyManifest(manifest, [w.key.pub]), /not valid/, "the production-like key was not used");
  assert.equal(gate.verifyManifest(manifest, [testPub]).engine.sha256, p.bundle.sha256);

  // publish (command line): stops without the second approval, then writes once it exists.
  const before = channelRev(w);
  const envFile = path.join(files, "env-pub.json");
  fs.writeFileSync(envFile, JSON.stringify(ENV_OK(gate.PUBLISH_ENVIRONMENT)));
  const pub = (approvals) => {
    fs.writeFileSync(path.join(files, "approvals.json"), JSON.stringify(approvals));
    try {
      const out = execFileSync(process.execPath, [gateCli, "publish", "--channel", "test", "--repository", "example/dandroid", "--remote", w.channel, "--repo", w.src, "--preview", path.join(files, "preview.json"), "--bundle", w.bundle, "--manifest", path.join(files, "signed", "update.json"), "--record", path.join(files, "signed", "release-record.json"), "--approvals", path.join(files, "approvals.json"), "--environment-config", path.join(files, "env.json"), "--publish-environment-config", envFile], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: process.env.PATH, GITHUB_REF: "refs/heads/main", GITHUB_SHA: p.sourceCommit, GITHUB_TRIGGERING_ACTOR: "DanGeo13" },
      });
      return { code: 0, out };
    } catch (e) {
      return { code: e.status, out: String(e.stdout) };
    }
  };
  const noSecond = pub([approve(gate.SIGNING_ENVIRONMENT, p.approvalCode)]);
  assert.equal(noSecond.code, 1);
  assert.match(noSecond.out, /No approval in "update-channel"/);
  assert.equal(channelRev(w), before, "nothing written without the second approval");
  const done = pub([approve(gate.SIGNING_ENVIRONMENT, p.approvalCode), approve(gate.PUBLISH_ENVIRONMENT, "write")]);
  assert.equal(done.code, 0, done.out);
  assert.notEqual(channelRev(w), before);

  // The live channel needs the trusted key: prepare refuses without one.
  assert.throws(() => gate.prepare({ repoDir: w.src, bundlePath: w.bundle, tapText: TAP_OK, channel: "live", repository: "example/dandroid", remote: w.channel, trustedKeys: [] }), /No trusted update key/);
});

test("release gate: the workflow keeps the signing key and write access in separate, approved jobs", () => {
  const wf = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
  const job = (name) => {
    const start = wf.indexOf(`\n  ${name}:\n`);
    assert.ok(start > 0, `job ${name}`);
    const rest = wf.slice(start + 1);
    const end = rest.slice(3).search(/\n  [a-z][\w-]*:\n/);
    return end < 0 ? rest : rest.slice(0, end + 3);
  };
  assert.match(wf, /\non:\n  workflow_dispatch:/);
  assert.doesNotMatch(wf, /\n  (push|pull_request|schedule|workflow_run):/, "manual start only");
  assert.match(wf, /\npermissions: \{\}\n/, "nothing by default");
  assert.doesNotMatch(wf, /^\s+contents: write/m, "no job gets a write GITHUB_TOKEN");
  assert.doesNotMatch(wf, /git push/, "pushes only happen in the checked script");
  const prepare = job("prepare");
  const sign = job("sign");
  const publish = job("publish");
  assert.doesNotMatch(prepare, /secrets\.|environment:/, "prepare has no secrets");
  assert.match(sign, /environment: release-signing/);
  assert.match(sign, /secrets\.MAUSDROID_UPDATE_KEY_PEM/);
  assert.doesNotMatch(sign, /PUBLISHER|create-github-app-token|GATE_PUSH_TOKEN/, "sign can't write");
  assert.match(sign, /secrets\.MAUSDROID_KEYSTORE_B64/, "the app key is only in the approved sign job");
  assert.doesNotMatch(publish, /KEYSTORE/, "publish never sees the app key");
  assert.match(prepare, /MAUSDROID_UNSIGNED: "1"/, "prepare builds the app unsigned");
  assert.doesNotMatch(sign, /gradlew|fetch-native/, "the app isn't rebuilt after approval");
  assert.doesNotMatch(publish, /gradlew|fetch-native/, "the app isn't rebuilt after approval");
  assert.match(publish, /environment: update-channel/);
  assert.match(publish, /needs: \[prepare, sign\]/);
  assert.doesNotMatch(publish, /MAUSDROID_UPDATE_KEY_PEM|SIGNING_KEY/, "publish never sees the signing key");
  assert.doesNotMatch(publish, /package-engine|build\.mjs|npm ci/, "no rebuild after approval");
  assert.doesNotMatch(sign, /package-engine|build\.mjs|npm ci/, "no rebuild after approval");
  for (const j of [prepare, sign, publish]) {
    assert.match(j, /if: github\.ref == 'refs\/heads\/main'/);
    assert.match(j, /persist-credentials: false/);
  }
  assert.ok(publish.indexOf("release-gate.mjs check") < publish.indexOf("create-github-app-token"), "re-check before the publisher credential is created");
});

// ---------- app (APK) releases ----------
const BT = process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, "build-tools") : "/opt/android-sdk/build-tools";
const btVer = fs.existsSync(BT) ? fs.readdirSync(BT).sort().at(-1) : null;
const PLAT = path.join(BT, "..", "platforms");
const platVer = fs.existsSync(PLAT) ? fs.readdirSync(PLAT).filter((d) => fs.existsSync(path.join(PLAT, d, "android.jar"))).sort().at(-1) : null;
const tools =
  btVer && platVer && fs.existsSync(path.join(BT, btVer, "apksigner"))
    ? { apksigner: path.join(BT, btVer, "apksigner"), zipalign: path.join(BT, btVer, "zipalign"), aapt2: path.join(BT, btVer, "aapt2"), androidJar: path.join(PLAT, platVer, "android.jar") }
    : null;
const signTools = tools && { apksigner: tools.apksigner, zipalign: tools.zipalign };

function apkWorld() {
  const w = world();
  fs.writeFileSync(path.join(w.src, "version.json"), JSON.stringify({ engine: "0.17.16", apk: "0.17.5", minApkForEngine: 600 }));
  gitc(w.src, "App 0.17.5 (#44)");
  // A tiny real APK (just a manifest), built with aapt2 when the Android SDK is here.
  const unsigned = path.join(w.dir, "DanDroid-0.17.5.apk");
  if (tools) {
    const man = path.join(w.dir, "AndroidManifest.xml");
    fs.writeFileSync(man, '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="au.mausdroid.gatetest" android:versionCode="1705" android:versionName="0.17.5"><uses-sdk android:minSdkVersion="28"/></manifest>');
    execFileSync(tools.aapt2, ["link", "-o", unsigned, "-I", tools.androidJar, "--manifest", man], { stdio: "ignore" });
  } else fs.writeFileSync(unsigned, crypto.randomBytes(1024));
  return { ...w, unsigned };
}
function keystore(dir, alias = "mausdroid") {
  const ks = path.join(dir, `${alias}.jks`);
  execFileSync("keytool", ["-genkeypair", "-keystore", ks, "-alias", alias, "-keyalg", "RSA", "-keysize", "2048", "-validity", "2", "-dname", `CN=${alias}`, "-storepass", "pass123", "-keypass", "pass123"], { stdio: "ignore" });
  return ks;
}

test("release gate (app): an APK bump is previewed unsigned, bound into the approval code, and must be newer", (t) => {
  const w = apkWorld();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const p = makePreview(w, { apkPath: w.unsigned });
  assert.deepEqual({ ...p.apkCandidate, unsignedSha256: undefined }, { name: "DanDroid-0.17.5.apk", versionName: "0.17.5", versionCode: 1705, unsignedSha256: undefined, size: fs.statSync(w.unsigned).size });
  assert.equal(p.apkCandidate.unsignedSha256, gate.fileSha256(w.unsigned));
  assert.match(gate.previewMarkdown(p), /app 0\.17\.5[\s\S]*new: 0\.17\.5[\s\S]*apk-signing-cert/);
  const other = { ...p, apkCandidate: { ...p.apkCandidate, unsignedSha256: "00".repeat(32) } };
  assert.notEqual(gate.approvalCode(other), p.approvalCode, "a different APK needs a fresh approval");
  // A swapped APK after preparation stops the release.
  fs.appendFileSync(w.unsigned, "tampered");
  assert.match(check(w, p, { apkPath: w.unsigned }).problems.join(" "), /APK changed after preparation/);
  fs.writeFileSync(path.join(w.src, "version.json"), JSON.stringify({ engine: "0.17.16", apk: "0.17.3" }));
  gitc(w.src, "older app");
  assert.throws(() => makePreview(w, { apkPath: w.unsigned }), /not newer than the offered 0\.17\.4/);
});

test("release gate (app): signed after approval with the pinned key only, then published with the manifest", { skip: !tools && "Android build tools not installed" }, (t) => {
  const w = apkWorld();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const p = makePreview(w, { apkPath: w.unsigned });
  const S = gate.SIGNING_ENVIRONMENT;
  const P = gate.PUBLISH_ENVIRONMENT;
  const r = check(w, p, { apkPath: w.unsigned, approvals: [approve(S, "ok"), approve(P, "ok")], alsoApprovedIn: P, alsoEnvironmentConfig: ENV_OK(P) });
  assert.equal(r.ok, true, r.problems.join("; "));
  const ks = keystore(w.dir);
  const out = path.join(w.dir, "signed");
  // The wrong key (not the installed app's) is refused.
  const wrong = keystore(w.dir, "other");
  const pinned = (() => {
    const tmp = path.join(w.dir, "pin");
    const info = gate.signApk({ preview: p, unsignedPath: w.unsigned, outDir: tmp, keystorePath: ks, storePass: "pass123", keyAlias: "mausdroid", ...signTools });
    return info.certSha256;
  })();
  assert.throws(() => gate.signApk({ preview: p, unsignedPath: w.unsigned, outDir: out, keystorePath: wrong, storePass: "pass123", keyAlias: "other", pinnedCertSha256: pinned, ...signTools }), /not the installed app's key/);
  const signedApk = gate.signApk({ preview: p, unsignedPath: w.unsigned, outDir: out, keystorePath: ks, storePass: "pass123", keyAlias: "mausdroid", pinnedCertSha256: pinned, ...signTools });
  assert.equal(signedApk.certSha256, pinned);
  assert.deepEqual(gate.apkCertDigests(tools.apksigner, path.join(out, "DanDroid-0.17.5.apk")), [pinned]);
  assert.throws(() => gate.signManifest({ preview: p, keyPem: w.key.pem, trustedKeyB64: w.key.pub, approval: r.approval }), /sign it first/);
  const { manifestText, record } = gate.signManifest({ preview: p, keyPem: w.key.pem, trustedKeyB64: w.key.pub, approval: r.approval, signedApk });
  const before = channelRev(w);
  const next = gate.publish({ preview: p, bundlePath: w.bundle, signedApkPath: path.join(out, "DanDroid-0.17.5.apk"), manifestText, recordText: JSON.stringify(record), trustedKeyB64: w.key.pub, remote: w.channel, env: { PATH: process.env.PATH } });
  const changed = sh(w.dir, "--git-dir", w.channel, "diff", "--name-status", before, next).split("\n").sort();
  assert.deepEqual(changed, ["A\tDanDroid-0.17.5.apk", "A\tengine-0.17.16.zip", "A\trelease-record.json", "D\tengine-0.17.13.zip", "M\tupdate.json"]);
  const payload = gate.verifyManifest(sh(w.dir, "--git-dir", w.channel, "show", `${next}:update.json`), [w.key.pub]);
  assert.deepEqual(payload.apk, { versionName: "0.17.5", versionCode: 1705, url: "https://raw.githubusercontent.com/example/dandroid/updates-gate-test/DanDroid-0.17.5.apk", sha256: signedApk.sha256 });
  const pubApk = execFileSync("git", ["--git-dir", w.channel, "show", `${next}:DanDroid-0.17.5.apk`]);
  assert.equal(crypto.createHash("sha256").update(pubApk).digest("hex"), signedApk.sha256, "exactly the signed APK");
  assert.match(sh(w.dir, "--git-dir", w.channel, "log", "-1", "--format=%s", next), /Release 0\.17\.16 \+ app 0\.17\.5/);
});

test("release gate (app): an engine-only release can't slip in a different APK", (t) => {
  const w = world();
  t.after(() => fs.rmSync(w.dir, { recursive: true, force: true }));
  const p = makePreview(w);
  assert.equal(p.apkCandidate, null);
  const r = check(w, p, { approvals: [approve(gate.SIGNING_ENVIRONMENT, "ok"), approve(gate.PUBLISH_ENVIRONMENT, "ok")] });
  const { record } = gate.signManifest({ preview: p, keyPem: w.key.pem, trustedKeyB64: w.key.pub, approval: r.approval });
  const sneaky = JSON.parse(JSON.parse(gate.signManifest({ preview: p, keyPem: w.key.pem, trustedKeyB64: w.key.pub, approval: r.approval }).manifestText).payload);
  sneaky.apk = { versionName: "9.9.9", versionCode: 90909, url: "https://example.invalid/x.apk", sha256: "ee".repeat(32) };
  const text = JSON.stringify(sneaky);
  const manifestText = JSON.stringify({ payload: text, signature: crypto.sign("sha256", Buffer.from(text), crypto.createPrivateKey(w.key.pem)).toString("base64") });
  assert.throws(() => gate.publish({ preview: p, bundlePath: w.bundle, manifestText, recordText: JSON.stringify(record), trustedKeyB64: w.key.pub, remote: w.channel, env: { PATH: process.env.PATH } }), /changes the APK, but no APK was approved/);
});
