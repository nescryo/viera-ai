import type {
  MemorySettings,
  SavedMemoryItem,
  SavedMemorySource,
} from '../../../services/memory/memoryTypes';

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

/** Filter saved notes by case-insensitive search text. */
export function filterSavedMemories(
  items: readonly SavedMemoryItem[],
  searchQuery: string
): SavedMemoryItem[] {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter((item) => item.content.toLowerCase().includes(q));
}
