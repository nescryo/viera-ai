export type SavedMemoryCategory = 'memory';

export const DEFAULT_MEMORY_CATEGORY: SavedMemoryCategory = 'memory';

export const SAVED_MEMORY_CATEGORIES: readonly SavedMemoryCategory[] = [
  DEFAULT_MEMORY_CATEGORY,
] as const;

export type SavedMemorySource = 'auto' | 'manual';

export type SavedMemoryPriorityLevel = 'low' | 'normal' | 'high';

/** Internal numeric priority stored in backend/storage (1 = low, 2 = normal, 3 = high). */
export type SavedMemoryPriority = 1 | 2 | 3;

export const DEFAULT_MEMORY_PRIORITY: SavedMemoryPriority = 2;

export const MANUAL_MEMORY_PRIORITY: SavedMemoryPriority = 3;

export const MEMORY_PRIORITY_LEVELS: readonly SavedMemoryPriorityLevel[] = [
  'low',
  'normal',
  'high',
] as const;

export const MEMORY_PRIORITY_SCORE: Record<SavedMemoryPriorityLevel, SavedMemoryPriority> = {
  low: 1,
  normal: 2,
  high: 3,
};

/**
 * Parses a raw LLM, storage, or remote priority value (`low|normal|high` or `1|2|3`).
 * Returns `undefined` for missing, non-integer, or out-of-range values so callers can fall back safely.
 */
export function parseOptionalMemoryPriority(raw: unknown): SavedMemoryPriority | undefined {
  if (typeof raw === 'number') {
    if (raw === 1 || raw === 2 || raw === 3) {
      return raw;
    }
    return undefined;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().toLowerCase();
    if (cleaned === 'low' || cleaned === '1') return 1;
    if (cleaned === 'normal' || cleaned === '2') return 2;
    if (cleaned === 'high' || cleaned === '3') return 3;
  }
  return undefined;
}

/**
 * Normalizes a raw priority value into a valid `SavedMemoryPriority` (`1 | 2 | 3`).
 */
export function normalizeMemoryPriority(
  raw: unknown,
  fallback: SavedMemoryPriority = DEFAULT_MEMORY_PRIORITY
): SavedMemoryPriority {
  return parseOptionalMemoryPriority(raw) ?? fallback;
}

/**
 * Converts a stored numeric priority into its semantic LLM label (`low`, `normal`, or `high`).
 */
export function formatMemoryPriorityLevel(priority: SavedMemoryPriority): SavedMemoryPriorityLevel {
  if (priority === 3) return 'high';
  if (priority === 1) return 'low';
  return 'normal';
}

export interface SavedMemoryItem {
  id: string;
  characterId: string;
  content: string;
  category: SavedMemoryCategory;
  priority: SavedMemoryPriority;
  source: SavedMemorySource;
  sourceSessionId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface MemorySettings {
  referenceSavedMemories: boolean;
  autoSaveMemories: boolean;
  referenceChatHistory: boolean;
}

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
  referenceSavedMemories: true,
  autoSaveMemories: true,
  referenceChatHistory: true,
};

export type MemoryOperation =
  | { op: 'add'; content: string; category: SavedMemoryCategory; priority?: SavedMemoryPriority }
  | {
      op: 'update';
      id: string;
      content: string;
      category?: SavedMemoryCategory;
      priority?: SavedMemoryPriority;
    }
  | { op: 'delete'; id: string };

export interface MemoryMutationBatch {
  batchId: string;
  appliedOps: MemoryOperation[];
  /** IDs created by `add` operations in this batch, removed on Undo. */
  addedIds: string[];
  /** Pre-mutation copies of only the items updated or deleted by this batch, used for delta Undo. */
  previousAffectedItems: SavedMemoryItem[];
  /** IDs removed by this batch so Undo can clear pending cloud sync tombstones. */
  deletedIds: string[];
  timestamp: number;
}

export const MAX_SAVED_MEMORIES_PER_CHARACTER = 100;
export const MEMORY_CAPACITY_WARNING_RATIO = 0.85;
export const MAX_MEMORY_ITEM_CHARS = 240;
export const MIN_SAVED_MEMORY_PROMPT_TOKENS = 400;
export const MAX_SAVED_MEMORY_PROMPT_TOKENS = 2_000;
export const MAX_MEMORY_OPS_PER_TURN = 5;
