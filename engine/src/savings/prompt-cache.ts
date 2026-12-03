/**
 * compress.layerCache: provider cache markers, applied as the LAST step before the request is sent.
 * Claude API: up to 4 cache breakpoints are allowed; we use 3:
 *   1. the end of the tool list   2. the instructions (system)   3. the last block of the newest message
 * Claude reads everything up to a marker from cache on the next call, billed at ~10% of normal input
 * (writing it costs ~125%). Parts shorter than the model's minimum (about 1,024 tokens) simply aren't cached.
 * With the flag off, the request body is exactly what it was before.
 */
/** Everything after this heading in the instructions changes every minute (the clock); see systemPrompt(). */
export const VOLATILE_HEADING = "\n\n# Right now\n";

export function withAnthropicCache<B extends { system: string; tools: any[]; messages: any[] }>(body: B): Omit<B, "system"> & { system: any } {
  const eph = { type: "ephemeral" };
  const tools = body.tools.map((t, i) => (i === body.tools.length - 1 ? { ...t, cache_control: eph } : t));
  // Layered memory puts the clock after VOLATILE_HEADING: cache everything before it, send the clock uncached.
  const cut = body.system ? body.system.lastIndexOf(VOLATILE_HEADING) : -1;
  const system = !body.system
    ? body.system
    : cut > 0
      ? [{ type: "text", text: body.system.slice(0, cut), cache_control: eph }, { type: "text", text: body.system.slice(cut) }]
      : [{ type: "text", text: body.system, cache_control: eph }];
  const messages = body.messages.map((m, i) => {
    if (i !== body.messages.length - 1 || !Array.isArray(m.content) || !m.content.length) return m;
    const content = m.content.map((b: any, j: number) => (j === m.content.length - 1 ? { ...b, cache_control: eph } : b));
    return { ...m, content };
  });
  return { ...body, system, tools, messages };
}
