// Stand-ins for the "place ahead" tests: a phone bridge that hands out queued location fixes
// (and records /open-url), a TomTom that records every call, and a way to make Maus call one tool.
import http from "node:http";
import { fakeModel } from "./_engine.mjs";

export const M_PER_DEG = 111_195;
/** A point `m` metres from `p` on compass bearing `deg`. */
export const at = (p, m, deg) => ({ lat: p.lat + (m * Math.cos((deg * Math.PI) / 180)) / M_PER_DEG, lon: p.lon + (m * Math.sin((deg * Math.PI) / 180)) / (M_PER_DEG * Math.cos((p.lat * Math.PI) / 180)) });

export async function fakeBridge() {
  const st = { fixes: [], calls: [], opened: [], failNav: false, fixCount: 0 };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = b ? JSON.parse(b) : {};
      const send = (o, code = 200) => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      st.calls.push(req.url);
      if (req.url === "/secret/encrypt") return send({ cipher: Buffer.from(body.plain).toString("base64") });
      if (req.url === "/secret/decrypt") return send({ plain: Buffer.from(body.cipher, "base64").toString() });
      if (req.url === "/location/get") {
        st.fixCount++;
        const f = st.fixes.length > 1 ? st.fixes.shift() : st.fixes[0];
        return send(f);
      }
      if (req.url === "/open-url") {
        st.opened.push(body.url);
        if (st.failNav && body.url.startsWith("google.navigation:")) return send({ error: "no app" }, 500);
        return send({ ok: true });
      }
      send({});
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, st, close: () => server.close() };
}

/** A fix; `secs` is its timestamp offset so speed can be set without waiting. */
export const fix = (p, secs = 0, accuracy = 10) => ({ latitude: p.lat, longitude: p.lon, accuracy_m: accuracy, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, secs)).toISOString(), provider: "fused", permission: "granted", stale: false });

/** TomTom: `results` is what Search / Along Route Search return; every request is recorded. */
export async function fakeTomtom(state) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: b ? JSON.parse(b) : null });
      const out = (o) => (res.writeHead(200, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (url.pathname.startsWith("/search/2/geocode/")) return out({ results: [{ position: url.pathname.toLowerCase().includes("home") ? state.home : state.dest }] });
      if (url.pathname.startsWith("/routing/1/calculateRoute/")) return out({ routes: [{ summary: { travelTimeInSeconds: 1800, trafficDelayInSeconds: 0, lengthInMeters: 5000 }, legs: [{ points: (state.route ?? []).map((p) => ({ latitude: p.lat, longitude: p.lon })) }] }] });
      if (url.pathname.startsWith("/search/2/")) return out({ results: (state.results ?? []).map((r) => ({ type: "POI", poi: { name: r.name, openingHours: r.openingHours }, address: { freeformAddress: r.address ?? "1 Test St, Sampletown NSW" }, position: { lat: r.lat, lon: r.lon } })) });
      res.writeHead(404).end("{}");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, state, close: () => server.close() };
}

/** Maus calls one tool; resolves with the text the tool gave back. */
export async function toolRunner(e, bot, model, queue) {
  let n = 0;
  return async (name, args = {}) => {
    queue.length = 0;
    queue.push({ tool: name, args });
    const marker = `TOOL ${++n} ${Math.random()}`;
    await e.call(`/api/bots/${bot.id}/messages`, "POST", { text: marker });
    const result = await e.until(() => model.seen.find((b) => b.messages.at(-1).role === "tool" && b.messages.some((x) => x.role === "user" && String(x.content) === marker))?.messages.at(-1), `${name} result`);
    return String(typeof result.content === "string" ? result.content : JSON.stringify(result.content));
  };
}
export { fakeModel };
