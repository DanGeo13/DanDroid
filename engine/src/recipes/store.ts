import { emit } from "../events.ts";
import { deleted } from "./attempts.ts";
import { scriptProblem } from "../task-code/safety.ts";
import { collection } from "../store.ts";
import { scriptState } from "../task-code/state.ts";
import { forget } from "./fresh.ts";
import type { Recipe } from "./types.ts";

const recipes = collection<Recipe[]>("recipes", []);
export const list = (botId?: string) => recipes.get().filter((r) => botId === undefined || r.botId === botId);
export const get = (id: string) => recipes.get().find((r) => r.id === id);

export function add(r: Recipe) {
  if (recipes.get().length >= 100) throw new Error("Already saved 100 recipes. Remove one first.");
  const problem = scriptProblem(r.source);
  if (problem) throw new Error(problem);
  if (get(r.id)) throw new Error("Recipe already exists");
  recipes.update((all) => all.push(r));
  emit("learned.changed");
  return r;
}

export function update(id: string, patch: Partial<Recipe>) {
  const old = get(id);
  if (!old) return;
  const problem = patch.source !== undefined && scriptProblem(patch.source);
  if (problem) throw new Error(problem);
  if (patch.tools || patch.hosts || patch.source !== undefined)
    scriptState.update((all) => {
      delete all["recipe:" + id];
    });
  const next = { ...old, ...patch, id, botId: old.botId };
  recipes.update((all) => {
    all[all.indexOf(old)] = next;
  });
  if (Object.keys(patch).some((k) => k !== "stats" && k !== "needsRewrite")) forget(id);
  emit("learned.changed");
  return next;
}

export function remove(id: string) {
  const old = get(id);
  if (old) deleted(old.match.examples);
  recipes.set(recipes.get().filter((r) => r.id !== id));
  scriptState.update((all) => {
    delete all["recipe:" + id];
  });
  forget(id);
  emit("learned.changed");
}
