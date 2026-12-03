// The golden request set: fixed AI requests used to check that, with every flag off, DanDroid sends
// exactly (byte for byte) what it sent before the update plan.
const tool = (name, props) => ({ name, description: `The ${name} tool. Use it when asked.`, inputSchema: { type: "object", properties: props, required: Object.keys(props) } });
const tools = [tool("calendar_list", { day: { type: "string" } }), tool("note_add", { text: { type: "string" } }), tool("web_search", { query: { type: "string" } })];
const sys = "You are Maus, Dan's assistant. Be brief. Today is Thursday 3 December 2026.";
export const GOLDEN = [
  { model: "m1", system: sys, tools: [], messages: [{ role: "user", content: [{ type: "text", text: "Hello there" }] }] },
  { model: "m1", system: sys, tools, messages: [{ role: "user", content: [{ type: "text", text: "What's on today?" }] }] },
  {
    model: "m2",
    system: sys,
    tools,
    messages: [
      { role: "user", content: [{ type: "text", text: "What's on today?" }] },
      { role: "assistant", content: [{ type: "text", text: "Checking." }, { type: "tool_use", id: "tu1", name: "calendar_list", input: { day: "2026-12-03" } }] },
      { role: "user", content: [{ type: "tool_result", toolUseId: "tu1", content: "09:00 Staff meeting\n13:00 Year 9 maths" }] },
      { role: "assistant", content: [{ type: "text", text: "Staff meeting at 9, Year 9 maths at 1." }] },
      { role: "user", content: [{ type: "text", text: "Add a note: buy milk" }] },
    ],
  },
  {
    model: "m2",
    system: sys,
    tools,
    messages: [
      { role: "user", content: [{ type: "text", text: "Look at this" }, { type: "image", mediaType: "image/png", data: "iVBORw0KGgo=" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "tu2", name: "web_search", input: { query: "x" } }] },
      { role: "user", content: [{ type: "tool_result", toolUseId: "tu2", content: "", isError: true }] },
    ],
  },
];
