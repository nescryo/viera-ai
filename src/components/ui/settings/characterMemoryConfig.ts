import type { SelectOption } from '../forms/Select';
import {
  SAVED_MEMORY_CATEGORIES,
  type MemorySettings,
  type SavedMemoryCategory,
  type SavedMemoryItem,
  type SavedMemorySource,
} from '../../../services/memory/memoryTypes';

export interface MemoryCategoryMeta {
  label: string;
  hint: string;
}

export const MEMORY_CATEGORY_META: Record<SavedMemoryCategory, MemoryCategoryMeta> = {
  profile: {
    label: 'About you',
    hint: 'Name, background, and basics',
  },
  preference: {
    label: 'Preferences',
    hint: 'Likes, dislikes, and habits',
  },
  project: {
    label: 'Projects',
    hint: 'Things you are working on',
  },
  relationship: {
    label: 'Relationship',
    hint: 'How you two interact',
  },
  instruction: {
    label: 'Instructions',
    hint: 'How you prefer replies',
  },
};

export const MEMORY_CATEGORY_OPTIONS: SelectOption<SavedMemoryCategory>[] =
  SAVED_MEMORY_CATEGORIES.map((category) => ({
    id: category,
    label: MEMORY_CATEGORY_META[category].label,
    tag: MEMORY_CATEGORY_META[category].hint,
  }));

export const MEMORY_SOURCE_META: Record<SavedMemorySource, { label: string; tooltip: string }> = {
  auto: {
    label: 'From chat',
    tooltip: 'Saved automatically from your conversations',
  },
  manual: {
    label: 'Added by you',
    tooltip: 'Added or edited manually',
  },
};

export type MemoryCategoryFilter = SavedMemoryCategory | 'all';

/** True when at least one long-term memory capability is enabled. */
export function isAnyMemoryEnabled(settings: MemorySettings): boolean {
  return (
    settings.referenceSavedMemories ||
    settings.autoSaveMemories ||
    settings.referenceChatHistory
  );
}

/** True when all three long-term memory capabilities are enabled together. */
export function areAllMemoryEnabled(settings: MemorySettings): boolean {
  return (
    settings.referenceSavedMemories &&
    settings.autoSaveMemories &&
    settings.referenceChatHistory
  );
}

/** Build a settings patch that toggles all three long-term memory features together. */
export function buildMasterMemoryPatch(enabled: boolean): Partial<MemorySettings> {
  return {
    referenceSavedMemories: enabled,
    autoSaveMemories: enabled,
    referenceChatHistory: enabled,
  };
}

/** Count saved notes per category for filter chip badges. */
export function countMemoriesByCategory(
  items: readonly SavedMemoryItem[]
): Record<SavedMemoryCategory, number> {
  const counts: Record<SavedMemoryCategory, number> = {
    profile: 0,
    preference: 0,
    project: 0,
    relationship: 0,
    instruction: 0,
  };
  for (const item of items) {
    counts[item.category] += 1;
  }
  return counts;
}

/** Filter saved notes by selected category and case-insensitive search text. */
export function filterSavedMemories(
  items: readonly SavedMemoryItem[],
  searchQuery: string,
  selectedCategory: MemoryCategoryFilter
): SavedMemoryItem[] {
  const q = searchQuery.trim().toLowerCase();
  return items.filter((item) => {
    if (selectedCategory !== 'all' && item.category !== selectedCategory) {
      return false;
    }
    if (!q) return true;
    return (
      item.content.toLowerCase().includes(q) ||
      MEMORY_CATEGORY_META[item.category].label.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q)
    );
  });
}
