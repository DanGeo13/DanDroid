export const tiers = ["quick", "everyday", "hard", "deep"] as const;
export type Tier = typeof tiers[number];
export interface RequestSignals {
  text: string;
  promptTokens: number;
  requestTokens?: number;
  attachments: { kind: string; bytes: number }[];
  tools: { name: string; acts: boolean }[];
  surface: "chat" | "voice-call" | "assistant-popup" | "routine" | "background" | "decision";
  routineId?: string;
  retries: number;
  userHint?: "faster" | "harder";
}
export interface RouteChoice {
  tier: Tier;
  model: string;
  effort?: string;
  reason: string;
  score: number;
  escalateTo?: Tier;
}
