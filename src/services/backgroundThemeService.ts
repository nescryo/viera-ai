import {
  DEFAULT_BACKGROUND_THEME_ID,
  isBackgroundThemeId,
  type BackgroundThemeId,
} from '../data/backgroundThemes';

const BACKGROUND_THEME_STORAGE_KEY = 'viera_background_theme';

/** Read the locally saved background theme, falling back to the default Minimal Dark theme. */
export function getSavedBackgroundTheme(): BackgroundThemeId {
  try {
    const raw = localStorage.getItem(BACKGROUND_THEME_STORAGE_KEY);
    if (raw && isBackgroundThemeId(raw)) {
      return raw;
    }
    return DEFAULT_BACKGROUND_THEME_ID;
  } catch {
    return DEFAULT_BACKGROUND_THEME_ID;
  }
}

/**
 * Persist the selected background theme on this device.
 * Removes the storage entry when reset to the default theme and returns the effective theme ID.
 */
export function saveBackgroundTheme(themeId: BackgroundThemeId): BackgroundThemeId {
  const effective: BackgroundThemeId = isBackgroundThemeId(themeId)
    ? themeId
    : DEFAULT_BACKGROUND_THEME_ID;

  try {
    if (effective === DEFAULT_BACKGROUND_THEME_ID) {
      localStorage.removeItem(BACKGROUND_THEME_STORAGE_KEY);
    } else {
      localStorage.setItem(BACKGROUND_THEME_STORAGE_KEY, effective);
    }
  } catch {
    console.warn('[Viera] Could not save background theme.');
  }

  return effective;
}
