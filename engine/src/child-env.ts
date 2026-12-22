// Keep app credentials and engine startup options out of third-party programs.
export function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^MAUSDROID_/i.test(name) || name === "NODE_OPTIONS") delete env[name];
  }
  return env;
}
