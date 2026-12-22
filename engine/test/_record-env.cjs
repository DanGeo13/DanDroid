const fs = require("node:fs");

// Run inside the fake program. Record names and safe settings only.
function record(file) {
  const env = process.env;
  const names = Object.keys(env).filter(k => /^MAUSDROID_|^NODE_OPTIONS$/i.test(k));
  const fresh = !!env.MAUSDROID_MCP_TOKEN && env.MAUSDROID_MCP_TOKEN !== "stale";
  const settings = {};
  for (const k of ["HOME", "PATH", "TERM", "HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy"]) settings[k] = env[k];
  fs.writeFileSync(file, JSON.stringify({ names, fresh, settings }));
}

module.exports = record;
if (require.main === module) record(process.argv[2]);
