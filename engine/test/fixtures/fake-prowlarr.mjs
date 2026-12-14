// A stand-in for Prowlarr's API (v1) and its per-indexer Torznab feeds, for tests. No real indexers or downloads.
// Run as a program (the built-in Prowlarr test): reads -data=<dir>, then Port and ApiKey from <dir>/config.xml.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const SCHEMAS = [
  {
    name: "Example Public",
    definitionName: "examplepublic",
    implementation: "Cardigann",
    description: "A public tracker (example)",
    protocol: "torrent",
    privacy: "public",
    language: "en-US",
    enable: false,
    appProfileId: 0,
    fields: [
      { name: "definitionFile", label: "Definition", type: "textbox", hidden: "hidden", value: "examplepublic" },
      { name: "baseUrl", label: "Base Url", type: "select", value: "https://public.example/", selectOptions: [{ value: "https://public.example/", name: "public.example" }, { value: "https://mirror.example/", name: "mirror.example" }] },
      { name: "info", label: "About", type: "info", value: "x" },
      { name: "sort", label: "Sort", type: "number", advanced: true, value: 0 },
    ],
  },
  {
    name: "Example Keyed",
    definitionName: "examplekeyed",
    implementation: "Cardigann",
    description: "A semi-private tracker that uses an API key",
    protocol: "torrent",
    privacy: "semiPrivate",
    fields: [{ name: "apiKey", label: "API Key", type: "textbox", privacy: "apiKey" }],
  },
  {
    name: "Example Private",
    definitionName: "exampleprivate",
    implementation: "Cardigann",
    description: "A private tracker with a sign-in",
    protocol: "torrent",
    privacy: "private",
    fields: [
      { name: "username", label: "Username", type: "textbox" },
      { name: "password", label: "Password", type: "password", privacy: "password" },
    ],
  },
];

export function fakeProwlarr({ port = 0, key }) {
  const indexers = [];
  const received = [];
  let next = 1;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    let body = "";
    for await (const c of req) body += c;
    if (body) received.push(body);
    const send = (status, data, type = "application/json") => {
      res.writeHead(status, { "content-type": type });
      res.end(typeof data === "string" ? data : JSON.stringify(data));
    };
    // Torznab feed for one indexer: /{id}/api?t=caps&apikey=KEY
    const feed = url.pathname.match(/^\/(\d+)\/api$/);
    if (feed) {
      if (url.searchParams.get("apikey") !== key) return send(200, `<?xml version="1.0"?><error code="100" description="Invalid API Key" />`, "application/xml");
      if (!indexers.some((x) => x.id === Number(feed[1]))) return send(404, `<error code="201" description="Indexer not found" />`, "application/xml");
      return send(200, `<?xml version="1.0"?><caps><server title="Prowlarr" /><searching><search available="yes" supportedParams="q" /></searching><categories><category id="2000" name="Movies" /><category id="5000" name="TV" /></categories></caps>`, "application/xml");
    }
    if (url.pathname === "/ping") return send(200, { status: "OK" });
    if (req.headers["x-api-key"] !== key) return send(401, { message: "Unauthorized" });
    const p = url.pathname;
    const json = body ? JSON.parse(body) : null;
    if (req.method === "GET" && p === "/api/v1/system/status") return send(200, { appName: "Prowlarr", version: "1.0.0.0" });
    if (req.method === "GET" && p === "/api/v1/appprofile") return send(200, [{ id: 1, name: "Standard" }]);
    if (req.method === "GET" && p === "/api/v1/indexer/schema") return send(200, SCHEMAS);
    if (req.method === "GET" && p === "/api/v1/indexer") return send(200, indexers);
    if (req.method === "POST" && p === "/api/v1/indexer/test") {
      if (/broken/i.test(json?.name ?? "")) return send(400, [{ propertyName: "", errorMessage: "Unable to connect to indexer" }]);
      return send(200, {});
    }
    if (req.method === "POST" && p === "/api/v1/indexer") {
      if (!json?.appProfileId) return send(400, [{ errorMessage: "Sync profile is required" }]);
      const ix = { ...json, id: next++ };
      indexers.push(ix);
      return send(201, ix);
    }
    const one = p.match(/^\/api\/v1\/indexer\/(\d+)$/);
    if (one) {
      const i = indexers.findIndex((x) => x.id === Number(one[1]));
      if (i < 0) return send(404, { message: "NotFound" });
      if (req.method === "GET") return send(200, indexers[i]);
      if (req.method === "PUT") return (indexers[i] = { ...json, id: indexers[i].id }), send(202, indexers[i]);
      if (req.method === "DELETE") return indexers.splice(i, 1), send(200, {});
    }
    send(404, { message: "NotFound" });
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, indexers, received, close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(r))) })),
  );
}

// Run as the stand-in Prowlarr program.
const dataArg = process.argv.find((a) => a.startsWith("-data="));
if (dataArg) {
  const xml = fs.readFileSync(path.join(dataArg.slice(6), "config.xml"), "utf8");
  const tag = (t) => xml.match(new RegExp(`<${t}>([^<]*)</${t}>`))?.[1];
  fs.writeFileSync(path.join(dataArg.slice(6), "started-with.json"), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), invariant: process.env.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT, bind: tag("BindAddress") }));
  console.log("[Info] Prowlarr stand-in starting");
  await fakeProwlarr({ port: Number(tag("Port")), key: tag("ApiKey") });
  process.on("SIGTERM", () => process.exit(0));
}
