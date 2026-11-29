/**
 * Imported first by each app entry so the correct theme is on <html> before React renders,
 * preventing a light flash on dark systems.
 */
import { applyTheme, readCachedPreference, resolveTheme } from "./theme.ts";

applyTheme(resolveTheme(readCachedPreference()));
