export interface WorldEntry {
  source: string;
  retrievedAt: string;
  freshForMs: number;
  verification: "verified" | "reported";
  permissions: string[];
  uncertainties: string[];
  data: unknown;
}

export class WorldState {
  private entries = new Map<string, WorldEntry>();

  observe(source: string, data: unknown, options: Pick<WorldEntry, "freshForMs" | "verification" | "permissions" | "uncertainties">) {
    this.entries.set(source, { source, data, retrievedAt: new Date().toISOString(), ...options });
  }

  snapshot(at = Date.now()) {
    return [...this.entries.values()].filter((e) => at - Date.parse(e.retrievedAt) <= e.freshForMs);
  }
}

export interface Handover {
  objective: string;
  context: WorldEntry[];
  constraints: string[];
  completed: string[];
  outstanding: string[];
  proposal?: string;
  uncertainties: string[];
}

export function reviewAdvice(primary: string, independent: string | undefined, required: boolean): string {
  if (!independent) return required ? `${primary}\n\nIndependent verification was unavailable. Treat this as preliminary advice.` : primary;
  return `### Proposed answer\n\n${primary}\n\n### Independent assessment\n\n${independent}\n\nBoth assessments were generated separately. Confirm any disagreement before acting.`;
}
