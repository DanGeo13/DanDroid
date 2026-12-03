#!/usr/bin/env node
// DanDroid release gate: the engine bundle, and the app (APK) when version.json's "apk" changes.
//
// One release = three steps, each a separate GitHub Actions job (see .github/workflows/release.yml):
//   prepare  read-only, no secrets: builds nothing itself (the workflow builds + tests first), then records
//            exactly what would ship in release-preview.json: version, source commit, every change since the
//            last published engine, test results (with skips), the bundle's full SHA-256, the destination and
//            the channel revision it expects to replace. Nothing is signed or written to any channel.
//   sign     after approval in the `release-signing` environment: re-checks everything against the preview,
//            requires an approval whose comment carries this preview's approval code, then signs the manifest
//            for that exact bundle. It has the signing key but no write access.
//   publish  after approval in the `update-channel` environment: re-checks again, verifies the signed manifest,
//            and writes only the approved bundle + manifest to the channel with a fast-forward push. It has write
//            access (a dedicated publisher identity) but never the signing key.
//
// Any change to the bundle, source commit, version, destination or channel revision changes or breaks the
// approval code, so a fresh approval is needed. Tests use throwaway keys and local git repos only; the live
// channel (`updates`) can only be written from GitHub Actions on main with RELEASE_GATE_LIVE=1.
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const SIGNING_ENVIRONMENT = "release-signing";
export const PUBLISH_ENVIRONMENT = "update-channel";
export const CHANNELS = { live: "updates", test: "updates-gate-test" };
export const MANIFEST_FILE = "update.json";
export const RECORD_FILE = "release-record.json";
const KEEP_BUNDLES = 3;
const KEEP_APKS = 3;
export const apkName = (v) => `DanDroid-${v}.apk`;
const apkCode = (v) => {
  const [a, b, c] = String(v).split(".").map(Number);
  return a * 10000 + b * 100 + c;
};

// ---------- small helpers ----------

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
export const fileSha256 = (f) => sha256(fs.readFileSync(f));

function git(cwd, args, opts = {}) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, ...opts }).trim();
}

/** Git args that authenticate to a network remote with a token, without putting it in a URL, a file or the log. */
function authArgs(token) {
  if (!token) return [];
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return ["-c", `http.extraheader=AUTHORIZATION: basic ${basic}`];
}

function cmpVersion(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

const isNetworkRemote = (remote) => /^(https?:\/\/|ssh:\/\/|git@)/i.test(remote);

/**
 * Refuses any write that could reach a real channel unless it is the gated GitHub Actions publish job.
 * The live branch needs GitHub Actions + main + RELEASE_GATE_LIVE=1; any network remote needs GitHub Actions.
 */
export function liveGuard({ remote, branch, env = process.env }) {
  if (branch === CHANNELS.live) {
    if (env.RELEASE_GATE_LIVE !== "1" || env.GITHUB_ACTIONS !== "true" || env.GITHUB_REF !== "refs/heads/main")
      throw new Error(`Refusing to write the live channel "${branch}": only the gated publish job on main may do that.`);
  }
  if (isNetworkRemote(remote) && env.GITHUB_ACTIONS !== "true") throw new Error("Refusing to write a network remote outside GitHub Actions. Use a local test channel.");
}

// ---------- reading inputs ----------

/** Reads a node --test TAP report. Throws if there is no summary (a crash or a missing file must not look like a pass). */
export function parseTap(text) {
  const num = (k) => {
    const m = text.match(new RegExp(`^# ${k} (\\d+)\\s*$`, "m"));
    return m ? Number(m[1]) : null;
  };
  const tests = num("tests");
  if (tests === null) throw new Error("No test summary found in the test output.");
  const skippedNames = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*ok \d+ - (.*?)\s+# SKIP\b(.*)$/);
    if (m) skippedNames.push((m[1] + (m[2].trim() ? ` (${m[2].trim()})` : "")).trim());
  }
  return { tests, pass: num("pass") ?? 0, fail: num("fail") ?? 0, cancelled: num("cancelled") ?? 0, skipped: num("skipped") ?? 0, todo: num("todo") ?? 0, skippedNames };
}

function versionAt(repo, commit) {
  try {
    return JSON.parse(git(repo, ["show", `${commit}:version.json`]));
  } catch {
    return null;
  }
}

/** The main commit that bumped version.json's engine to `version` (used when the channel has no release record yet). */
export function bumpCommit(repo, version) {
  const commits = git(repo, ["log", "--format=%H", "--", "version.json"]).split("\n").filter(Boolean);
  for (const c of commits) {
    if (versionAt(repo, c)?.engine !== version) continue;
    if (versionAt(repo, `${c}^`)?.engine !== version) return c;
  }
  return null;
}

/** Every commit in (from, to], direct commits and merges, oldest first, with the PR number when there is one. */
export function listChanges(repo, from, to) {
  const out = git(repo, ["log", "--reverse", "--format=%H%x09%an%x09%s", from ? `${from}..${to}` : to]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, author, ...rest] = l.split("\t");
      const subject = rest.join("\t");
      const m = subject.match(/\(#(\d+)\)\s*$/) || subject.match(/^Merge pull request #(\d+)/);
      return { sha, author, subject, pr: m ? Number(m[1]) : null };
    });
}

/** Current state of a channel: its revision (or null if the branch doesn't exist), manifest and release record. Read-only. */
export function readChannel({ remote, branch, token }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gate-read-"));
  try {
    git(tmp, ["init", "-q"]);
    try {
      git(tmp, [...authArgs(token), "fetch", "-q", "--depth=1", remote, `refs/heads/${branch}`]);
    } catch {
      return { revision: null };
    }
    const revision = git(tmp, ["rev-parse", "FETCH_HEAD"]);
    const read = (f) => {
      try {
        return git(tmp, ["show", `FETCH_HEAD:${f}`]);
      } catch {
        return null;
      }
    };
    const manifestText = read(MANIFEST_FILE);
    const recordText = read(RECORD_FILE);
    return { revision, manifestText, record: recordText ? JSON.parse(recordText) : null };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function remoteRevision({ remote, branch, token }) {
  const out = git(process.cwd(), [...authArgs(token), "ls-remote", remote, `refs/heads/${branch}`]);
  return out ? out.split(/\s+/)[0] : null;
}

/** Verifies a signed manifest against base64 SPKI public keys; returns the payload object or throws. */
export function verifyManifest(manifestText, trustedKeysB64) {
  const doc = JSON.parse(manifestText);
  const ok = trustedKeysB64.some((k) => {
    try {
      const key = crypto.createPublicKey({ key: Buffer.from(k.trim(), "base64"), format: "der", type: "spki" });
      return crypto.verify("sha256", Buffer.from(doc.payload), key, Buffer.from(doc.signature, "base64"));
    } catch {
      return false;
    }
  });
  if (!ok) throw new Error("The manifest signature is not valid for the trusted update key.");
  return JSON.parse(doc.payload);
}

// ---------- prepare ----------

export function destinationFor({ channel, repository }) {
  const branch = CHANNELS[channel];
  if (!branch) throw new Error(`Unknown channel "${channel}" (use live or test).`);
  return { channel, repository, branch, file: MANIFEST_FILE };
}

/** The approval code binds an approval to everything that matters: change any of these and the code changes. */
export function approvalCode(preview) {
  const core = {
    version: preview.version,
    sourceCommit: preview.sourceCommit,
    bundle: { name: preview.bundle.name, sha256: preview.bundle.sha256, size: preview.bundle.size },
    destination: preview.destination,
    expectedChannelRevision: preview.expectedChannelRevision,
  };
  if (preview.apkCandidate) core.apk = preview.apkCandidate;
  return `gate-${sha256(JSON.stringify(core)).slice(0, 16)}`;
}

/**
 * Builds the release preview. Reads the source repo, the bundle, the test report and the channel; writes nothing
 * anywhere except the returned object. Refuses (throws) when the release must not go ahead.
 */
export function prepare({ repoDir, bundlePath, apkPath, tapText, channel, repository, remote, trustedKeys, token, run = {} }) {
  const sourceCommit = git(repoDir, ["rev-parse", "HEAD"]);
  const v = versionAt(repoDir, sourceCommit);
  if (!v?.engine) throw new Error("version.json has no engine version.");
  const tests = parseTap(tapText);
  if (tests.tests === 0) throw new Error("No tests ran.");
  if (tests.fail > 0 || tests.cancelled > 0) throw new Error(`Tests did not pass (${tests.fail} failed, ${tests.cancelled} cancelled).`);

  const destination = destinationFor({ channel, repository });
  if (channel !== "test" && !trustedKeys?.length) throw new Error("No trusted update key given for the live channel.");
  const ch = readChannel({ remote, branch: destination.branch, token });
  if (!ch.revision) throw new Error(`The channel branch "${destination.branch}" doesn't exist.`);
  if (!ch.manifestText) throw new Error(`The channel has no ${MANIFEST_FILE}.`);
  // The live channel must carry a manifest signed with the trusted key. The test channel is signed with a temporary
  // key made inside each test run, so its old manifest can't be checked (phones never read that branch).
  let current;
  if (trustedKeys?.length) current = verifyManifest(ch.manifestText, trustedKeys);
  else if (channel === "test") current = JSON.parse(JSON.parse(ch.manifestText).payload);
  else throw new Error("No trusted update key given for the live channel.");
  const currentVersion = current.engine?.version;
  // Live only: never re-release or go backwards. The test channel may repeat a version (acceptance tests).
  if (channel === "live" && currentVersion && cmpVersion(v.engine, currentVersion) <= 0) throw new Error(`Engine ${v.engine} is not newer than the published ${currentVersion}. Bump version.json first.`);
  // App (APK) release: version.json asks for a different APK than the channel offers. The APK here is UNSIGNED;
  // it is signed only in the approved sign job, and the approval covers this exact unsigned file.
  let apkCandidate = null;
  const offered = current.apk?.versionName ?? null;
  if ((v.apk ?? null) !== offered) {
    if (!v.apk) throw new Error("version.json has no apk version, but the channel offers one.");
    if (offered && cmpVersion(v.apk, offered) <= 0) throw new Error(`APK ${v.apk} is not newer than the offered ${offered}. Bump version.json's apk.`);
    if (!apkPath || !fs.existsSync(apkPath)) throw new Error(`version.json asks for APK ${v.apk}: build it (unsigned) and pass --apk.`);
    apkCandidate = { name: apkName(v.apk), versionName: v.apk, versionCode: apkCode(v.apk), unsignedSha256: fileSha256(apkPath), size: fs.statSync(apkPath).size };
  }

  const name = `engine-${v.engine}.zip`;
  if (path.basename(bundlePath) !== name) throw new Error(`The bundle should be called ${name}.`);
  const bundle = { name, sha256: fileSha256(bundlePath), size: fs.statSync(bundlePath).size };

  let previousSource = ch.record?.sourceCommit ?? null;
  let previousSourceBasis = previousSource ? "channel release record" : null;
  if (!previousSource && currentVersion) {
    previousSource = bumpCommit(repoDir, currentVersion);
    previousSourceBasis = previousSource ? `inferred: the commit that set version.json to ${currentVersion}` : "unknown";
  }
  if (previousSource) {
    try {
      git(repoDir, ["merge-base", "--is-ancestor", previousSource, sourceCommit]);
    } catch {
      throw new Error(`The last published source ${previousSource.slice(0, 7)} is not an ancestor of ${sourceCommit.slice(0, 7)}.`);
    }
  }
  const changes = listChanges(repoDir, previousSource, sourceCommit);

  const preview = {
    gate: 1,
    version: v.engine,
    apk: v.apk ?? null,
    minApk: v.minApkForEngine ?? 0,
    sourceCommit,
    previous: { version: currentVersion ?? null, sourceCommit: previousSource, basis: previousSourceBasis, apk: current.apk ?? null },
    changes,
    tests,
    bundle,
    apkCandidate,
    destination,
    expectedChannelRevision: ch.revision,
    preparedAt: new Date().toISOString(),
    run,
  };
  preview.approvalCode = approvalCode(preview);
  return preview;
}

export function previewMarkdown(p) {
  const L = [];
  L.push(`## Release preview: engine ${p.version}${p.apkCandidate ? ` + app ${p.apkCandidate.versionName}` : ""} (${p.destination.channel} channel)`);
  L.push("");
  L.push(`**Approve only if everything below is what you expect.** Tap Review deployments → release-signing → Approve, then update-channel → Approve. (Reference: \`${p.approvalCode}\`)`);
  L.push("");
  L.push("| | |", "|---|---|");
  L.push(`| Version | ${p.version} (published now: ${p.previous.version ?? "none"}) |`);
  L.push(`| Source commit | \`${p.sourceCommit}\` |`);
  L.push(`| Bundle | \`${p.bundle.name}\`, ${p.bundle.size} bytes |`);
  L.push(`| Bundle SHA-256 | \`${p.bundle.sha256}\` |`);
  L.push(`| Destination | ${p.destination.repository}, branch \`${p.destination.branch}\`, file \`${p.destination.file}\` |`);
  L.push(`| Expected channel revision | \`${p.expectedChannelRevision}\` |`);
  if (p.apkCandidate) {
    L.push(`| App (APK) | **new: ${p.apkCandidate.versionName}** (offered now: ${p.previous.apk?.versionName ?? "none"}). You install it from the phone notification. |`);
    L.push(`| APK before signing | \`${p.apkCandidate.name}\`, ${p.apkCandidate.size} bytes, SHA-256 \`${p.apkCandidate.unsignedSha256}\` |`);
    L.push("| APK signing | Only after you approve, with the same app key as the installed app (certificate pinned in `android/apk-signing-cert.sha256`) |");
  } else L.push(`| APK offered | ${p.previous.apk?.versionName ?? "none"} (unchanged) |`);
  L.push(`| Tests | ${p.tests.tests} total: ${p.tests.pass} passed, ${p.tests.fail} failed, ${p.tests.skipped} skipped, ${p.tests.cancelled} cancelled, ${p.tests.todo} todo |`);
  L.push("");
  if (p.tests.skippedNames.length) L.push("Skipped tests:", ...p.tests.skippedNames.map((n) => `- ${n}`), "");
  L.push(`### Changes since ${p.previous.version ?? "the start"} (${p.changes.length} commits; base: ${p.previous.basis ?? "none"})`, "");
  for (const c of p.changes) L.push(`- \`${c.sha.slice(0, 7)}\` ${c.pr ? `#${c.pr} ` : "(direct commit) "}${c.subject.replace(/\|/g, "\\|")}`);
  L.push("");
  L.push("Nothing has been signed or published. If the bundle, source, destination or channel revision changes, this approval code stops working and the release must be prepared again.");
  return L.join("\n");
}

// ---------- checks before signing and before writing ----------

/**
 * Checks a prepared release against what is actually there now, and that the right approval exists.
 * Returns { ok, problems, warnings, approval }. Never throws for a failed check: every problem is listed.
 */
export function checkRelease({ preview, bundlePath, apkPath, repoDir, channel, repository, observedChannelRevision, ref, expectedSource, approvals, environment, environmentConfig, triggeringActor, alsoApprovedIn, alsoEnvironmentConfig }) {
  const problems = [];
  const warnings = [];
  if (ref !== "refs/heads/main") problems.push(`Runs only from main (this run is on ${ref || "an unknown ref"}).`);
  if (!preview || preview.gate !== 1) return { ok: false, problems: [...problems, "No valid release preview."], warnings, approval: null };

  if (preview.approvalCode !== approvalCode(preview)) problems.push("The preview was changed after it was prepared (its approval code doesn't match its contents).");
  if (expectedSource && preview.sourceCommit !== expectedSource) problems.push(`Source commit changed: prepared ${preview.sourceCommit.slice(0, 7)}, this run is ${expectedSource.slice(0, 7)}.`);
  if (repoDir) {
    const v = versionAt(repoDir, preview.sourceCommit);
    if (!v) problems.push("The prepared source commit is not available.");
    else if (v.engine !== preview.version) problems.push(`Version changed: preview says ${preview.version}, version.json at the source says ${v.engine}.`);
  }
  let expectedDest = null;
  try {
    expectedDest = destinationFor({ channel, repository });
  } catch (e) {
    problems.push(e.message);
  }
  if (expectedDest && JSON.stringify(expectedDest) !== JSON.stringify(preview.destination)) problems.push(`Destination changed: approved ${JSON.stringify(preview.destination)}, this run targets ${JSON.stringify(expectedDest)}.`);

  if (!bundlePath || !fs.existsSync(bundlePath)) problems.push("The prepared bundle is missing.");
  else {
    if (path.basename(bundlePath) !== preview.bundle.name) problems.push(`Bundle name changed: ${path.basename(bundlePath)} is not ${preview.bundle.name}.`);
    const actual = fileSha256(bundlePath);
    if (actual !== preview.bundle.sha256) problems.push(`Bundle changed after preparation: SHA-256 is ${actual}, approved ${preview.bundle.sha256}.`);
    if (fs.statSync(bundlePath).size !== preview.bundle.size) problems.push("Bundle size changed after preparation.");
  }

  if (preview.apkCandidate) {
    if (!apkPath || !fs.existsSync(apkPath)) problems.push("The prepared APK is missing.");
    else if (fileSha256(apkPath) !== preview.apkCandidate.unsignedSha256) problems.push(`APK changed after preparation: approved ${preview.apkCandidate.unsignedSha256}.`);
  }

  if (observedChannelRevision !== preview.expectedChannelRevision)
    problems.push(`Stale: the channel is now at ${observedChannelRevision ?? "nothing"}, the preview expected ${preview.expectedChannelRevision}. Prepare again.`);

  // The environments must really be protected. Missing or unreadable config fails closed.
  checkEnvironment(environment, environmentConfig, problems, warnings);
  if (alsoApprovedIn) checkEnvironment(alsoApprovedIn, alsoEnvironmentConfig, problems, warnings);

  // The approval itself: an approved review for this environment whose comment carries this preview's code.
  const list = Array.isArray(approvals) ? approvals : null;
  let approval = null;
  if (!list) problems.push("Can't read this run's approvals; refusing to continue.");
  else {
    const forEnv = list.filter((a) => (a.environments ?? []).some((e) => e?.name === environment));
    if (forEnv.some((a) => a.state === "rejected")) problems.push(`The release was rejected in "${environment}".`);
    // Approval belongs to this run, and this run's bundle can't change after the preview (its SHA-256 is re-checked
    // before signing and before publishing), so a plain Approve is enough: no code has to be typed.
    const matching = forEnv.filter((a) => a.state === "approved");
    if (!matching.length) problems.push(`No approval in "${environment}".`);
    else {
      const by = matching[0].user?.login ?? "unknown";
      approval = {
        by,
        environment,
        code: preview.approvalCode,
        label: triggeringActor && by.toLowerCase() === String(triggeringActor).toLowerCase() ? "single-person approval (not independent review)" : "independent review",
      };
    }
    if (alsoApprovedIn) {
      const second = list.filter((a) => a.state === "approved" && (a.environments ?? []).some((e) => e?.name === alsoApprovedIn));
      if (list.some((a) => a.state === "rejected" && (a.environments ?? []).some((e) => e?.name === alsoApprovedIn))) problems.push(`The write was rejected in "${alsoApprovedIn}".`);
      else if (!second.length) problems.push(`No approval in "${alsoApprovedIn}".`);
    }
  }
  return { ok: problems.length === 0, problems, warnings, approval };
}

/** An environment counts as protected only with a required reviewer and a branch restriction. */
export function checkEnvironment(name, cfg, problems, warnings) {
  if (!cfg || cfg.missing || cfg.unavailable) return void problems.push(`Can't confirm the "${name}" environment's protection rules (missing or unreadable).`);
  if (cfg.name && cfg.name !== name) problems.push(`Environment config is for "${cfg.name}", expected "${name}".`);
  const reviewers = (cfg.protection_rules ?? []).find((r) => r.type === "required_reviewers");
  if (!reviewers || !(reviewers.reviewers?.length > 0)) problems.push(`The "${name}" environment has no required reviewer.`);
  if (!cfg.deployment_branch_policy) problems.push(`The "${name}" environment allows every branch; restrict it to main.`);
  if (cfg.can_admins_bypass) warnings.push(`Administrators can bypass "${name}". A bypassed run still can't sign or publish here (it has no approval), but turn the bypass off.`);
  if (reviewers && !reviewers.prevent_self_review) warnings.push(`"${name}" lets the person who started the run approve it (single-person approval, not independent review).`);
}

// ---------- sign ----------

/** Signs the manifest for the prepared bundle. Refuses a key the phones don't trust. Writes nothing. */
/** A temporary key for the test channel only: generated in the job, never stored, never trusted by phones. */
export function temporaryTestKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { pem: privateKey.export({ type: "pkcs8", format: "pem" }), pub: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}

export function signManifest({ preview, keyPem, trustedKeyB64, approval, signedApk, run = {}, createdAt = new Date().toISOString() }) {
  const key = crypto.createPrivateKey(keyPem);
  const pub = crypto.createPublicKey(key).export({ format: "der", type: "spki" });
  if (!pub.equals(Buffer.from(trustedKeyB64.trim(), "base64"))) throw new Error("The signing key does not match the key trusted for this channel.");
  const raw = `https://raw.githubusercontent.com/${preview.destination.repository}/${preview.destination.branch}`;
  const payload = { createdAt, engine: { version: preview.version, url: `${raw}/${preview.bundle.name}`, sha256: preview.bundle.sha256, size: preview.bundle.size, minApk: preview.minApk } };
  if (preview.apkCandidate) {
    if (!signedApk?.sha256) throw new Error("This release includes an APK: sign it first (sign-apk).");
    if (signedApk.unsignedSha256 !== preview.apkCandidate.unsignedSha256) throw new Error("The signed APK wasn't made from the approved APK.");
    payload.apk = { versionName: preview.apkCandidate.versionName, versionCode: preview.apkCandidate.versionCode, url: `${raw}/${preview.apkCandidate.name}`, sha256: signedApk.sha256 };
  } else if (preview.previous.apk) payload.apk = preview.previous.apk;
  const text = JSON.stringify(payload);
  const signature = crypto.sign("sha256", Buffer.from(text), key).toString("base64");
  const manifestText = JSON.stringify({ payload: text, signature }, null, 1);
  const record = {
    gate: 1,
    version: preview.version,
    sourceCommit: preview.sourceCommit,
    bundle: preview.bundle,
    apk: preview.apkCandidate ? { ...preview.apkCandidate, sha256: signedApk.sha256, size: signedApk.size, certSha256: signedApk.certSha256 } : null,
    destination: preview.destination,
    previousChannelRevision: preview.expectedChannelRevision,
    previous: { version: preview.previous.version, sourceCommit: preview.previous.sourceCommit },
    approvalCode: preview.approvalCode,
    approval,
    tests: { ...preview.tests, skippedNames: undefined },
    changes: preview.changes.length,
    preparedAt: preview.preparedAt,
    signedAt: createdAt,
    manifestSha256: sha256(Buffer.from(manifestText)),
    run,
  };
  return { manifestText, record };
}

/** SHA-256 digests of an APK's signing certificates (apksigner verify --print-certs). */
export function apkCertDigests(apksigner, apkPath) {
  const out = execFileSync(apksigner, ["verify", "--min-sdk-version", "28", "--print-certs", apkPath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  // Older apksigner: "Signer #1 certificate SHA-256 digest: …"; newer (37+): "V3.0 Signer: certificate SHA-256 digest: …"
  // (one line per signature scheme, so the same certificate can repeat).
  const found = [...out.matchAll(/^(?:V[\d.]+ )?Signer(?: #\d+)?:? certificate SHA-256 digest: ([0-9a-f]{64})\s*$/gm)].map((m) => m[1]);
  if (!found.length) throw new Error("Couldn't read the APK's signing certificate (apksigner's output wasn't understood), so it isn't trusted.");
  return [...new Set(found)].sort();
}

/**
 * Signs the approved unsigned APK with the app keystore, then checks the result is signed by exactly the pinned
 * certificate (the installed app's), so Android installs it over the current app. Returns what the manifest needs.
 */
export function signApk({ preview, unsignedPath, outDir, keystorePath, storePass, keyAlias, keyPass, apksigner, zipalign, pinnedCertSha256 }) {
  const c = preview.apkCandidate;
  if (!c) throw new Error("This release has no APK.");
  if (fileSha256(unsignedPath) !== c.unsignedSha256) throw new Error("APK changed after approval.");
  fs.mkdirSync(outDir, { recursive: true });
  const aligned = path.join(outDir, `.aligned-${c.name}`);
  const out = path.join(outDir, c.name);
  execFileSync(zipalign, ["-f", "-p", "4", unsignedPath, aligned], { stdio: ["ignore", "pipe", "pipe"] });
  // Passwords go through environment variables, never the command line.
  execFileSync(apksigner, ["sign", "--min-sdk-version", "28", "--ks", keystorePath, "--ks-key-alias", keyAlias, "--ks-pass", "env:GATE_KS_PASS", "--key-pass", "env:GATE_KEY_PASS", "--out", out, aligned], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GATE_KS_PASS: storePass, GATE_KEY_PASS: keyPass ?? storePass },
  });
  fs.rmSync(aligned, { force: true });
  const certs = apkCertDigests(apksigner, out);
  if (pinnedCertSha256 && (certs.length !== 1 || certs[0] !== pinnedCertSha256.trim().toLowerCase()))
    throw new Error(`The APK was signed by ${certs.join(", ") || "nothing"}, not the installed app's key ${pinnedCertSha256.trim()}. Android would refuse it; check the keystore secrets.`);
  return { name: c.name, unsignedSha256: c.unsignedSha256, sha256: fileSha256(out), size: fs.statSync(out).size, certSha256: certs[0] };
}

// ---------- publish ----------

/**
 * Writes exactly the approved bundle, its signed manifest and the release record to the channel, as one commit on top
 * of the expected revision, with a fast-forward push (it fails if anything landed in between). Returns the new revision.
 */
export function publish({ preview, bundlePath, signedApkPath, manifestText, recordText, trustedKeyB64, remote, token, env = process.env }) {
  const branch = preview.destination.branch;
  liveGuard({ remote, branch, env });
  const payload = verifyManifest(manifestText, [trustedKeyB64]);
  if (payload.engine?.sha256 !== preview.bundle.sha256 || payload.engine?.version !== preview.version || payload.engine?.size !== preview.bundle.size || !String(payload.engine?.url).endsWith(`/${branch}/${preview.bundle.name}`))
    throw new Error("The signed manifest is not for the approved bundle and destination.");
  if (fileSha256(bundlePath) !== preview.bundle.sha256) throw new Error("Bundle changed after approval.");
  if (preview.apkCandidate) {
    const c = preview.apkCandidate;
    if (!signedApkPath || !fs.existsSync(signedApkPath)) throw new Error("The signed APK is missing.");
    if (payload.apk?.versionName !== c.versionName || payload.apk?.sha256 !== fileSha256(signedApkPath) || !String(payload.apk?.url).endsWith(`/${branch}/${c.name}`))
      throw new Error("The signed manifest is not for this APK.");
  } else if (JSON.stringify(payload.apk ?? null) !== JSON.stringify(preview.previous.apk ?? null)) throw new Error("The signed manifest changes the APK, but no APK was approved.");
  const record = JSON.parse(recordText);
  if (record.approvalCode !== preview.approvalCode || record.manifestSha256 !== sha256(Buffer.from(manifestText))) throw new Error("The release record doesn't match this preview and manifest.");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gate-pub-"));
  try {
    git(tmp, ["init", "-q"]);
    git(tmp, [...authArgs(token), "fetch", "-q", "--depth=1", remote, `refs/heads/${branch}`]);
    const head = git(tmp, ["rev-parse", "FETCH_HEAD"]);
    if (head !== preview.expectedChannelRevision) throw new Error(`Stale: the channel is now at ${head}, approved against ${preview.expectedChannelRevision}. Prepare again.`);
    git(tmp, ["checkout", "-q", "-B", "gate-publish", "FETCH_HEAD"]);
    fs.copyFileSync(bundlePath, path.join(tmp, preview.bundle.name));
    fs.writeFileSync(path.join(tmp, MANIFEST_FILE), manifestText);
    fs.writeFileSync(path.join(tmp, RECORD_FILE), JSON.stringify(record, null, 1) + "\n");
    const bundles = fs
      .readdirSync(tmp)
      .filter((f) => /^engine-\d+\.\d+\.\d+\.zip$/.test(f))
      .sort((a, b) => cmpVersion(b.slice(7, -4), a.slice(7, -4)));
    for (const old of bundles.slice(KEEP_BUNDLES)) git(tmp, ["rm", "-q", "--ignore-unmatch", old]);
    const added = [preview.bundle.name, MANIFEST_FILE, RECORD_FILE];
    if (preview.apkCandidate) {
      fs.copyFileSync(signedApkPath, path.join(tmp, preview.apkCandidate.name));
      added.push(preview.apkCandidate.name);
      const apks = fs
        .readdirSync(tmp)
        .filter((f) => /^DanDroid-\d+\.\d+\.\d+\.apk$/.test(f))
        .sort((a, b) => cmpVersion(b.slice(9, -4), a.slice(9, -4)));
      for (const old of apks.slice(KEEP_APKS)) git(tmp, ["rm", "-q", "--ignore-unmatch", old]);
    }
    git(tmp, ["add", ...added]);
    git(tmp, ["-c", "user.name=dandroid-publisher", "-c", "user.email=actions@users.noreply.github.com", "commit", "-q", "-m", `Release ${preview.version}${preview.apkCandidate ? ` + app ${preview.apkCandidate.versionName}` : ""} (gated: ${preview.approvalCode}, ${record.approval?.label ?? "approval"} by ${record.approval?.by ?? "unknown"})`]);
    const next = git(tmp, ["rev-parse", "HEAD"]);
    // Plain push (never --force): the remote only accepts it if the channel is still at the approved revision.
    git(tmp, [...authArgs(token), "push", "-q", remote, `HEAD:refs/heads/${branch}`]);
    return next;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- command line (used by the workflow) ----------

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) o[argv[i].slice(2)] = argv[i + 1]?.startsWith("--") || argv[i + 1] === undefined ? "true" : argv[++i];
  return o;
}
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};
const runInfo = (env) => ({ id: env.GITHUB_RUN_ID ?? null, attempt: env.GITHUB_RUN_ATTEMPT ?? null, triggeredBy: env.GITHUB_TRIGGERING_ACTOR ?? null, workflowRef: env.GITHUB_WORKFLOW_REF ?? null });
const trustedFrom = (o) => (o["trusted-key-file"] ? fs.readFileSync(o["trusted-key-file"], "utf8").trim() : (process.env.GATE_TRUSTED_KEY ?? "").trim());

function report(r) {
  for (const w of r.warnings) console.log(`::warning::${w}`);
  for (const p of r.problems) console.log(`::error::${p}`);
  if (!r.ok) {
    console.log("Stopped: nothing was signed or written. Start a new run to try again.");
    process.exit(1);
  }
  console.log(`Checks passed. Approved by ${r.approval.by} in ${r.approval.environment} (${r.approval.label}).`);
}

function checkFromCli(o, preview, extra = {}) {
  const env = process.env;
  const token = env.GATE_READ_TOKEN || undefined;
  return checkRelease({
    preview,
    bundlePath: o.bundle,
    apkPath: o.apk,
    repoDir: o.repo ?? ".",
    channel: o.channel,
    repository: o.repository ?? env.GITHUB_REPOSITORY,
    observedChannelRevision: remoteRevision({ remote: o.remote, branch: preview?.destination?.branch ?? CHANNELS[o.channel], token }),
    ref: env.GITHUB_REF,
    expectedSource: env.GITHUB_SHA,
    approvals: readJson(o.approvals),
    environment: SIGNING_ENVIRONMENT,
    environmentConfig: readJson(o["environment-config"]),
    triggeringActor: env.GITHUB_TRIGGERING_ACTOR,
    ...extra,
  });
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const o = args(rest);
  const env = process.env;
  if (cmd === "apk-needed") {
    // Read-only: does version.json ask for a different APK than the channel offers? Prints true/false.
    const v = JSON.parse(fs.readFileSync(path.join(o.repo ?? ".", "version.json"), "utf8"));
    const ch = readChannel({ remote: o.remote, branch: CHANNELS[o.channel], token: env.GATE_READ_TOKEN || undefined });
    const offered = ch.manifestText ? (JSON.parse(JSON.parse(ch.manifestText).payload).apk?.versionName ?? null) : null;
    const needed = (v.apk ?? null) !== offered;
    console.log(needed ? "true" : "false");
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `needed=${needed}\napk=${v.apk ?? ""}\n`);
  } else if (cmd === "sign-apk") {
    // After approval: re-check, then sign the approved APK with the app key. Live uses the real keystore and the
    // pinned certificate; test runs make a throwaway keystore (phones never read the test channel).
    const preview = readJson(o.preview);
    report(checkFromCli(o, preview));
    if (!preview.apkCandidate) return console.log("No APK in this release.");
    let ks = env.GATE_KEYSTORE_FILE;
    let pass = env.GATE_KEYSTORE_PASSWORD;
    let alias = env.GATE_KEY_ALIAS || "mausdroid";
    let pin = o["pinned-cert-file"] ? fs.readFileSync(o["pinned-cert-file"], "utf8").trim() : "";
    if (o.channel === "test") {
      ks = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gate-ks-")), "test.jks");
      pass = crypto.randomBytes(18).toString("hex");
      alias = "gate-test";
      execFileSync("keytool", ["-genkeypair", "-keystore", ks, "-alias", alias, "-keyalg", "RSA", "-keysize", "2048", "-validity", "2", "-dname", "CN=DanDroid gate test", "-storepass:env", "GATE_KS_PASS", "-keypass:env", "GATE_KS_PASS"], { stdio: ["ignore", "pipe", "pipe"], env: { ...env, GATE_KS_PASS: pass } });
      pin = "";
    } else if (!ks || !pass || !fs.existsSync(ks)) throw new Error("No app signing key in this job: add MAUSDROID_KEYSTORE_B64 and MAUSDROID_KEYSTORE_PASSWORD as secrets of the release-signing environment.");
    else if (!pin) throw new Error("No pinned app certificate (android/apk-signing-cert.sha256).");
    const info = signApk({ preview, unsignedPath: o.apk, outDir: o.out, keystorePath: ks, storePass: pass, keyAlias: alias, keyPass: env.GATE_KEY_PASSWORD || pass, apksigner: o.apksigner, zipalign: o.zipalign, pinnedCertSha256: pin });
    fs.writeFileSync(path.join(o.out, "signed-apk.json"), JSON.stringify(info, null, 1) + "\n");
    console.log(`Signed ${info.name}: SHA-256 ${info.sha256}, certificate ${info.certSha256}.`);
  } else if (cmd === "prepare") {
    const keys = [trustedFrom(o), ...(o["also-trust-key-file"] ? [fs.readFileSync(o["also-trust-key-file"], "utf8").trim()] : [])].filter(Boolean);
    const preview = prepare({ repoDir: o.repo ?? ".", bundlePath: o.bundle, apkPath: o.apk && fs.existsSync(o.apk) ? o.apk : undefined, tapText: fs.readFileSync(o.tests, "utf8"), channel: o.channel, repository: o.repository ?? env.GITHUB_REPOSITORY, remote: o.remote, trustedKeys: keys, token: env.GATE_READ_TOKEN || undefined, run: runInfo(env) });
    fs.mkdirSync(o.out, { recursive: true });
    fs.writeFileSync(path.join(o.out, "release-preview.json"), JSON.stringify(preview, null, 1) + "\n");
    fs.writeFileSync(path.join(o.out, "release-preview.md"), previewMarkdown(preview) + "\n");
    console.log(previewMarkdown(preview));
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `approval_code=${preview.approvalCode}\nsha256=${preview.bundle.sha256}\n`);
  } else if (cmd === "sign") {
    const preview = readJson(o.preview);
    const r = checkFromCli(o, preview);
    report(r);
    let keyPem = env.GATE_SIGNING_KEY_PEM;
    let trusted = trustedFrom(o);
    fs.mkdirSync(o.out, { recursive: true });
    if (o.channel === "test") {
      // Test runs never use the production key, even if it is present.
      if (preview.destination.branch !== CHANNELS.test) throw new Error("A test run can only sign for the test channel.");
      const t = temporaryTestKey();
      keyPem = t.pem;
      trusted = t.pub;
      fs.writeFileSync(path.join(o.out, "test-public-key.txt"), t.pub + "\n");
    }
    if (!keyPem) throw new Error("No signing key in this job.");
    if (!trusted) throw new Error("No trusted key to check the signing key against.");
    const signedApk = preview.apkCandidate ? readJson(path.join(o.out, "signed-apk.json")) : undefined;
    const { manifestText, record } = signManifest({ preview, keyPem, trustedKeyB64: trusted, approval: r.approval, signedApk, run: runInfo(env) });
    fs.writeFileSync(path.join(o.out, MANIFEST_FILE), manifestText);
    fs.writeFileSync(path.join(o.out, RECORD_FILE), JSON.stringify(record, null, 1) + "\n");
    console.log(`Signed the manifest for ${preview.bundle.name} (${preview.bundle.sha256}).`);
  } else if (cmd === "check") {
    // Read-only re-check before the publisher credential is created.
    report(checkFromCli(o, readJson(o.preview), { alsoApprovedIn: PUBLISH_ENVIRONMENT, alsoEnvironmentConfig: readJson(o["publish-environment-config"]) }));
  } else if (cmd === "publish") {
    const preview = readJson(o.preview);
    const r = checkFromCli(o, preview, { alsoApprovedIn: PUBLISH_ENVIRONMENT, alsoEnvironmentConfig: readJson(o["publish-environment-config"]) });
    report(r);
    let trusted = trustedFrom(o);
    if (o.channel === "test") {
      if (preview.destination.branch !== CHANNELS.test) throw new Error("A test run can only publish to the test channel.");
      trusted = fs.readFileSync(path.join(path.dirname(o.manifest), "test-public-key.txt"), "utf8").trim();
    }
    const rev = publish({ preview, bundlePath: o.bundle, signedApkPath: preview.apkCandidate ? path.join(path.dirname(o.manifest), preview.apkCandidate.name) : undefined, manifestText: fs.readFileSync(o.manifest, "utf8"), recordText: fs.readFileSync(o.record, "utf8"), trustedKeyB64: trusted, remote: o.remote, token: env.GATE_PUSH_TOKEN || undefined });
    console.log(`Published engine ${preview.version}${preview.apkCandidate ? ` and app ${preview.apkCandidate.versionName}` : ""} to ${preview.destination.branch} at ${rev}.`);
    if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `\nPublished engine ${preview.version} to \`${preview.destination.branch}\` at \`${rev}\` (${r.approval.label}, approved by ${r.approval.by}). Published — not installed: the phone confirms installation.\n`);
  } else {
    console.error("Usage: release-gate.mjs apk-needed|prepare|sign-apk|sign|check|publish [--options]");
    process.exit(2);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.log(`::error::${e.message}`);
    process.exit(1);
  });
}
