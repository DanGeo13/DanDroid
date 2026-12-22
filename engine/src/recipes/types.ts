export interface SlotSpec {
  name: string;
  kind: "date" | "place" | "person" | "number" | "text";
  required: boolean;
}
export type Slots = Record<string, string | number | { from: string; days: number; label: string }>;
export const changes = ["phone-notifications", "reply-desk", "todos"] as const;
export interface Recipe {
  id: string;
  botId: string;
  title: string;
  match: { examples: string[]; keywords: string[]; minScore: number };
  slots: SlotSpec[];
  source: string;
  tools: string[];
  hosts: string[];
  freshness?: { minutes?: number; untilEvent?: (typeof changes)[number] };
  stats: { runs: number; ok: number; failsInARow: number; lastRunAt?: string; lastOkAt?: string; aiCallsSaved: number };
  createdAt: string;
  needsRewrite?: string;
  disabled?: boolean;
  /** Learned recipes never apply held effects. */
  readOnly?: boolean;
}
