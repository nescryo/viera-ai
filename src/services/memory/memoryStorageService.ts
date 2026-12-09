import {
  DEFAULT_MEMORY_SETTINGS,
  SAVED_MEMORY_CATEGORIES,
  type MemorySettings,
  type SavedMemoryCategory,
  type SavedMemoryItem,
  type SavedMemorySource,
} from './memoryTypes';

const VALID_CATEGORIES = new Set<string>(SAVED_MEMORY_CATEGORIES);

function getMemoriesKey(userId: string): string {
  return `viera_saved_memories_${userId}`;
}

function getMemorySettingsKey(userId: string): string {
  return `viera_memory_settings_${userId}`;
}

function isValidMemoryItem(raw: unknown): raw is SavedMemoryItem {
  if (!raw || typeof raw !== 'object') return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    typeof item.characterId === 'string' &&
    item.characterId.length > 0 &&
    typeof item.content === 'string' &&
    item.content.trim().length > 0 &&
    typeof item.createdAt === 'number' &&
    Number.isFinite(item.createdAt) &&
    typeof item.updatedAt === 'number' &&
    Number.isFinite(item.updatedAt)
  );
}

function sanitizeStoredItem(raw: SavedMemoryItem): SavedMemoryItem {
  const category: SavedMemoryCategory = VALID_CATEGORIES.has(raw.category)
    ? raw.category
    : 'profile';
  const source: SavedMemorySource = raw.source === 'auto' ? 'auto' : 'manual';
  const sanitized: SavedMemoryItem = {
    id: raw.id,
    characterId: raw.characterId,
    content: raw.content,
    category,
    source,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
  if (typeof raw.sourceSessionId === 'string' && raw.sourceSessionId.length > 0) {
    sanitized.sourceSessionId = raw.sourceSessionId;
  }
  return sanitized;
}

/**
 * Generates a unique identifier for a saved memory item or mutation batch.
 */
export function createMemoryId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `mem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Loads all saved memories across all characters for a given `userId` (including `GUEST_USER_ID`).
 */
export function getSavedMemories(userId: string): SavedMemoryItem[] {
  if (!userId) return [];
  try {
    const raw = localStorage.getItem(getMemoriesKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidMemoryItem).map(sanitizeStoredItem);
  } catch (err) {
    console.warn('[Viera Saved Memory] Failed to load saved memories.', err);
    return [];
  }
}

/**
 * Loads saved memories filtered to a single `characterId`, sorted newest-updated first.
 */
export function getCharacterMemories(userId: string, characterId: string): SavedMemoryItem[] {
  if (!userId || !characterId) return [];
  return getSavedMemories(userId)
    .filter((item) => item.characterId === characterId)
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

/**
 * Persists the user's full saved memory collection to `localStorage`.
 */
export function saveSavedMemories(userId: string, items: SavedMemoryItem[]): void {
  if (!userId) return;
  try {
    localStorage.setItem(getMemoriesKey(userId), JSON.stringify(items));
  } catch (err) {
    console.warn('[Viera Saved Memory] Failed to persist saved memories.', err);
  }
}

/**
 * Reads per-user Saved Memory settings, falling back to `DEFAULT_MEMORY_SETTINGS`.
 */
export function getMemorySettings(userId: string): MemorySettings {
  if (!userId) return { ...DEFAULT_MEMORY_SETTINGS };
  try {
    const raw = localStorage.getItem(getMemorySettingsKey(userId));
    if (!raw) return { ...DEFAULT_MEMORY_SETTINGS };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_MEMORY_SETTINGS };
    const obj = parsed as Record<string, unknown>;
    return {
      referenceSavedMemories:
        typeof obj.referenceSavedMemories === 'boolean'
          ? obj.referenceSavedMemories
          : DEFAULT_MEMORY_SETTINGS.referenceSavedMemories,
      autoSaveMemories:
        typeof obj.autoSaveMemories === 'boolean'
          ? obj.autoSaveMemories
          : DEFAULT_MEMORY_SETTINGS.autoSaveMemories,
      referenceChatHistory:
        typeof obj.referenceChatHistory === 'boolean'
          ? obj.referenceChatHistory
          : DEFAULT_MEMORY_SETTINGS.referenceChatHistory,
    };
  } catch (err) {
    console.warn('[Viera Saved Memory] Failed to load memory settings.', err);
    return { ...DEFAULT_MEMORY_SETTINGS };
  }
}

/**
 * Persists per-user Saved Memory settings to `localStorage`.
 */
export function saveMemorySettings(userId: string, settings: MemorySettings): void {
  if (!userId) return;
  try {
    localStorage.setItem(getMemorySettingsKey(userId), JSON.stringify(settings));
  } catch (err) {
    console.warn('[Viera Saved Memory] Failed to persist memory settings.', err);
  }
}
