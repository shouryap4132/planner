// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { applyTheme, cachePreference, isThemePreference, readCachedPreference, resolveTheme } from "./theme.ts";

describe("theme", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
  });

  it("resolves 'system' using the OS preference and explicit choices as-is", () => {
    expect(resolveTheme("system", "dark")).toBe("dark");
    expect(resolveTheme("system", "light")).toBe("light");
    expect(resolveTheme("light", "dark")).toBe("light");
    expect(resolveTheme("dark", "light")).toBe("dark");
  });

  it("defaults to system and ignores corrupt cached values", () => {
    expect(readCachedPreference()).toBe("system");
    localStorage.setItem("pc-theme", "neon");
    expect(readCachedPreference()).toBe("system");
    cachePreference("dark");
    expect(readCachedPreference()).toBe("dark");
    expect(isThemePreference("light")).toBe(true);
  });

  it("toggles the dark class on <html> synchronously", () => {
    applyTheme("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.theme).toBe("dark");
    applyTheme("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
