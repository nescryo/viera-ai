import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKGROUND_THEMES,
  DEFAULT_BACKGROUND_THEME_ID,
  getBackgroundThemeById,
  isBackgroundThemeId,
  type BackgroundThemeId,
} from '../src/data/backgroundThemes';
import {
  getSavedBackgroundTheme,
  saveBackgroundTheme,
} from '../src/services/backgroundThemeService';

const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});

describe('backgroundThemes catalog', () => {
  it('defines unique presets starting with the default minimal-dark theme', () => {
    expect(BACKGROUND_THEMES.length).toBeGreaterThanOrEqual(6);
    expect(DEFAULT_BACKGROUND_THEME_ID).toBe('minimal-dark');
    expect(BACKGROUND_THEMES[0].id).toBe(DEFAULT_BACKGROUND_THEME_ID);

    const ids = BACKGROUND_THEMES.map((theme) => theme.id);
    expect(new Set(ids).size).toBe(ids.length);

    for (const theme of BACKGROUND_THEMES) {
      expect(theme.name.trim().length).toBeGreaterThan(0);
      expect(theme.description.trim().length).toBeGreaterThan(0);
      expect(theme.previewGradient.trim().length).toBeGreaterThan(0);
      expect(theme.previewGlow.trim().length).toBeGreaterThan(0);
    }
  });

  it('validates theme IDs and falls back to minimal-dark for unknown values', () => {
    for (const theme of BACKGROUND_THEMES) {
      expect(isBackgroundThemeId(theme.id)).toBe(true);
      expect(getBackgroundThemeById(theme.id).id).toBe(theme.id);
    }

    expect(isBackgroundThemeId('')).toBe(false);
    expect(isBackgroundThemeId('unknown-theme')).toBe(false);
    expect(getBackgroundThemeById(undefined).id).toBe(DEFAULT_BACKGROUND_THEME_ID);
    expect(getBackgroundThemeById(null).id).toBe(DEFAULT_BACKGROUND_THEME_ID);
    expect(getBackgroundThemeById('invalid-id').id).toBe(DEFAULT_BACKGROUND_THEME_ID);
  });
});

describe('backgroundThemeService', () => {
  it('defaults to minimal-dark when nothing or an invalid value is stored', () => {
    expect(getSavedBackgroundTheme()).toBe(DEFAULT_BACKGROUND_THEME_ID);

    storage.set('viera_background_theme', 'not-a-real-theme');
    expect(getSavedBackgroundTheme()).toBe(DEFAULT_BACKGROUND_THEME_ID);
  });

  it('persists non-default themes and removes storage when reset to default', () => {
    expect(saveBackgroundTheme('deep-sea')).toBe('deep-sea');
    expect(storage.get('viera_background_theme')).toBe('deep-sea');
    expect(getSavedBackgroundTheme()).toBe('deep-sea');

    expect(saveBackgroundTheme('sakura-bloom')).toBe('sakura-bloom');
    expect(getSavedBackgroundTheme()).toBe('sakura-bloom');

    expect(saveBackgroundTheme('minimal-dark')).toBe('minimal-dark');
    expect(storage.has('viera_background_theme')).toBe(false);
    expect(getSavedBackgroundTheme()).toBe('minimal-dark');
  });

  it('normalizes invalid runtime theme values back to default', () => {
    storage.set('viera_background_theme', 'emerald-grove');
    const saved = saveBackgroundTheme('corrupted' as BackgroundThemeId);
    expect(saved).toBe(DEFAULT_BACKGROUND_THEME_ID);
    expect(storage.has('viera_background_theme')).toBe(false);
  });

  it('handles storage read and write errors gracefully', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('denied'); },
    });

    expect(getSavedBackgroundTheme()).toBe(DEFAULT_BACKGROUND_THEME_ID);
    expect(saveBackgroundTheme('sunset-dusk')).toBe('sunset-dusk');
    expect(warnSpy).toHaveBeenCalledOnce();
    warnSpy.mockRestore();
  });
});
