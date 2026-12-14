import { transform } from "sucrase";

/**
 * Task code is written in TypeScript (0.17.87). Before it runs, DanDroid turns it
 * into plain JavaScript here: the types are simply removed (sucrase, pure
 * JavaScript, bundled into the engine; no download, no native code). Nothing
 * else changes, so the result runs in the same locked-down sandbox as before.
 * Plain JavaScript (scripts saved by earlier versions) passes through unchanged.
 */
const cache = new Map<string, string>();

/** The script as JavaScript. Throws a short, plain reason if the TypeScript can't be read. */
export function toJavaScript(source: string): string {
  const hit = cache.get(source);
  if (hit !== undefined) return hit;
  let out: string;
  try {
    // Only the types go: modern JavaScript (async/await, ?., ??) is left as it is for Node 18.
    out = transform(source, { transforms: ["typescript"], disableESTransforms: true }).code;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).split("\n")[0].slice(0, 120);
    throw new Error(`The TypeScript couldn't be read (${msg}).`);
  }
  if (cache.size > 200) cache.clear();
  cache.set(source, out);
  return out;
}

/** Whether the text uses TypeScript-only syntax (types, interfaces, `as`…), so it isn't plain JavaScript. */
export const isTypeScript = (source: string) => {
  try {
    return toJavaScript(source).replace(/\s+/g, "") !== source.replace(/\s+/g, "");
  } catch {
    return false;
  }
};
