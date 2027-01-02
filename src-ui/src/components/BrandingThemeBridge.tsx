import { useEffect } from 'react';
import { useBranding } from '../hooks/useBranding';
import {
  applyBrandingTheme,
  BRANDING_NAME_STORAGE_KEY,
  BRANDING_THEME_STORAGE_KEY,
  logBrandingThemeViolations,
  resolveBrandingTheme,
} from '../lib/branding-theme';

function writeCache(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage is a boot-time convenience only; the live theme still applies.
  }
}

/**
 * Applies the branding provider's white-label theme to the theme-scope
 * element once `/api/branding` answers, and whenever it changes. `main.tsx`
 * applies the cached copy before the first render; this replaces it with the
 * server's current answer. While the query is loading or has failed, the
 * cached theme stays as it is. The name is kept the same way (`useBranding`).
 */
export function BrandingThemeBridge(): null {
  const { appName, theme, loaded } = useBranding();

  useEffect(() => {
    if (!loaded) return;
    const { overrides, violations } = resolveBrandingTheme(theme);
    logBrandingThemeViolations(violations);
    const hasOverrides = Boolean(overrides.dark || overrides.light);
    applyBrandingTheme(
      document.documentElement,
      hasOverrides ? overrides : null,
    );
    // Only the validated result is cached, never the raw provider payload.
    writeCache(
      BRANDING_THEME_STORAGE_KEY,
      hasOverrides ? JSON.stringify(overrides) : null,
    );
  }, [theme, loaded]);

  useEffect(() => {
    if (loaded)
      writeCache(
        BRANDING_NAME_STORAGE_KEY,
        appName === 'Station' ? null : appName,
      );
  }, [appName, loaded]);

  return null;
}
