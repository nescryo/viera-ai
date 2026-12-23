import { readFileSync } from 'node:fs';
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

const REQUIRED_CHAT_THEME_TOKENS = [
  '--chat-bubble-ai-bg',
  '--chat-bubble-ai-bg-solid',
  '--chat-bubble-ai-border',
  '--chat-bubble-user-bg',
  '--chat-bubble-user-bg-solid',
  '--chat-bubble-user-border',
  '--chat-bubble-narrative',
  '--chat-input-bg',
  '--chat-input-bg-solid',
  '--chat-input-border',
  '--chat-input-focus-border',
  '--chat-send-bg',
  '--chat-send-hover-bg',
] as const;

describe('backgroundThemes CSS chat palettes', () => {
  it('defines default chat tokens on .app-container in App.css', () => {
    const appCss = readFileSync(new URL('../src/App.css', import.meta.url), 'utf8');
    const match = appCss.match(/\.app-container\s*\{([\s\S]*?)\}/);
    expect(match).not.toBeNull();
    const block = match?.[1] ?? '';

    for (const token of REQUIRED_CHAT_THEME_TOKENS) {
      expect(block).toContain(`${token}:`);
    }
  });

  it('defines chat token overrides for every non-default theme in backgroundThemes.css', () => {
    const themesCss = readFileSync(
      new URL('../src/styles/backgroundThemes.css', import.meta.url),
      'utf8'
    );

    for (const theme of BACKGROUND_THEMES) {
      if (theme.id === DEFAULT_BACKGROUND_THEME_ID) continue;
      const escapedId = theme.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const blockPattern = new RegExp(
        `\\.app-container\\[data-bg-theme='${escapedId}'\\]\\s*\\{([\\s\\S]*?)\\}`
      );
      const match = themesCss.match(blockPattern);
      expect(match, `Missing CSS block for theme "${theme.id}"`).not.toBeNull();
      const block = match?.[1] ?? '';

      for (const token of REQUIRED_CHAT_THEME_TOKENS) {
        expect(block, `Missing ${token} for theme "${theme.id}"`).toContain(`${token}:`);
      }
    }
  });
});
