# How to release a DanDroid update

A one-page guide. The details and the safety design are in [RELEASING.md](RELEASING.md).

## Before you start

- The change is **merged into `main`** through a pull request.
- `version.json` has a **higher `engine` number** than the one phones have now. The release refuses otherwise.
- It's an **engine/screens** change. App (APK) releases aren't handled yet.

## On github.com (phone or computer)

1. Open **https://github.com/DanGeo13/DanDroid/actions/workflows/release.yml**
2. Tap **Run workflow**. Leave the branch as **main**, choose channel **live**, then tap **Run workflow**.
   (Choose **test** instead to practise; it never reaches phones.)
3. Wait about 3 minutes until the first step (**prepare**) has a green tick. Open the run and scroll to **Release preview**. Check:
   - **Version**: the new number
   - **Changes**: what you expect, nothing more
   - **Tests**: 0 failed
   - **Destination**: branch `updates` (for a live release)
4. Copy the **approval code** shown at the top of the preview (it looks like `gate-1a2b3c4d5e6f7a8b`).
5. Tap **Review deployments** → tick **release-signing** → paste the code into the comment → **Approve and deploy**.
6. About a minute later it asks again. Tap **Review deployments** → tick **update-channel** → **Approve and deploy**.
7. When all three steps are green, it's published. Phones pick it up within about 6 hours, or straight away from **Settings → Phone → Check now**.

## If something stops

- **"doesn't name this preview"**: the comment didn't include this run's code. Start a new run and paste its code.
- **"Stale"** or **"changed"**: something changed after the preview (another release, a new commit). Start a new run.
- **Changed your mind?** Tap **Review deployments** → **Reject**. Nothing is signed or published.

Each run has its own code. A code from an earlier run never works.
