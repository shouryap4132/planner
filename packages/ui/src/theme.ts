import { THEME_PREFERENCES, type ResolvedTheme, type ThemePreference } from "@pc/shared-types";

export const THEME_STORAGE_KEY = "pc-theme";
const QUERY = "(prefers-color-scheme: dark)";

export function isThemePreference(v: unknown): v is ThemePreference {
  return typeof v === "string" && (THEME_PREFERENCES as readonly string[]).includes(v);
}

export function systemTheme(): ResolvedTheme {
  return typeof matchMedia !== "undefined" && matchMedia(QUERY).matches ? "dark" : "light";
}

export function resolveTheme(pref: ThemePreference, system: ResolvedTheme = systemTheme()): ResolvedTheme {
  return pref === "system" ? system : pref;
}

/** Last preference seen on this device, used for a flash-free first paint before the profile loads. */
export function readCachedPreference(): ThemePreference {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(v) ? v : "system";
  } catch {
    return "system";
  }
}

export function cachePreference(pref: ThemePreference) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    /* storage unavailable (private mode): the profile is still the source of truth */
  }
}

let transitionTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Applies a resolved theme to <html>. Always synchronous (a CSS-variable swap, no React re-render),
 * so the theme is correct immediately even in a background window. `animate` adds a brief color
 * cross-fade via a temporary class rather than View Transitions, whose callback can stall when
 * the page is not painting.
 */
export function applyTheme(theme: ResolvedTheme, opts: { animate?: boolean } = {}) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  if (root.classList.contains("dark") === (theme === "dark")) return;
  if (opts.animate) {
    root.classList.add("theme-transition");
    clearTimeout(transitionTimer);
    transitionTimer = setTimeout(() => root.classList.remove("theme-transition"), 220);
  }
  root.classList.toggle("dark", theme === "dark");
}

/** Calls back whenever the OS/browser theme changes. Returns an unsubscribe function. */
export function onSystemThemeChange(cb: (t: ResolvedTheme) => void): () => void {
  if (typeof matchMedia === "undefined") return () => {};
  const mq = matchMedia(QUERY);
  const handler = () => cb(mq.matches ? "dark" : "light");
  mq.addEventListener("change", handler);
  return () => mq.removeEventListener("change", handler);
}
