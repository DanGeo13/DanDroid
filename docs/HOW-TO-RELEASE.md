# How to release a DanDroid update

A one-page guide. The details and the safety design are in [RELEASING.md](RELEASING.md).

## Before you start

- The change is **merged into `main`** through a pull request.
- `version.json` has a **higher `engine` number** than the one phones have now. The release refuses otherwise.
- If `version.json` also has a higher `apk` number, the same run builds the **app** too. The preview shows it, and the
  phone then asks you to tap to install it.
- No older release run is still waiting for approval. **Reject** it first, or the new one may queue behind it.
- If the release changes screens or navigation, tick the **manual checklist** in
  [NAVIGATION_RULES.md](../NAVIGATION_RULES.md#manual-checklist-every-release) after it reaches the phone.

## On github.com (phone or computer)

1. Open **https://github.com/DanGeo13/DanDroid/actions/workflows/release.yml**
2. Tap **Run workflow**. Leave the branch as **main**, choose channel **live**, then tap **Run workflow**.
   (Choose **test** instead to practise; it never reaches phones.)
3. Wait about 3 minutes until the first step (**prepare**) has a green tick. Open the run and scroll to **Release preview**. Check:
   - **Version**: the new number
   - **Changes**: what you expect, nothing more
   - **Tests**: 0 failed
   - **Destination**: branch `updates` (for a live release)
4. Tap **Review deployments** → tick **release-signing** → **Approve and deploy**. No comment needed.
5. About a minute later it asks again. Tap **Review deployments** → tick **update-channel** → **Approve and deploy**.
6. When all three steps are green, it's published. Phones pick it up within about 6 hours, or straight away from **Settings → Phone → Check now**.

## If something stops

- **"Stale"** or **"changed"**: something changed after the preview (another release, a new commit). Start a new run.
- **Changed your mind?** Tap **Review deployments** → **Reject**. Nothing is signed or published.
