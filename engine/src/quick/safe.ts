import { clip } from "../util.ts";
import { looksLikeCode, looksSecret } from "../audit.ts";

/** Text shown in a quick answer (and kept in the chat history the AI reads later): codes and keys are never included. */
export const safe = (t: string, max: number) => {
  const c = clip(t.replace(/\s+/g, " ").trim(), max);
  return looksSecret(c) || looksLikeCode(c) ? "[hidden: looks like a code, key or password]" : c;
};

