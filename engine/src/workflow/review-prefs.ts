import { settings, updateSettings } from "../settings.ts";

type ReviewPrefs = { external: "explicit" | "blocked"; workflowReviewer?: "chatgpt" };

export function reviewPrefs(): ReviewPrefs {
  const saved = settings().experts;
  const prefs: ReviewPrefs = { external: saved?.external === "blocked" ? "blocked" : "explicit" };
  if (saved?.workflowReviewer === "claude" || saved?.workflowReviewer === "chatgpt") prefs.workflowReviewer = "chatgpt";
  return prefs;
}

export function superviseNew(): boolean {
  return settings().experts?.enabled === true || !!reviewPrefs().workflowReviewer;
}

export function saveReviewPrefs(input: { external?: ReviewPrefs["external"]; workflowReviewer?: "chatgpt" | "claude" | null }) {
  const prefs = reviewPrefs();
  if (input.external === "explicit" || input.external === "blocked") prefs.external = input.external;
  if (input.workflowReviewer === "claude" || input.workflowReviewer === "chatgpt") prefs.workflowReviewer = "chatgpt";
  if (input.workflowReviewer === null) delete prefs.workflowReviewer;
  updateSettings((s) => { s.experts = { enabled: s.experts?.enabled, ...prefs }; });
  return prefs;
}
