export type SavedMemoryCategory =
  | 'profile'
  | 'preference'
  | 'project'
  | 'relationship'
  | 'instruction';

export const SAVED_MEMORY_CATEGORIES: readonly SavedMemoryCategory[] = [
  'profile',
  'preference',
  'project',
  'relationship',
  'instruction',
] as const;

export type SavedMemorySource = 'auto' | 'manual';

export interface SavedMemoryItem {
  id: string;
  characterId: string;
  content: string;
  category: SavedMemoryCategory;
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
  | { op: 'add'; content: string; category: SavedMemoryCategory }
  | { op: 'update'; id: string; content: string; category?: SavedMemoryCategory }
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
