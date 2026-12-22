import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import { logAction } from "./process-log.ts";

const folder = path.resolve(config.dataDir, "..", "models");

export function oldModelFiles() {
  const files: { name: string; bytes: number }[] = [];
  let bytes = 0;
  if (config.platform === "android" && fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of fs.readdirSync(folder)) {
      if (!/\.gguf(?:\.part)?$/i.test(name)) continue;
      const stat = fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false });
      if (!stat?.isFile()) continue;
      files.push({ name, bytes: stat.size });
      bytes += stat.size;
    }
  }
  return { files, bytes };
}

export function deleteOldModelFiles() {
  let deleted = 0;
  let freedBytes = 0;
  if (config.platform !== "android") return { deleted, freedBytes };
  let done = false;
  try {
    for (const file of oldModelFiles().files) {
      fs.unlinkSync(path.join(folder, file.name));
      deleted++;
      freedBytes += file.bytes;
    }
    if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() && !fs.readdirSync(folder).length) {
      fs.rmdirSync(folder);
    }
    done = true;
    return { deleted, freedBytes };
  } finally {
    logAction({
      who: "you", by: "You", what: `Deleted ${deleted} old AI model file${deleted === 1 ? "" : "s"}.`,
      why: "Freed space from the removed on-phone AI", tools: [], outcome: done ? "done" : "failed",
    });
  }
}
