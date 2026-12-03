/**
 * compress.layerCache: provider cache markers, applied as the LAST step before the request is sent.
 * Claude API: up to 4 cache breakpoints are allowed; we use 3:
 *   1. the end of the tool list   2. the instructions (system)   3. the last block of the newest message
 * Claude reads everything up to a marker from cache on the next call, billed at ~10% of normal input
 * (writing it costs ~125%). Parts shorter than the model's minimum (about 1,024 tokens) simply aren't cached.
 * With the flag off, the request body is exactly what it was before.
 */
export function withAnthropicCache<B extends { system: string; tools: any[]; messages: any[] }>(body: B): Omit<B, "system"> & { system: any } {
  const eph = { type: "ephemeral" };
  const tools = body.tools.map((t, i) => (i === body.tools.length - 1 ? { ...t, cache_control: eph } : t));
  const system = body.system ? [{ type: "text", text: body.system, cache_control: eph }] : body.system;
  const messages = body.messages.map((m, i) => {
    if (i !== body.messages.length - 1 || !Array.isArray(m.content) || !m.content.length) return m;
    const content = m.content.map((b: any, j: number) => (j === m.content.length - 1 ? { ...b, cache_control: eph } : b));
    return { ...m, content };
  });
  return { ...body, system, tools, messages };
}
