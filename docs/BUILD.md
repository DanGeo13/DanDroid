# Building DanDroid

Needs: Node 22, Java 17, Go 1.24, Android SDK (platform 35, build-tools 35,
NDK 27.2.12479018, CMake 3.22.1).

```bash
./scripts/fetch-native.sh      # libnode.so (nodejs-mobile 18.20.4) + builds libtsbridge.so
./scripts/package-engine.sh    # engine + UI → APK assets and dist/updates
cd android && ./gradlew assembleRelease
```

## Engine, UI and APK checks

Use Node 18+ (22 works). Run from the repo root unless a step says otherwise.

**Engine: type check, build, then test.** Tests run against the built `dist`, so always build first.

```bash
cd engine && npm ci
```

```bash
cd engine && npx tsc --noEmit
```

```bash
cd engine && node build.mjs && ENGINE_NODE_ARGS="--no-expose-wasm -r ./test/phone-like.cjs" npm test
```

- `test/phone-like.cjs` makes Node behave like the phone (no WebAssembly). Keep it on.
- The full suite takes about 4 minutes. Expect **0 failures and 3 skipped** (the website relay twice, and signing
  the app, which needs the Android tools).
- To run one file: `node --test test/<name>.test.mjs`, with the same `ENGINE_NODE_ARGS`, after `node build.mjs`.
- `test/selfupdate.test.mjs` compares `version.json` with the build. **Rebuild after changing `version.json`.**
- Test helpers:
  - `test/_engine.mjs` (`startEngine`, `fakeModel`, `useModel`) starts the real engine with an OpenAI-compatible
    stand-in model.
  - `test/_load.mjs` (`load("src/x.ts")`) bundles one module for unit tests.
  - `test/subscriptions.test.mjs` and `test/shared-context.test.mjs` show how to fake ChatGPT's program (Codex)
    and the phone bridge.

**UI type check:**

```bash
cd ui && ../engine/node_modules/.bin/tsc --noEmit -p .
```

**Android APK** (needs the Android SDK and NDK 27.2.12479018; it's optional if your environment doesn't have them):

```bash
export ANDROID_HOME=/opt/android-sdk ANDROID_NDK_HOME=/opt/android-sdk/ndk/27.2.12479018
```

```bash
./scripts/fetch-native.sh
```

```bash
cd android && MAUSDROID_UNSIGNED=1 ./gradlew assembleRelease --no-daemon -q
```

The relay test runs when `npx wrangler dev` is running in `relay/`.

Run the engine on a computer for UI work: `cd engine && node build.mjs && node dist/engine.cjs`
(it prints a local link). Phone-only features (browser, notifications,
Tailscale) report that they need the Android app.
