export interface Bot {
  id: string; name: string; emoji: string; color: string; persona: string; providerId: string | null; model: string | null;
  approvalMode: "ask-risky" | "ask-all" | "auto"; tools: { web: boolean; browser: boolean; apps: boolean; phone: boolean };
  skills: string[]; alwaysAllow?: string[]; disabledTools?: string[]; pinned: boolean; hidden: boolean; unread: number; busy?: boolean; expertActivity?: string | null; last?: Msg | null; lastMessageAt?: string;
  /** A short-lived helper started by Main (closes by itself). */
  helper?: { job: string; startedBy: string; startedAt: string; closeWhen: "done" | "chat" | "date"; closeAt: string; taskId?: string };
}
export interface Msg {
  recipe?: { id: string; title: string };
  route?: { tier: string; effort?: string; reason: string; escalatedFrom?: string; why?: string; model?: string; free?: string };
  id: string; role: "user" | "assistant" | "tool" | "note"; text: string; at: string; source?: string;
  status?: string; attachments?: import("./files.ts").Attachment[]; tool?: { name: string; input?: unknown; result?: string; isError?: boolean; status: string };
  card?: { kind: "reply"; id: string };
  remembered?: { id: string; undone?: true };
  offer?: { id: string };
  browser?: { id: string };
  design?: { id: string };
  run?: "waiting" | "working" | "stopped";
  replyTo?: { id: string; text: string };
  noted?: { kind: "loose-end" | "remember"; status: "suggested" | "saved" | "dismissed" };
}
export interface Card { id: string; kind: "approval" | "question"; botId: string; about?: string; title: string; detail: string; tool?: string; toolLabel?: string; options?: string[] }
export interface Provider {
  id: string; label: string; kind: string; baseUrl?: string; defaultModel: string; models: string[]; runOn?: string; computerUrl?: string;
  enabled: boolean; needsKey: boolean; hasKey: boolean; note?: string; free?: boolean; subId?: string;
}
