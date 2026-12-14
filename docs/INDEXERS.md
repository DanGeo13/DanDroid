# Indexers (Torznab and Prowlarr)

Engine 0.17.88. Open **More → Indexers**.

## Your indexers (works now, no computer needed)

A Torznab indexer is an address plus an API key. Add one with **Add indexer**:

- **Torznab address**: for example `http://192.168.1.20:9696/1`. If you paste the whole feed link ending in
  `/api`, DanDroid keeps just the address. Leave off any `?apikey=…` part.
- **API key**: kept encrypted on the phone. It is never shown again, never logged and never given to an AI.
  To change it, tap **Change key**.

**Test** asks the feed what it offers (`t=caps`). Nothing is searched or downloaded. You can switch each
indexer on or off, or remove it (its key is deleted too).

## Prowlarr

Prowlarr knows hundreds of indexers. DanDroid can manage Prowlarr's indexers in two ways.

1. **Prowlarr inside DanDroid (experiment, off by default).** Turn it on in Settings → AI → Optional
   features → Experiments. Then open More → Indexers and follow these steps:
   1. Tap **Install**. DanDroid downloads the official Prowlarr build for 64-bit ARM Linux (about 100 MB) from
      Prowlarr's GitHub releases. It also downloads the Linux system libraries Prowlarr needs (Alpine Linux).
   2. Tap **Start**.

   Prowlarr only listens on the phone itself (127.0.0.1). It uses its own API key, which DanDroid makes, and
   it doesn't update itself. **Prowlarr isn't made for Android and may not start on every phone.** If it
   doesn't, the screen shows what Prowlarr printed, and you can still use option 2.
2. **A Prowlarr on another device.** Open "Use a Prowlarr on another device" and type its address and API key
   (Prowlarr → Settings → General).

Once connected, you can:

- **Add from Prowlarr's catalogue**: search, pick, fill in the settings, then **Test** and **Add to Prowlarr**.
- **Test**, switch on/off, or **Remove** each of Prowlarr's indexers.
- **Save to my list**: adds the indexer to your own list through its Torznab feed
  (`<Prowlarr address>/<id>`, with Prowlarr's API key).

### What DanDroid won't do

- Indexers that sign in with a **password, cookie or code** are not set up from DanDroid. Its rules say it never
  handles those. Add them in Prowlarr's own page instead (the screen gives a button for it). After that, you can
  test, switch and save them from DanDroid.
- No searching, downloading or download clients. This screen only manages indexers.

## Licences

Prowlarr is GPL-3.0. DanDroid doesn't ship it: it's downloaded from the official releases only when you tap
Install, and it runs as a separate program. See `NOTICE`.

## Tested

- With a stand-in Prowlarr (`engine/test/indexers.test.mjs`): your own list, a Prowlarr on another device, and
  starting, stopping and removing Prowlarr inside DanDroid.
- The real Prowlarr download was checked to have the expected layout and loader (`Prowlarr/Prowlarr`, musl ARM64).
- **Not tested:** running the real Prowlarr on a phone, and the Alpine library download.
