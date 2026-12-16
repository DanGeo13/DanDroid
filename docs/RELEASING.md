# Releasing updates

**Just want to release?** Follow the one-page [HOW-TO-RELEASE.md](HOW-TO-RELEASE.md).

Phones read the `updates` branch (`update.json`, signed). An engine/UI change ships as a signed engine bundle,
with no reinstall. Phones pick updates up within about 6 hours, or straight away from Settings → Phone → Check now.

**Merging to `main` never publishes.** Starting the `release` workflow by hand doesn't publish either. A release
reaches phones only after **two approvals** in GitHub, and the first must name the exact prepared bundle.

- Engine/UI change: bump `"engine"` in `version.json`.
- Android app change: bump `"apk"` too (and `"engine"`). The same run then releases the app:
  - **prepare** builds the APK **unsigned** (no secrets) and the preview shows its size and SHA-256.
  - **sign** (after your Approve) signs exactly that file with the app key, and refuses any certificate except the
    installed app's (`0032fbd1…7de8`, pinned in `android/apk-signing-cert.sha256`). Android only installs an update
    signed by the same key.
  - **publish** writes `DanDroid-<apk>.apk` next to the engine; the signed manifest names its SHA-256.
  - The phone downloads it and shows a notification; you tap it to install (Android always asks for app installs).
  - Needs two secrets in the **release-signing** environment: `MAUSDROID_KEYSTORE_B64` (base64 of
    `mausdroid-release.jks`) and `MAUSDROID_KEYSTORE_PASSWORD`. Only live runs get them; test runs use a throwaway key.

## How a gated release works

Actions → **release** → Run workflow, from `main`, channel `test` (default) or `live`. Three jobs follow:

1. **prepare** (read-only, no secrets). Builds the bundle **once**, runs the engine tests like the phone does, then
   writes the **release preview** into the run summary:
   - version, and the version published now
   - exact source commit
   - every commit since the last published engine, direct commits included, with PR numbers
   - test results: total, passed, failed, skipped (with names), cancelled
   - bundle file name, size and **full SHA-256**
   - destination: repository, branch, `update.json`
   - the **channel revision it expects to replace**
   - a **reference code** such as `gate-2cbbf14042309ad4`, computed from the version, source commit, bundle
     name, size and SHA-256, destination and expected channel revision. It's recorded with the release; you don't
     need to type it.

   Nothing is signed or published. It stops if any test fails or is cancelled, or if
   the APK changed but wasn't built. On the live channel it also stops if the version isn't newer than the one published.
2. **sign**, in environment **`release-signing`** (approval 1, the artifact approval). Read the preview. Approve
   only if it's what you expect: tap **Approve**, no comment needed. Approval belongs to this run, and this run's
   bundle can't change after the preview. The job then re-checks:
   - run is on `main`
   - same source commit as this run
   - version.json at that commit matches
   - the downloaded bundle's SHA-256 and size match
   - same destination
   - the channel is still at the expected revision
   - the environment has a required reviewer and is restricted to branches
   - an approved review in `release-signing` for this run, and no rejection

   Only then does it sign the manifest for that bundle. It has the signing key and **no write access**.
3. **publish**, in environment **`update-channel`** (approval 2, write confirmation). It re-checks everything
   above before the publisher credential is created. Then, as the dedicated publisher app, it verifies the signed
   manifest is for the approved bundle and destination. It writes the bundle, `update.json` and
   `release-record.json` as **one commit on top of the expected revision**, using a normal (fast-forward) push,
   which fails if anything else landed first. It has write access and **never sees the signing key**.

Anything that changes after approval fails a check: a different bundle, source, version or
destination, or a moved channel. The run then stops with nothing signed or written, and you start a **fresh
release** (prepare again, approve again). The bundle is never rebuilt after approval.

**Single-person approval.** In a solo setup, Dan both starts and approves a release. The gate allows that, but
labels it **"single-person approval (not independent review)"** in the run summary, the commit message on
`updates`, and `release-record.json`. With a trusted second reviewer: turn on *Prevent self-review* in both
environments and have the person who didn't start the run approve it. The label then reads "independent review".

`release-record.json` on `updates` is the durable record of what was approved:
- version, source commit, bundle SHA-256
- reference code, who approved, and the label
- tests, the previous channel revision, and the run id

The phone shows "Published, not installed" until it reports that version running.

## What is enforced where

| Guarantee | Enforced by | Verified by |
|---|---|---|
| Preparing is read-only and holds no secrets | Workflow: `permissions: {}`, prepare has `contents: read`, no `secrets.` or environment | `release-gate.test.mjs` (static check of the workflow) |
| No job gets a write `GITHUB_TOKEN`; no `git push` in the workflow | Workflow | Same static check |
| Signing key and write access are in different jobs | Workflow: key only in `sign`; publisher app only in `publish` | Same static check |
| Approval applies to exactly the previewed bundle, source, version, destination and channel revision | `scripts/release-gate.mjs` (preview fingerprint + re-checks before signing and publishing) | Mock tests (below) |
| Substituted bundle, moved channel, other commit/destination, rejected/missing/plain-click approval all stop | `release-gate.mjs` | Mock tests |
| Bundle never rebuilt after approval | Workflow (sign and publish only download the artifact) + SHA-256 re-check | Static check + mock tests |
| Tests and local runs can't write `updates` or any network remote | `liveGuard` in `release-gate.mjs` | Mock tests |
| Jobs wait for a person's approval | **GitHub environment protection rules** (repository settings) | **Not yet**: needs the settings below, then the acceptance test |
| Only `main` can use the environments and their secrets | **Environment deployment branch rule** | Not yet |
| Only the publisher app can write `updates` | **Branch ruleset** | Not yet |
| The signing key isn't readable by other branches or workflows | **Secret moved into `release-signing`; repository secret deleted** | Not yet |

If an environment is missing or unprotected, GitHub creates or runs it without asking anyone. The gate then
refuses: it can't confirm a required reviewer, and it finds no approval. But while the
repository-level `MAUSDROID_UPDATE_KEY_PEM` secret exists, **other workflows** can still read the key. That's why
it must be deleted (step 6 below). Live publishing stays blocked until every step below is done and the acceptance
test passes.

## Who can change the update channel

Status: **gated** = needs the approvals above; **not gated** = can act without them; **unverified** = I can't
see the setting from here.

| Path | Today (before cutover) | After cutover |
|---|---|---|
| Old `release.yml` on `main` (sign + push in one job) | **Not gated** | Replaced by the gated workflow |
| Old `release.yml` copies on other branches (e.g. `codex/release-*`, `ci/manual-release`), started with "Run workflow" on that branch | **Not gated**: repo secret + `contents: write` | Blocked: no repo-level key, and the `updates` ruleset rejects their token |
| Any workflow on any branch that reads `secrets.MAUSDROID_UPDATE_KEY_PEM` (shown possible by `check-secrets` on 28 Nov) | **Not gated** | Blocked: the key exists only in `release-signing` (main only, reviewer required) |
| `improver.yml` job token (`contents: write`) pushing to `updates` | Not gated (it can't sign, so phones reject what it writes) | Blocked by the `updates` ruleset |
| The DanDroid app's saved GitHub token | **Unverified** (scopes unknown) | Blocked from `updates` by the ruleset. Should have no *Workflows* permission (step 8). |
| A person or token pushing directly to `updates` | **Not gated** (the branch isn't protected) | Blocked by the ruleset, except repository admins (see bypasses) |
| Cloud-workspace copy of the signing key (`/home/user/mausdroid-secrets/`, plus `MausDroid-signing-keys-KEEP-PRIVATE.zip`) | **Not gated**: an alternate signing path (engine 0.17.5–0.17.7 were published from there) | Retire (step 9). It still can't write `updates` once the ruleset is on. |
| Any other offline copy Dan keeps (e.g. a password manager) | Unverified | Keep it offline; use it only to restore the environment secret |
| The gated `release` workflow | — | **Gated** (two approvals, the first bound to the artifact) |

## One-time setup: the cutover checklist

Do these in order. Live publishing stays blocked the whole time: nothing ungated is added, and step 5 closes the
existing ungated paths before the new workflow exists on `main`.

1. **Create the publisher app.** GitHub → Settings → Developer settings → GitHub Apps → New GitHub App:
   - name e.g. `DanDroid Publisher`
   - webhook off
   - **Repository permissions: Contents → Read and write**, nothing else
   - installable "Only on this account"

   Create it, note the **App ID**, and generate a **private key** (it downloads a `.pem`). Install it on
   **DanGeo13/DanDroid only**.
2. **Create the test channel branch.** Repository → Branches → New branch: name `updates-gate-test`, source
   `updates`. Phones never read it. Do this before step 5, because the ruleset blocks creating it afterwards.
3. **Create environment `release-signing`.** Settings → Environments → New environment:
   - **Required reviewers**: Dan.
   - **Prevent self-review**: off for a solo setup (runs are then labelled single-person approval); on if a
     second trusted reviewer exists.
   - **Allow administrators to bypass**: **off**.
   - **Deployment branches**: *Selected branches* → `main`.
   - **Environment secret** `MAUSDROID_UPDATE_KEY_PEM`: the whole text of `update-signing-key.pem`, from your own
     offline copy.
4. **Create environment `update-channel`.** Same reviewer, self-review, bypass and branch settings. Then:
   - **Environment variable** `DANDROID_PUBLISHER_APP_ID` = the App ID
   - **Environment secret** `DANDROID_PUBLISHER_PRIVATE_KEY` = the app's `.pem` text
5. **Protect `updates` and `updates-gate-test`.** Settings → Rules → Rulesets → New branch ruleset:
   - target both branches
   - enforcement **Active**
   - rules: **Restrict creations, Restrict updates, Restrict deletions, Block force pushes**
   - **Bypass list: only the `DanDroid Publisher` app.** Don't add Repository admin.

   From here on, nothing but the publisher app can write the channel, and the app's key exists only behind
   approval in `update-channel`.
6. **Only if step 3 used your own copy of the key text:** GitHub never shows a saved secret again, so if this
   secret is the only copy you can use, deleting it would leave phones unable to accept any future update. If you
   have no copy, stop here and decide how to recover one first. **Then delete the repository-level
   `MAUSDROID_UPDATE_KEY_PEM` secret.** Settings → Secrets and variables → Actions
   → Repository secrets. The copy in `release-signing` stays. Also delete the `ci/check-secrets` branch (its
   workflow reads secrets on every push to it).
7. **Protect the workflow source on `main`.** New branch ruleset targeting the default branch:
   - **Require a pull request before merging** (0 approvals is the only workable number for a solo owner)
   - **Block force pushes**
   - **Restrict deletions**
   - no bypass for admins

   If GitHub offers a push rule that restricts file paths for this repository, add `.github/workflows/**`
   (availability unverified).
8. **Check and narrow the app's saved GitHub token.** It must not be the publisher, and the gate never uses it.
   Make it a fine-grained token for **DanGeo13/DanDroid only** with:
   - Actions: read and write (start Improver, read runs)
   - Pull requests: read and write
   - Contents: read and write (merging needs it; the `main` ruleset still requires a PR, and the `updates` ruleset
     blocks it)
   - **no Workflows permission**, so it can't change `.github/workflows`
   - Metadata: read

   Classic tokens can't be narrowed this way. Replace it in DanDroid Settings → Memory → GitHub token.
9. **Retire the alternate signing path.** Ask Claude, in a session where you authorise it, to delete
   `/home/user/mausdroid-secrets/` and `/home/user/MausDroid-signing-keys-KEEP-PRIVATE.zip` from the cloud
   workspace, or end that workspace. First confirm you hold your own offline copy. Confirm the cloud environment's
   setup doesn't restore them. Rotation isn't needed unless there's evidence the key leaked (see below).
10. **Merge the gate PR.** The old ungated `release.yml` leaves `main`.
11. **Acceptance test on the test channel** (below). Live publishing stays blocked until it passes.
12. **App keystore secrets** (`MAUSDROID_KEYSTORE_B64`, `MAUSDROID_KEYSTORE_PASSWORD`): keep them as secrets of the
    **release-signing environment** only (approved runs on main), not repository secrets, which any branch's
    workflow could read. Keep an offline copy.

**Settings availability.** Per GitHub's documentation, environments with required reviewers, *prevent
self-review*, the admin-bypass switch, deployment branch rules, environment secrets, branch rulesets with an app
bypass list, and GitHub Apps are all available for **public** repositories on every plan. I couldn't read this
repository's settings (the tools used here can't access them), so each one is **unverified until you see it in
Settings** and until the acceptance test passes. The file-path push rule in step 7 may not be available for this
repository.

## Acceptance test (test channel only; never against `updates`)

Run it after steps 1–10. It writes only to `updates-gate-test`, signed with a temporary key made inside the run.
The production key isn't given to test runs. The test channel may repeat the version already published, so no
version bump is needed.

1. Actions → release → Run workflow → branch `main`, channel **test**. Wait for *prepare*: the summary shows the
   preview.
2. **Reject**: in the *sign* job's review, choose Reject. Expected: sign and publish don't run, and
   `updates-gate-test` doesn't move (its latest commit is unchanged). `updates` doesn't move.
3. **Approve**: start a new run, approve *sign*, then approve *publish*. Expected:
   - `updates-gate-test` gets exactly one new commit: the bundle, `update.json`, `release-record.json`, and old
     bundles pruned to 3
   - the record shows the reference code and "single-person approval"
   - `updates` is unchanged
4. Confirm `updates` is still at the same commit as before the test.

(The first acceptance test on 2 Dec 2026 also checked that an approval without the then-required code was refused.
That requirement was removed afterwards at Dan's request, because the comment box is easy to miss.)

Don't start `release` from any other branch: older branches still carry the old, ungated workflow. Steps 5 and 6 of
the checklist leave it with no key and no write access, but there's no reason to run it.

Engine builds aren't byte-for-byte reproducible, so each new run normally gets a new SHA-256 and code. That's
intended: approval belongs to one prepared artifact.

## Remaining bypasses and unknowns

- **Repository admins** (Dan) can edit or disable rulesets, environments and secrets. A solo owner can't remove
  this. Mitigations: admin bypass off on environments and rulesets, and every change shows in the audit log.
- **Single person.** Without a second reviewer, the person who starts a release can approve it. The gate labels
  this; it can't prevent it.
- **The re-checks** apply to this workflow. A *different* workflow merged to `main` that uses
  `environment: release-signing` would still need the reviewer's approval, but wouldn't run these checks. Approve
  only runs of the `release` workflow whose preview you've read. The `main` ruleset (PR required) and a token with
  no Workflows permission make adding such a workflow harder. A solo owner can still merge one.
- **Approvals API.** The gate reads this run's approvals and the environments' rules with the job's own read-only
  token. If GitHub doesn't return them, the gate refuses (fails closed). It's confirmed only once the acceptance
  test passes.
- **Offline key copies** stay a signing path for whoever holds them. Phones can't tell who signed.
- **Signing a manifest isn't publishing it.** Only the publisher app can write `updates`, but a stolen key plus
  any write path would be enough. Keep both locked down.

## If the signing key ever has to be rotated

Phones trust exactly one update key, built into the APK (`updates-public-key.txt` → `BuildConfig.UPDATE_PUBLIC_KEY`).
Switching keys straight away would make every installed phone reject all future updates. A safe rotation needs an
Android change first (separate, deferred work):

1. Ship an APK whose updater accepts **both** the old and new public keys. It's delivered through the current
   channel, signed with the **old** key, and installed with the existing APK signing key (Android only installs an
   APK signed with the same keystore).
2. Wait until the phone reports that APK version running.
3. Start signing with the new key: put it in `release-signing` and update `updates-public-key.txt`.
4. Later, ship an APK that drops the old key.

Until step 2, the old key remains trusted. If it's ever known to be compromised, treat that as an incident: stop
all releases, and plan the dual-key APK before anything else. Today there's no evidence of a leak, only a copy
held in the cloud workspace, so ending that custody (step 9) is the recommended action, not rotation.

## Testing the gate locally (no network, no real keys)

```bash
cd engine && node --test test/release-gate.test.mjs
```

The tests use throwaway keys and local git repositories only. `liveGuard` refuses the `updates` branch outside the
gated GitHub Actions job on `main`, and refuses any network remote outside GitHub Actions.

## Starting a run (coding agents)

Only once Dan has merged the PR and said to release (see [HOUSE_RULES.md](../HOUSE_RULES.md)):

```bash
gh api -X POST repos/DanGeo13/DanDroid/actions/workflows/release.yml/dispatches -f ref=main -f inputs[channel]=live
```

Then send Dan the run link (`https://github.com/DanGeo13/DanDroid/actions/runs/<id>`) so he can approve it from
his phone.
