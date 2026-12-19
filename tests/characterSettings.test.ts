import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Persona } from '../src/types';
import type { SavedMemoryItem } from '../src/services/memory/memoryTypes';
import {
  MAX_CHARACTER_NAME_CHARS,
  getCustomCharacterName,
  normalizeCharacterName,
  saveCustomCharacterName,
} from '../src/services/characterNameService';
import {
  areAllMemoryEnabled,
  buildMasterMemoryPatch,
  countMemoriesByCategory,
  filterSavedMemories,
  isAnyMemoryEnabled,
} from '../src/components/ui/settings/characterMemoryConfig';
import { buildChatSystemPrompt } from '../src/services/aiService';

const storage = new Map<string, string>();

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});

function makeMemory(
  id: string,
  content: string,
  category: SavedMemoryItem['category'],
  source: SavedMemoryItem['source'] = 'manual'
): SavedMemoryItem {
  return {
    id,
    characterId: 'deepseek-chan',
    content,
    category,
    source,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

const samplePersona: Persona = {
  id: 'deepseek-chan',
  name: 'DeepSeek-chan',
  defaultName: 'DeepSeek-chan',
  tagline: 'Maid companion',
  greeting: 'Hello!',
  systemPrompt: 'DeepSeek-chan is a devoted companion.',
  avatarUrl: '/avatar.png',
  voice: { pitch: 1, rate: 1, lang: 'en-US' },
  category: 'Original',
};

describe('characterNameService', () => {
  it('normalizes whitespace, enforces max length, and falls back to default name', () => {
    expect(normalizeCharacterName('   Mina   Chan  ', 'DeepSeek-chan')).toBe('Mina Chan');
    expect(normalizeCharacterName('   ', 'DeepSeek-chan')).toBe('DeepSeek-chan');
    const longName = 'A'.repeat(MAX_CHARACTER_NAME_CHARS + 12);
    expect(normalizeCharacterName(longName, 'DeepSeek-chan')).toHaveLength(MAX_CHARACTER_NAME_CHARS);
  });

  it('persists custom names and clears storage when reset to default or blank', () => {
    expect(getCustomCharacterName('deepseek-chan')).toBeNull();
    expect(saveCustomCharacterName('deepseek-chan', '  Aoi  ', 'DeepSeek-chan')).toBe('Aoi');
    expect(storage.get('viera_custom_name_deepseek-chan')).toBe('Aoi');
    expect(getCustomCharacterName('deepseek-chan')).toBe('Aoi');

    expect(saveCustomCharacterName('deepseek-chan', 'DeepSeek-chan', 'DeepSeek-chan')).toBe(
      'DeepSeek-chan'
    );
    expect(storage.has('viera_custom_name_deepseek-chan')).toBe(false);

    saveCustomCharacterName('deepseek-chan', 'Aoi', 'DeepSeek-chan');
    expect(saveCustomCharacterName('deepseek-chan', '   ', 'DeepSeek-chan')).toBe('DeepSeek-chan');
    expect(storage.has('viera_custom_name_deepseek-chan')).toBe(false);
  });

  it('handles storage read/write errors gracefully', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('denied'); },
    });

    expect(getCustomCharacterName('deepseek-chan')).toBeNull();
    expect(saveCustomCharacterName('deepseek-chan', 'Mina', 'DeepSeek-chan')).toBe('Mina');
    expect(warnSpy).toHaveBeenCalledOnce();
    warnSpy.mockRestore();
  });
});

describe('characterMemoryConfig', () => {
  it('aggregates and toggles all three long-term memory flags together', () => {
    expect(buildMasterMemoryPatch(true)).toEqual({
      referenceSavedMemories: true,
      autoSaveMemories: true,
      referenceChatHistory: true,
    });
    expect(buildMasterMemoryPatch(false)).toEqual({
      referenceSavedMemories: false,
      autoSaveMemories: false,
      referenceChatHistory: false,
    });

    const allOn = {
      referenceSavedMemories: true,
      autoSaveMemories: true,
      referenceChatHistory: true,
    };
    const partial = {
      referenceSavedMemories: true,
      autoSaveMemories: false,
      referenceChatHistory: false,
    };
    const allOff = {
      referenceSavedMemories: false,
      autoSaveMemories: false,
      referenceChatHistory: false,
    };

    expect(isAnyMemoryEnabled(allOn)).toBe(true);
    expect(areAllMemoryEnabled(allOn)).toBe(true);

    expect(isAnyMemoryEnabled(partial)).toBe(true);
    expect(areAllMemoryEnabled(partial)).toBe(false);

    expect(isAnyMemoryEnabled(allOff)).toBe(false);
    expect(areAllMemoryEnabled(allOff)).toBe(false);
  });

  it('counts and filters saved memories by category and search text', () => {
    const items = [
      makeMemory('1', 'Name is Ren', 'profile'),
      makeMemory('2', 'Prefers concise answers', 'instruction', 'auto'),
      makeMemory('3', 'Building Viera in TypeScript', 'project', 'auto'),
    ];

    expect(countMemoriesByCategory(items)).toEqual({
      profile: 1,
      preference: 0,
      project: 1,
      relationship: 0,
      instruction: 1,
    });

    expect(filterSavedMemories(items, '', 'all').map((m) => m.id)).toEqual(['1', '2', '3']);
    expect(filterSavedMemories(items, '', 'project').map((m) => m.id)).toEqual(['3']);
    expect(filterSavedMemories(items, 'about you', 'all').map((m) => m.id)).toEqual(['1']);
    expect(filterSavedMemories(items, 'profile', 'all').map((m) => m.id)).toEqual(['1']);
    expect(filterSavedMemories(items, 'concise', 'instruction').map((m) => m.id)).toEqual(['2']);
    expect(filterSavedMemories(items, 'concise', 'project')).toEqual([]);
  });
});

describe('buildChatSystemPrompt character name override', () => {
  const apiConfig = { baseUrl: 'https://openrouter.ai/api/v1', model: 'test-model' };

  it('omits the rename directive when the default character name is active', () => {
    const prompt = buildChatSystemPrompt(samplePersona, apiConfig);
    expect(prompt).not.toContain('Your current name is');
  });

  it('adds a name override directive when the character is renamed', () => {
    const renamed: Persona = { ...samplePersona, name: 'Aoi' };
    const prompt = buildChatSystemPrompt(renamed, apiConfig);
    expect(prompt).toContain(
      'Your current name is Aoi. Use Aoi when referring to yourself instead of DeepSeek-chan.'
    );
  });
});
