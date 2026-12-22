import { collection } from "../store.ts";
/** Each routine's small saved state between script runs (loadState / saveState). */
export const scriptState = collection<Record<string, unknown>>("routine-script-state", {});
