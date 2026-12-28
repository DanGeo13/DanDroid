// Per-device look: text size and theme. Saved on this device only, so your
// phone and PC can each have their own size.
export interface Appearance {
  scale: number;
  theme: "system" | "light" | "dark";
  /** Which set of sizes the scale was chosen for. */
  sizes?: number;
}
const KEY = "mausdroid.appearance";
/** 2: the smaller chat text Dan asked for on 28 Dec 2026. A bigger size saved before it goes back to Default once. */
const SIZES = 2;
const DEFAULT: Appearance = { scale: 1, theme: "system", sizes: SIZES };

export function loadAppearance(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!saved) return DEFAULT;
    const a: Appearance = { ...DEFAULT, ...saved, sizes: SIZES };
    if (saved.sizes !== SIZES) {
      a.scale = Math.min(1, a.scale);
      localStorage.setItem(KEY, JSON.stringify(a));
    }
    return a;
  } catch {
    return DEFAULT;
  }
}

export function applyAppearance(a: Appearance) {
  const root = document.documentElement;
  root.style.setProperty("--scale", String(a.scale));
  // Big text on a narrow phone: the few places that need another layout follow this (app.css).
  const tight = () => root.toggleAttribute("data-tight", root.clientWidth / (16 * a.scale) < 20);
  tight();
  window.onresize = tight;
  if (a.theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", a.theme);
}

export function saveAppearance(a: Appearance) {
  applyAppearance(a);
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {
    /* private mode: still applies for this visit */
  }
}

export const TEXT_SIZES: { label: string; scale: number }[] = [
  { label: "Small", scale: 0.9 },
  { label: "Default", scale: 1 },
  { label: "Large", scale: 1.15 },
  { label: "Extra large", scale: 1.3 },
  { label: "Huge", scale: 1.5 },
];
