export const FAMILIES = {
  lfm: "LFM2-2.6B",
  qwen: "Qwen3.5-4B",
  granite: "Granite 4.1 3B",
  phi: "Phi-4 Mini Reasoning",
  gemma: "Gemma 4 E2B",
} as const;
export type Family = keyof typeof FAMILIES;

export const ROUTES = {
  simple: { label: "Quick conversation", level: 1, families: ["lfm", "qwen"] },
  complex: { label: "Detailed conversation", level: 2, families: ["qwen", "lfm"] },
  plan: { label: "Multi-step planning", level: 3, families: ["qwen", "phi"] },
  logic: { label: "Logical analysis", level: 2, families: ["phi", "qwen"] },
  calendar: { label: "Calendar coordination", level: 2, families: ["granite", "qwen"] },
  email: { label: "Email organisation", level: 2, families: ["granite", "lfm"] },
  finance: { label: "Financial analysis", level: 3, families: ["phi", "qwen"] },
  tools: { label: "Choosing tools", level: 2, families: ["granite", "qwen"] },
  image: { label: "Interpreting an image", level: 2, families: ["gemma", "qwen"] },
  website: { label: "Interpreting a website", level: 2, families: ["gemma", "granite"] },
  monitor: { label: "Checking for updates", level: 1, families: ["lfm", "qwen"] },
  verify: { label: "Independent verification", level: 4, families: ["phi", "granite"] },
  recover: { label: "Investigating a failure", level: 3, families: ["qwen", "phi"] },
  summary: { label: "Summarising", level: 1, families: ["lfm", "qwen"] },
} as const satisfies Record<string, { label: string; level: number; families: readonly Family[] }>;
export type Intent = keyof typeof ROUTES;

/** "Ask ChatGPT …" (or its program's name, Codex): sends the text to your ChatGPT subscription. Claude Code was removed in 0.17.87. */
export const EXTERNAL_REQUEST = /^\s*(?:please\s+)?(?:ask|use|switch to)\s+(chatgpt|codex)\b/i;

export function classifyExpert(text: string, images: boolean): Intent {
  if (images) return "image";
  if (/\b(recover|failed|failure|went wrong|didn.t work|stopped working)\b/i.test(text)) return "recover";
  if (/\b(double.check|verify|validate|are you sure)\b/i.test(text)) return "verify";
  if (/\b(bill|bills|payment|payments|budget|payday|financial|afford)\b/i.test(text)) return "finance";
  if (/\b(summari[sz]e|summary|recap)\b/i.test(text)) return "summary";
  if (/\b(calendar|meeting|appointment|schedule conflict|duplicate event)\b/i.test(text)) return "calendar";
  if (/\b(mail|inbox|emails?|gmail)\b/i.test(text)) return "email";
  if (/\b(plan|trade.off|compare|options|multi.step)\b/i.test(text)) return "plan";
  if (/\b(prove|logic|reasoning|deduce|contradiction)\b/i.test(text)) return "logic";
  if (/https?:\/\/|\b(web ?page|website)\b/i.test(text)) return "website";
  if (/\b(weather|transport|traffic|disruptions?|journeys?)\b/i.test(text)) return "monitor";
  if (/\b(tools?|look up|search|find|remember|extract)\b/i.test(text)) return "tools";
  return text.length <= 160 && text.trim().split(/\s+/).length <= 12 ? "simple" : "complex";
}

export const reviewRequired = (text: string, intent: Intent) =>
  ROUTES[intent].level === 4 ||
  /\b(send|delete|cancel|transfer|buy|purchase|pay|book|move|reschedule|approve|publish|change|create|add|remove|update|edit|execute|sign|commit|invest|submit)\b/i.test(text);

export interface ExpertCandidate {
  id: string;
  family: Family;
  size: number;
  enabled: boolean;
  text: boolean;
  vision: boolean;
  tools: boolean;
  scores?: Partial<Record<Intent, number>>;
}

export function rankExperts(input: {
  intent: Intent;
  needsTools: boolean;
  needsVision: boolean;
  availableBytes: number;
  maxBytes: number;
  batteryPct?: number;
  charging?: boolean;
  thermalStatus?: number;
  loaded?: string | null;
  manual?: string;
  preferred?: Family;
  models: ExpertCandidate[];
}): ExpertCandidate[] {
  if ((input.thermalStatus ?? 0) >= 3) return [];
  const preferred: readonly Family[] = input.preferred
    ? [input.preferred, ...ROUTES[input.intent].families]
    : ROUTES[input.intent].families;
  const eco = ((input.batteryPct ?? 100) < 25 && !input.charging) || (input.thermalStatus ?? 0) >= 2;
  const rank = (model: ExpertCandidate) => {
    const position = preferred.indexOf(model.family);
    const suitability = position < 0 ? 0 : position === 0 ? 20 : 12;
    return suitability + 0.65 * (model.scores?.[input.intent] ?? 50) + (model.id === input.loaded ? 7 : 0)
      - (eco ? 9 : 2) * model.size / 2 ** 30;
  };
  return input.models.filter((model) =>
    model.enabled && model.text && (!input.needsVision || model.vision) &&
    (!input.needsTools || model.tools) && (!input.manual || model.id === input.manual) &&
    model.size + 768 * 2 ** 20 <= Math.min(input.maxBytes, input.availableBytes - 768 * 2 ** 20),
  ).sort((a, b) => rank(b) - rank(a) || a.id.localeCompare(b.id));
}

export function identifyFamily(metadata: Record<string, unknown>, filename: string): Family | undefined {
  const architecture = String(metadata["general.architecture"] ?? "").toLowerCase();
  const model = [metadata["general.name"], metadata["general.basename"], metadata["general.size_label"], filename].join(" ").toLowerCase();
  if (/^qwen35(?:moe)?$/.test(architecture) && /\b4\s*b\b/.test(model)) return "qwen";
  if (architecture.startsWith("granite") && /\b4[. _-]1\b/.test(model) && /\b3\s*b\b/.test(model)) return "granite";
  if (architecture.startsWith("phi") && /phi[-_ ]?4\b/.test(model) && /mini/.test(model) && /reasoning/.test(model)) return "phi";
  if (architecture === "gemma4" && /\be2b\b/.test(model)) return "gemma";
  if (architecture === "lfm2" && /\b2[. _-]6\s*b\b/.test(model)) return "lfm";
}
