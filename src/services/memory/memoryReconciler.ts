import { estimateTextTokens } from '../contextBudget';
import { createMemoryId } from './memoryStorageService';
import { stripThinkBlocks } from './sessionTitleService';
import { formatRelativeMemoryAge } from './timeContext';
import {
  MAX_MEMORY_ITEM_CHARS,
  MAX_MEMORY_OPS_PER_TURN,
  MAX_SAVED_MEMORIES_PER_CHARACTER,
  MAX_SAVED_MEMORY_PROMPT_TOKENS,
  MIN_SAVED_MEMORY_PROMPT_TOKENS,
  SAVED_MEMORY_CATEGORIES,
  type MemoryMutationBatch,
  type MemoryOperation,
  type SavedMemoryCategory,
  type SavedMemoryItem,
  type SavedMemorySource,
} from './memoryTypes';

export interface ShortIdMap {
  shortIdToRealId: Map<string, string>;
  realIdToShortId: Map<string, string>;
}

export interface ReconcileOptions {
  source?: SavedMemorySource;
  sourceSessionId?: string;
  now?: number;
  createId?: () => string;
  maxPerCharacter?: number;
}

export interface ReconcileResult {
  nextAllItems: SavedMemoryItem[];
  batch: MemoryMutationBatch | null;
  skippedCount: number;
  hitCapacity: boolean;
}

const VALID_CATEGORIES = new Set<string>(SAVED_MEMORY_CATEGORIES);

const CATEGORY_ALIASES: Record<string, SavedMemoryCategory> = {
  profile: 'profile',
  identity: 'profile',
  bio: 'profile',
  background: 'profile',
  personal: 'profile',
  fact: 'profile',
  facts: 'profile',
  user: 'profile',
  about: 'profile',

  preference: 'preference',
  preferences: 'preference',
  pref: 'preference',
  likes: 'preference',
  dislikes: 'preference',
  hobby: 'preference',
  hobbies: 'preference',
  taste: 'preference',
  style: 'preference',
  habit: 'preference',

  project: 'project',
  projects: 'project',
  work: 'project',
  goal: 'project',
  goals: 'project',
  plan: 'project',
  plans: 'project',
  task: 'project',
  study: 'project',

  relationship: 'relationship',
  bond: 'relationship',
  dynamic: 'relationship',
  nickname: 'relationship',
  social: 'relationship',
  family: 'relationship',
  friend: 'relationship',

  instruction: 'instruction',
  instructions: 'instruction',
  rule: 'instruction',
  rules: 'instruction',
  directive: 'instruction',
  behavior: 'instruction',
  behaviour: 'instruction',
  format: 'instruction',
  language: 'instruction',
};

const JACCARD_DEDUP_THRESHOLD = 0.85;
const CJK_CHAR_RUN_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+/g;

function truncateSafely(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  // Avoid cutting an unpaired UTF-16 high surrogate in half.
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end).trimEnd();
}

function normalizeMemoryContent(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  return truncateSafely(collapsed, MAX_MEMORY_ITEM_CHARS);
}

function normalizeForComparison(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeForJaccard(text: string): Set<string> {
  const normalized = normalizeForComparison(text);
  const tokens = new Set<string>();
  if (!normalized) return tokens;

  const words = normalized.split(' ').filter((w) => w.length > 0);
  for (const word of words) {
    const cjkRuns = word.match(CJK_CHAR_RUN_REGEX);
    if (cjkRuns) {
      // Split CJK runs into character bigrams (or single chars for length 1) for meaningful overlap.
      for (const run of cjkRuns) {
        if (run.length === 1) {
          tokens.add(run);
        } else {
          for (let i = 0; i < run.length - 1; i++) {
            tokens.add(run.slice(i, i + 2));
          }
        }
      }
      // Replace CJK runs with spaces so adjacent Latin tokens like `RustのTokio` stay separated.
      const nonCjkParts = word
        .replace(CJK_CHAR_RUN_REGEX, ' ')
        .split(/\s+/)
        .filter((part) => part.length > 0);
      for (const part of nonCjkParts) {
        tokens.add(part);
      }
    } else {
      tokens.add(word);
    }
  }
  return tokens;
}

function computeTokenJaccard(a: string, b: string): number {
  const setA = tokenizeForJaccard(a);
  const setB = tokenizeForJaccard(b);
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function isDuplicateContent(candidate: string, existingItems: readonly SavedMemoryItem[]): boolean {
  const normalizedCandidate = normalizeForComparison(candidate);
  if (!normalizedCandidate) return true;

  for (const item of existingItems) {
    if (normalizeForComparison(item.content) === normalizedCandidate) {
      return true;
    }
    if (computeTokenJaccard(candidate, item.content) >= JACCARD_DEDUP_THRESHOLD) {
      return true;
    }
  }
  return false;
}

/**
 * Builds deterministic short aliases (`m1`, `m2`, ...) for active memory items so
 * background extractor LLMs can reference existing IDs accurately without UUID errors.
 */
export function buildShortIdMap(items: readonly SavedMemoryItem[]): ShortIdMap {
  const shortIdToRealId = new Map<string, string>();
  const realIdToShortId = new Map<string, string>();

  items.forEach((item, index) => {
    const shortId = `m${index + 1}`;
    shortIdToRealId.set(shortId, item.id);
    realIdToShortId.set(item.id, shortId);
  });

  return { shortIdToRealId, realIdToShortId };
}

/**
 * Normalizes a raw category label into a valid `SavedMemoryCategory`.
 * Never rejects a valid memory solely because an LLM invented an unknown category.
 */
export function normalizeMemoryCategory(raw: unknown): SavedMemoryCategory {
  if (typeof raw !== 'string') return 'profile';
  const cleaned = raw.trim().toLowerCase();
  if (VALID_CATEGORIES.has(cleaned)) {
    return cleaned as SavedMemoryCategory;
  }
  return CATEGORY_ALIASES[cleaned] ?? 'profile';
}

function extractBalancedJsonCandidates(text: string): string[] {
  const candidates: string[] = [];
  for (let start = 0; start < text.length; start++) {
    const openChar = text[start];
    if (openChar !== '{' && openChar !== '[') continue;
    const closeChar = openChar === '{' ? '}' : ']';

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === openChar) {
        depth += 1;
      } else if (ch === closeChar) {
        depth -= 1;
        if (depth === 0) {
          candidates.push(text.slice(start, i + 1));
          break;
        }
      }
    }
  }
  return candidates;
}

function isOperationsObjectPayload(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Array.isArray((value as Record<string, unknown>).operations);
}

function isOperationsArrayPayload(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  return (
    value.length === 0 ||
    value.some(
      (entry) =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        typeof (entry as Record<string, unknown>).op === 'string'
    )
  );
}

function parseJsonPayload(rawText: string): unknown {
  const cleaned = stripThinkBlocks(rawText);
  if (!cleaned) return null;

  try {
    const parsed = JSON.parse(cleaned) as unknown;
    if (isOperationsObjectPayload(parsed) || isOperationsArrayPayload(parsed)) {
      return parsed;
    }
  } catch {
    // Fall through to fenced / prose extraction.
  }

  const fenceObjects: unknown[] = [];
  const fenceArrays: unknown[] = [];
  const fenceMatches = cleaned.matchAll(/```[^\r\n]*\r?\n?([\s\S]*?)```/gi);
  for (const match of fenceMatches) {
    const inner = match[1]?.trim();
    if (!inner) continue;
    try {
      const parsed = JSON.parse(inner) as unknown;
      if (isOperationsObjectPayload(parsed)) fenceObjects.push(parsed);
      else if (isOperationsArrayPayload(parsed)) fenceArrays.push(parsed);
    } catch {
      // Try next block or balanced scanner.
    }
  }
  if (fenceObjects.length > 0) return fenceObjects[fenceObjects.length - 1];
  if (fenceArrays.length > 0) return fenceArrays[fenceArrays.length - 1];

  const balancedObjects: unknown[] = [];
  const balancedArrays: unknown[] = [];
  for (const candidate of extractBalancedJsonCandidates(cleaned)) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (isOperationsObjectPayload(parsed)) {
        balancedObjects.push(parsed);
      } else if (isOperationsArrayPayload(parsed)) {
        balancedArrays.push(parsed);
      }
    } catch {
      // Try next balanced candidate.
    }
  }

  // Prefer structured `{ operations: [...] }` objects over bare arrays, and pick the last payload.
  if (balancedObjects.length > 0) return balancedObjects[balancedObjects.length - 1];
  if (balancedArrays.length > 0) return balancedArrays[balancedArrays.length - 1];

  return null;
}

function resolveMappedId(rawId: string, shortIdToRealId: ReadonlyMap<string, string>): string {
  const trimmed = rawId.trim();
  return (
    shortIdToRealId.get(trimmed) ??
    shortIdToRealId.get(trimmed.toLowerCase()) ??
    trimmed
  );
}

/**
 * Tolerantly parses the background extractor LLM's JSON response into validated
 * `MemoryOperation[]`, resolving short IDs (`m1..mN`) back to real memory IDs
 * and capping operations at `MAX_MEMORY_OPS_PER_TURN`.
 */
export function parseMemoryExtractorResponse(
  rawText: string,
  shortIdToRealId: ReadonlyMap<string, string>
): MemoryOperation[] {
  const payload = parseJsonPayload(rawText);
  if (!payload) return [];

  const rawOps = Array.isArray(payload)
    ? payload
    : typeof payload === 'object' && Array.isArray((payload as Record<string, unknown>).operations)
      ? ((payload as Record<string, unknown>).operations as unknown[])
      : null;

  if (!rawOps) return [];

  const parsedOps: MemoryOperation[] = [];

  for (const entry of rawOps) {
    if (parsedOps.length >= MAX_MEMORY_OPS_PER_TURN) break;
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const opName = typeof record.op === 'string' ? record.op.trim().toLowerCase() : '';

    if (opName === 'add') {
      if (typeof record.content !== 'string' || !record.content.trim()) continue;
      parsedOps.push({
        op: 'add',
        content: record.content.trim(),
        category: normalizeMemoryCategory(record.category),
      });
    } else if (opName === 'update') {
      if (typeof record.id !== 'string' || !record.id.trim()) continue;
      if (typeof record.content !== 'string' || !record.content.trim()) continue;
      const resolvedId = resolveMappedId(record.id, shortIdToRealId);
      const hasCategory =
        typeof record.category === 'string' && record.category.trim().length > 0;
      parsedOps.push({
        op: 'update',
        id: resolvedId,
        content: record.content.trim(),
        ...(hasCategory ? { category: normalizeMemoryCategory(record.category) } : {}),
      });
    } else if (opName === 'delete') {
      if (typeof record.id !== 'string' || !record.id.trim()) continue;
      const resolvedId = resolveMappedId(record.id, shortIdToRealId);
      parsedOps.push({
        op: 'delete',
        id: resolvedId,
      });
    }
  }

  return parsedOps;
}

/**
 * Purely applies validated `add`, `update`, and `delete` operations against a character's
 * saved memories while enforcing exact-ID integrity, deduplication,
 * length limits, capacity limits, and deterministic Undo snapshots.
 */
export function reconcileMemoryOperations(
  existingAllItems: readonly SavedMemoryItem[],
  characterId: string,
  ops: readonly MemoryOperation[],
  opts?: ReconcileOptions
): ReconcileResult {
  const now = opts?.now ?? Date.now();
  const source: SavedMemorySource = opts?.source ?? 'auto';
  const sourceSessionId = opts?.sourceSessionId;
  const createId = opts?.createId ?? createMemoryId;
  const maxPerCharacter = opts?.maxPerCharacter ?? MAX_SAVED_MEMORIES_PER_CHARACTER;

  const otherItems = existingAllItems
    .filter((item) => item.characterId !== characterId)
    .map((item) => ({ ...item }));
  const charItems = existingAllItems
    .filter((item) => item.characterId === characterId)
    .map((item) => ({ ...item }));

  const appliedOps: MemoryOperation[] = [];
  const addedIds: string[] = [];
  const addedIdSet = new Set<string>();
  const previousById = new Map<string, SavedMemoryItem>();
  const deletedIds: string[] = [];
  let skippedCount = 0;
  let hitCapacity = false;

  const recordPreviousIfOriginal = (item: SavedMemoryItem) => {
    if (!previousById.has(item.id) && !addedIdSet.has(item.id)) {
      previousById.set(item.id, { ...item });
    }
  };

  const opPriority: Record<MemoryOperation['op'], number> = {
    delete: 0,
    update: 1,
    add: 2,
  };
  const orderedOps = [...ops].sort((a, b) => opPriority[a.op] - opPriority[b.op]);

  for (const op of orderedOps) {
    if (op.op === 'delete') {
      const idx = charItems.findIndex((item) => item.id === op.id);
      if (idx === -1) {
        skippedCount += 1;
        continue;
      }
      recordPreviousIfOriginal(charItems[idx]);
      charItems.splice(idx, 1);
      deletedIds.push(op.id);
      appliedOps.push({ op: 'delete', id: op.id });
      continue;
    }

    if (op.op === 'update') {
      const idx = charItems.findIndex((item) => item.id === op.id);
      if (idx === -1) {
        skippedCount += 1;
        continue;
      }
      const content = normalizeMemoryContent(op.content);
      if (!content) {
        skippedCount += 1;
        continue;
      }
      const existing = charItems[idx];
      const nextCategory = op.category ? normalizeMemoryCategory(op.category) : existing.category;
      if (existing.content === content && existing.category === nextCategory) {
        skippedCount += 1;
        continue;
      }
      if (isDuplicateContent(content, charItems.filter((_, i) => i !== idx))) {
        skippedCount += 1;
        continue;
      }
      recordPreviousIfOriginal(existing);
      charItems[idx] = {
        ...existing,
        content,
        category: nextCategory,
        updatedAt: now,
      };
      appliedOps.push({
        op: 'update',
        id: op.id,
        content,
        ...(op.category ? { category: nextCategory } : {}),
      });
      continue;
    }

    if (op.op === 'add') {
      const content = normalizeMemoryContent(op.content);
      if (!content) {
        skippedCount += 1;
        continue;
      }
      if (isDuplicateContent(content, charItems)) {
        skippedCount += 1;
        continue;
      }
      if (charItems.length >= maxPerCharacter) {
        hitCapacity = true;
        skippedCount += 1;
        continue;
      }
      const category = normalizeMemoryCategory(op.category);
      const newItem: SavedMemoryItem = {
        id: createId(),
        characterId,
        content,
        category,
        source,
        ...(sourceSessionId ? { sourceSessionId } : {}),
        createdAt: now,
        updatedAt: now,
      };
      charItems.unshift(newItem);
      addedIds.push(newItem.id);
      addedIdSet.add(newItem.id);
      appliedOps.push({ op: 'add', content, category });
    }
  }

  if (appliedOps.length === 0) {
    return {
      nextAllItems: existingAllItems.map((item) => ({ ...item })),
      batch: null,
      skippedCount,
      hitCapacity,
    };
  }

  charItems.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);

  return {
    nextAllItems: [...charItems, ...otherItems],
    batch: {
      batchId: createId(),
      appliedOps,
      addedIds,
      previousAffectedItems: [...previousById.values()],
      deletedIds,
      timestamp: now,
    },
    skippedCount,
    hitCapacity,
  };
}

/**
 * Reverts only the items added, updated, or deleted by `batch`, preserving any concurrent
 * manual or automatic changes to unrelated memories made after the batch was applied.
 */
export function revertMemoryMutationBatch(
  currentAllItems: readonly SavedMemoryItem[],
  batch: MemoryMutationBatch,
  undoTimestamp?: number
): SavedMemoryItem[] {
  const effectiveUndoTs = undoTimestamp ?? Math.max(Date.now(), batch.timestamp + 1);
  const addedIdSet = new Set(batch.addedIds);
  const restoredById = new Map<string, SavedMemoryItem>(
    batch.previousAffectedItems.map((prev) => [
      prev.id,
      { ...prev, updatedAt: Math.max(prev.updatedAt, effectiveUndoTs) },
    ])
  );

  const nextItems: SavedMemoryItem[] = [];
  for (const item of currentAllItems) {
    if (addedIdSet.has(item.id)) continue;
    const restored = restoredById.get(item.id);
    if (restored) {
      nextItems.push(restored);
      restoredById.delete(item.id);
    } else {
      nextItems.push({ ...item });
    }
  }

  for (const restored of restoredById.values()) {
    nextItems.push(restored);
  }

  return nextItems.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

/**
 * Computes the dynamic Saved Memory prompt token cap from the active model's `totalBudget`.
 * Scales smoothly from small local models (~400-600 tokens) up to large cloud models (max 2,000).
 */
export function resolveSavedMemoryTokenCap(totalBudget: number): number {
  if (!Number.isFinite(totalBudget) || totalBudget <= 0) {
    return MIN_SAVED_MEMORY_PROMPT_TOKENS;
  }
  const safeBudget = Math.floor(totalBudget);
  const floor = Math.min(MIN_SAVED_MEMORY_PROMPT_TOKENS, Math.floor(safeBudget * 0.15));
  return Math.min(
    MAX_SAVED_MEMORY_PROMPT_TOKENS,
    Math.max(floor, Math.floor(safeBudget * 0.10))
  );
}

/**
 * Formats saved memories into a prompt section constrained to `maxTokens`.
 * Prioritizes `instruction` memories first, then most recently updated items.
 */
export function formatSavedMemoriesForPrompt(
  items: readonly SavedMemoryItem[],
  userName: string,
  maxTokens: number,
  calibration = 1,
  now = Date.now(),
  hasCustomLore = false
): string {
  if (items.length === 0 || !Number.isFinite(maxTokens) || maxTokens <= 0) {
    return '';
  }

  const safeMaxTokens = Math.floor(maxTokens);
  const sorted = [...items].sort((a, b) => {
    const aIsInstruction = a.category === 'instruction' ? 1 : 0;
    const bIsInstruction = b.category === 'instruction' ? 1 : 0;
    if (aIsInstruction !== bIsInstruction) {
      return bIsInstruction - aIsInstruction;
    }
    return (
      b.updatedAt - a.updatedAt ||
      b.createdAt - a.createdAt ||
      a.id.localeCompare(b.id)
    );
  });

  const userLabel = userName.trim() ? userName.trim().toUpperCase() : 'THE USER';
  const header = `[SAVED MEMORIES ABOUT ${userLabel} (FROM PREVIOUS CONVERSATIONS)]:`;
  const footer = hasCustomLore
    ? '(These are durable facts remembered across past conversations. Apply them naturally when relevant without explicitly reciting or announcing them unless asked. If anything conflicts with the User-Defined Scenario & Lorebook above, the Lorebook takes precedence.)'
    : '(These are durable facts remembered across past conversations. Apply them naturally when relevant without explicitly reciting or announcing them unless asked.)';

  const selectedLines: string[] = [];
  let includeFooter = true;

  for (const item of sorted) {
    const line =
      item.category === 'instruction'
        ? `- (instruction) ${item.content}`
        : `- (${item.category}, ${formatRelativeMemoryAge(item.updatedAt, now)}) ${item.content}`;
    const candidate = [header, ...selectedLines, line, footer].join('\n');
    if (estimateTextTokens(candidate, calibration) <= safeMaxTokens) {
      selectedLines.push(line);
      continue;
    }

    // If not even one item fits with the footer under a tight budget, retry without the footer.
    if (selectedLines.length === 0) {
      const compactCandidate = [header, line].join('\n');
      if (estimateTextTokens(compactCandidate, calibration) <= safeMaxTokens) {
        selectedLines.push(line);
        includeFooter = false;
      }
    }
    break;
  }

  if (selectedLines.length === 0) {
    return '';
  }

  return includeFooter
    ? [header, ...selectedLines, footer].join('\n')
    : [header, ...selectedLines].join('\n');
}

function truncatePreview(text: string, maxChars = 72): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxChars) return clean;
  return `${truncateSafely(clean, maxChars - 3)}...`;
}

/**
 * Produces a concise human-readable toast description summarizing a `MemoryMutationBatch`.
 */
export function summarizeMutationBatch(batch: MemoryMutationBatch): string {
  const ops = batch.appliedOps;
  if (ops.length === 0) return 'Memory updated';

  if (ops.length === 1) {
    const only = ops[0];
    if (only.op === 'add') {
      return `Remembered: "${truncatePreview(only.content)}"`;
    }
    if (only.op === 'update') {
      return `Updated memory: "${truncatePreview(only.content)}"`;
    }
    return 'Forgot 1 memory';
  }

  let added = 0;
  let updated = 0;
  let deleted = 0;
  const opPriority: Record<MemoryOperation['op'], number> = {
    delete: 0,
    update: 1,
    add: 2,
  };
  const orderedOps = [...ops].sort((a, b) => opPriority[a.op] - opPriority[b.op]);

  for (const op of orderedOps) {
    if (op.op === 'add') added += 1;
    else if (op.op === 'update') updated += 1;
    else if (op.op === 'delete') deleted += 1;
  }

  const parts: string[] = [];
  if (added > 0) parts.push(`remembered ${added} ${added === 1 ? 'memory' : 'memories'}`);
  if (updated > 0) parts.push(`updated ${updated} ${updated === 1 ? 'memory' : 'memories'}`);
  if (deleted > 0) parts.push(`forgot ${deleted} ${deleted === 1 ? 'memory' : 'memories'}`);

  const summary = parts.join(', ');
  return summary.charAt(0).toUpperCase() + summary.slice(1);
}
