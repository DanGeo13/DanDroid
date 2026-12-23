export type Block =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; data: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; toolUseId: string; content: string; isError?: boolean; images?: { mediaType: string; data: string }[] };

export interface Msg {
  role: "user" | "assistant";
  content: Block[];
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ModelTurn {
  blocks: Block[];
  stopReason: "end" | "tool_use" | "max_tokens" | "error";
  /** input = all input tokens, including any read from / written to the provider's prompt cache. */
  usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
}

export interface ModelRequest {
  model: string;
  system: string;
  messages: Msg[];
  tools: ToolSpec[];
  signal: AbortSignal;
  onText: (delta: string) => void;
  /** Most tokens the AI may write back (sent to OpenRouter only). */
  maxTokens?: number;
  /** Add prompt-cache markers (compress.layerCache; Claude API only). Off: the request is exactly as before. */
  cache?: boolean;
  /** Free AI first (free-ai.ts): the reply's length limit, extra fields for the service, and what it says about limits. */
  free?: { maxTokens: number; body?: Record<string, unknown>; onHeaders: (h: Headers, status: number) => void };
}
