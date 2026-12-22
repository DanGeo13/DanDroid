# The tool gateway (one tool for the AI)

**What it is.** The AI no longer needs every tool definition in its context. It gets one tool, `dandroid_gateway`, and reaches every tool its bot is allowed to use through it. Code: `engine/src/gateway.ts`. It plugs into the agent in `engine/src/agent.ts` (`gatewayToolFor`). Tests: `engine/test/gateway.test.mjs`. Benchmark: `node engine/scripts/gateway-bench.mjs`.

**Why.** Sending one tool saves space. In a test with 88 tools, the definitions took about 15,150 tokens. The gateway took 338.

## How the AI uses it

| action | what it does | example |
|---|---|---|
| `discover` | Finds tools for a need with a local word index (rare words count most, plus synonyms such as bill → email, payday). Returns a few one-line entries: `name(args*) — what it does [may ask the person first]` | `{action:"discover", query:"add a task"}` |
| `execute` | Runs one tool. The arguments are checked against the tool's schema first. Clear mistakes are fixed: `"5"` → 5, `"true"` → true, one item → a list. Anything else comes back as a plain error that lists the expected arguments. | `{action:"execute", tool:"task_add", args:{title:"Buy milk"}}` |
| `workflow` | Runs several steps. A step waits for the steps it uses. Independent steps run together, 3 at a time. `{{id}}` or `{{id.field.0.x}}` passes an earlier result along. `if` skips a step. A step that times out or gets a 429/5xx error retries twice. | see below |
| `workflow` + `objective` only | Replays the saved workflow for that objective, with no new planning. | `{action:"workflow", objective:"remind me about the water bill on 2027-01-15"}` |
| `status` | Shows a workflow's progress, returns a saved full result (`r_…`), or stops a workflow (`cancel:true`). | `{action:"status", id:"wf_…"}` |

Example workflow ("find my bills and add missing reminders"):

```json
{"action":"workflow","objective":"find my bills and add missing calendar reminders","steps":[
  {"id":"mail","tool":"gmail_search","args":{"query":"bill due"}},
  {"id":"cal","tool":"calendar_list","args":{"from":"2026-12-12"}},
  {"id":"read","tool":"gmail_read","args":{"id":"{{mail.messages.0.id}}"}},
  {"id":"add","tool":"calendar_create","args":{"title":"Pay: {{mail.messages.0.subject}}","date":"2026-12-20"},"after":["read"],"if":{"step":"cal","empty":true}}
]}
```

`mail` and `cal` run at the same time. `read` uses the id that `mail` found. `add` runs only if the calendar had nothing, and it goes through the normal approval check.

## Rules it keeps

- **Same permissions.** Each call goes through the same runner as a direct tool call (`runTool` → `gate`). That means the same approval cards, "always allow" types, live activity, tool cards and process log. The gateway only offers tools the bot already has (its switches, connected apps and disabled tools).
- **No duplicate changes.** A tool that changes something is not run again with the same arguments within 10 minutes. The AI is told it was already done. Reads always run.
- **Time limits.** Each tool call has 2 minutes. A workflow has at most 20 steps.
- **Never blind replays.** A saved workflow stores each tool's schema fingerprint. If a tool changed, the saved workflow is not used and the AI plans again. Replayed steps still go through approvals and the duplicate check.
- **Restarts.** Workflow state is saved after every step (`gateway-workflows`). At start-up, a workflow that was running is marked *interrupted*. Its finished steps are kept. A step that was mid-way is **not** re-run, and the AI is told to check it (it may already have happened). Steps that never started run when it's resumed.
- **Small results.** Fields nobody reads are dropped (etags, page tokens, encoded blobs, empty values). Results longer than about 1,500 characters are shortened. The full copy stays on the phone as `r_…` and the AI can fetch it with `status`.
- **A tool name in the wrong place.** Small models sometimes put a tool's name in `action`. A read-only tool then runs as if `execute` was used. A tool that changes things, runs something or asks first is never run this way: the AI is told how to ask for it properly. ("Read-only" means its name has no change word such as add, send, run, start or stop, and it never asks first.)
- **No AI router.** Matching, validation, chaining, retries and replays are plain code. The only reasoning comes from the AI that called the gateway.

## Where it's on

Setting `tool_gateway` (say "set tool gateway to …" in chat, or use `settings_change`):

- `off` (default) gives API bots their full list of allowed tools.
- `all` gives API bots the gateway instead.

ChatGPT subscription bots use DanDroid's MCP server as before. They are unchanged.

## Measurements (engine, simulated phone)

Run from `engine/` with `node scripts/gateway-bench.mjs`. Main bot, built-in tools, connected apps off:

| | Before | After |
|---|---|---|
| Tool definitions in every request | 88 tools, ~15,148 tokens | 1 tool, ~338 tokens (−97.8%) |
| One discovery answer | — | ~215 tokens on average (6 representative queries) |
| Two independent 150 ms steps | — | Run together in under 290 ms (asserted) |

## One phone for now

The gateway runs on one phone, with one tool index and one workflow store. There is no second copy to conflict with. Each step records the device it ran on. When the Pixels join later, saved workflows and their state won't need to change. Scheduling steps across phones is not built yet, as requested.
