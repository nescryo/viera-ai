import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Brain,
  Check,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X
} from 'lucide-react';
import type { Persona } from '../../../types';
import {
  MAX_MEMORY_ITEM_CHARS,
  MAX_SAVED_MEMORIES_PER_CHARACTER,
  MEMORY_CAPACITY_WARNING_RATIO,
  SAVED_MEMORY_CATEGORIES,
  type MemorySettings,
  type SavedMemoryCategory,
  type SavedMemoryItem
} from '../../../services/memory/memoryTypes';
import { Tooltip } from '../Tooltip';
import './MemorySection.css';

export interface MemorySectionProps {
  persona: Persona;
  memories: SavedMemoryItem[];
  settings: MemorySettings;
  onUpdateSettings: (patch: Partial<MemorySettings>) => void;
  onAddMemory: (content: string, category: SavedMemoryCategory) => boolean;
  onEditMemory: (id: string, content: string, category: SavedMemoryCategory) => boolean;
  onDeleteMemory: (id: string) => void;
  onClearAllMemories: () => void;
  onSaveCustomLore: (newLore: string) => void;
}

type MemorySubTab = 'saved' | 'lore';

const CATEGORY_LABELS: Record<SavedMemoryCategory, string> = {
  profile: 'Profile',
  preference: 'Preference',
  project: 'Project',
  relationship: 'Relationship',
  instruction: 'Instruction'
};

/**
 * "Memory" tab inside SettingsModal: manages Saved Memories (instant-apply CRUD,
 * toggles, capacity meter) and Character Scenario & Lore (local Save/Clear).
 */
export const MemorySection: React.FC<MemorySectionProps> = ({
  persona,
  memories,
  settings,
  onUpdateSettings,
  onAddMemory,
  onEditMemory,
  onDeleteMemory,
  onClearAllMemories,
  onSaveCustomLore
}) => {
  const [subTab, setSubTab] = useState<MemorySubTab>('saved');

  // Saved Memories state
  const [searchQuery, setSearchQuery] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [newContent, setNewContent] = useState('');
  const [newCategory, setNewCategory] = useState<SavedMemoryCategory>('preference');
  const [addError, setAddError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState<SavedMemoryCategory>('preference');
  const [editError, setEditError] = useState<string | null>(null);

  const [confirmingClearAll, setConfirmingClearAll] = useState(false);

  // Scenario & Lore state
  const persistedLore = persona.customLore || '';
  const [lore, setLore] = useState<string>(persistedLore);
  const [loreJustSaved, setLoreJustSaved] = useState(false);
  const lastSavedLoreRef = useRef<{ personaId: string; lore: string } | null>(null);
  const loreTextareaId = useId();
  const addTextareaId = useId();

  useEffect(() => {
    setLore(persistedLore);
    const pendingSave = lastSavedLoreRef.current;
    if (
      pendingSave &&
      pendingSave.personaId === persona.id &&
      pendingSave.lore === persistedLore
    ) {
      lastSavedLoreRef.current = null;
      return;
    }
    setLoreJustSaved(false);
  }, [persona.id, persistedLore]);

  useEffect(() => {
    if (memories.length === 0 && confirmingClearAll) {
      setConfirmingClearAll(false);
    }
  }, [memories.length, confirmingClearAll]);

  const sortedMemories = useMemo(
    () => [...memories].sort((a, b) => b.updatedAt - a.updatedAt),
    [memories]
  );

  const filteredMemories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sortedMemories;
    return sortedMemories.filter(
      (item) =>
        item.content.toLowerCase().includes(q) ||
        CATEGORY_LABELS[item.category].toLowerCase().includes(q)
    );
  }, [sortedMemories, searchQuery]);

  const capacityRatio = memories.length / MAX_SAVED_MEMORIES_PER_CHARACTER;
  const capacityPercent = Math.min(100, Math.round(capacityRatio * 100));
  const isAtCapacity = memories.length >= MAX_SAVED_MEMORIES_PER_CHARACTER;
  const isNearCapacity = !isAtCapacity && capacityRatio >= MEMORY_CAPACITY_WARNING_RATIO;

  const wordCount = lore.trim() ? lore.trim().split(/\s+/).length : 0;
  const hasLore = Boolean(lore.trim());
  const isLoreDirty = lore !== persistedLore;

  const handleSwitchSubTab = (next: MemorySubTab) => {
    setSubTab(next);
    setConfirmingClearAll(false);
  };

  const openAddForm = () => {
    setIsAdding(true);
    setAddError(null);
    setEditingId(null);
    setEditError(null);
  };

  const cancelAddForm = () => {
    setIsAdding(false);
    setNewContent('');
    setNewCategory('preference');
    setAddError(null);
  };

  const handleAddSubmit = () => {
    const trimmed = newContent.trim();
    if (!trimmed) {
      setAddError('Enter a short fact to remember.');
      return;
    }
    const added = onAddMemory(trimmed, newCategory);
    if (!added) {
      setAddError(
        isAtCapacity
          ? 'Memory capacity reached. Delete an existing item first.'
          : 'Could not save memory (duplicate or invalid content).'
      );
      return;
    }
    cancelAddForm();
  };

  const startEdit = (item: SavedMemoryItem) => {
    setIsAdding(false);
    setAddError(null);
    setEditingId(item.id);
    setEditContent(item.content);
    setEditCategory(item.category);
    setEditError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditContent('');
    setEditError(null);
  };

  const handleEditSave = (id: string) => {
    const trimmed = editContent.trim();
    if (!trimmed) {
      setEditError('Memory content cannot be empty.');
      return;
    }
    const updated = onEditMemory(id, trimmed, editCategory);
    if (!updated) {
      setEditError('Could not update memory (duplicate or invalid content).');
      return;
    }
    cancelEdit();
  };

  const handleSaveLore = () => {
    const normalizedLore = lore.trim();
    lastSavedLoreRef.current = { personaId: persona.id, lore: normalizedLore };
    setLore(normalizedLore);
    onSaveCustomLore(normalizedLore);
    setLoreJustSaved(true);
  };

  return (
    <section className="memory-section" aria-label="Memory settings">
      <div className="memory-persona">
        {persona.avatarUrl ? (
          <img src={persona.avatarUrl} alt={persona.name} className="memory-persona-avatar" />
        ) : null}
        <div className="memory-persona-meta">
          <span className="memory-persona-name">{persona.name}</span>
          {persona.tagline && <span className="memory-persona-tagline">{persona.tagline}</span>}
        </div>
      </div>

      <div className="memory-subtabs" role="tablist" aria-label="Memory views">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'saved'}
          className={`memory-subtab ${subTab === 'saved' ? 'active' : ''}`}
          onClick={() => handleSwitchSubTab('saved')}
        >
          <Brain size={14} />
          <span>Saved Memories</span>
          <span className="memory-subtab-count">{memories.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'lore'}
          className={`memory-subtab ${subTab === 'lore' ? 'active' : ''}`}
          onClick={() => handleSwitchSubTab('lore')}
        >
          <BookOpen size={14} />
          <span>Scenario &amp; Lore</span>
        </button>
      </div>

      {subTab === 'saved' ? (
        <>
          <div className="memory-toggles">
            <label className="settings-toggle-row">
              <span className="settings-toggle-text">
                <span className="settings-toggle-title">Reference saved memories</span>
                <span className="field-hint">
                  Use remembered facts about you across conversations with {persona.name}.
                </span>
              </span>
              <input
                type="checkbox"
                className="settings-switch"
                checked={settings.referenceSavedMemories}
                onChange={(e) => onUpdateSettings({ referenceSavedMemories: e.target.checked })}
              />
            </label>

            <label
              className={`settings-toggle-row ${!settings.referenceSavedMemories ? 'is-disabled' : ''}`}
            >
              <span className="settings-toggle-text">
                <span className="settings-toggle-title">Auto-save from chats</span>
                <span className="field-hint">
                  Automatically capture durable preferences, projects, and instructions after replies.
                </span>
              </span>
              <input
                type="checkbox"
                className="settings-switch"
                checked={settings.autoSaveMemories}
                disabled={!settings.referenceSavedMemories}
                onChange={(e) => onUpdateSettings({ autoSaveMemories: e.target.checked })}
              />
            </label>

            <label className="settings-toggle-row">
              <span className="settings-toggle-text">
                <span className="settings-toggle-title">Reference chat history</span>
                <span className="field-hint">
                  Allow {persona.name} to recall relevant past conversations when you reference earlier chats or topics.
                </span>
              </span>
              <input
                type="checkbox"
                className="settings-switch"
                checked={settings.referenceChatHistory}
                onChange={(e) => onUpdateSettings({ referenceChatHistory: e.target.checked })}
              />
            </label>
          </div>

          <div
            className={`memory-capacity ${isAtCapacity ? 'is-full' : isNearCapacity ? 'is-warning' : ''}`}
          >
            <div className="memory-capacity-row">
              <span className="memory-capacity-label">Memory capacity</span>
              <span className="memory-capacity-value">
                {memories.length} / {MAX_SAVED_MEMORIES_PER_CHARACTER} saved
              </span>
            </div>
            <div
              className="memory-capacity-track"
              role="progressbar"
              aria-valuenow={memories.length}
              aria-valuemin={0}
              aria-valuemax={MAX_SAVED_MEMORIES_PER_CHARACTER}
              aria-label="Saved memory capacity"
            >
              <div className="memory-capacity-fill" style={{ width: `${capacityPercent}%` }} />
            </div>
            {isAtCapacity && (
              <span className="field-hint">
                Memory is full. Remove older items to add new ones.
              </span>
            )}
            {isNearCapacity && (
              <span className="field-hint">
                Memory is nearly full. Consider pruning outdated items.
              </span>
            )}
          </div>

          <div className="memory-toolbar">
            <div className="memory-search-wrap">
              <Search size={14} className="settings-search-icon" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search saved memories"
                className="form-input"
                aria-label="Search saved memories"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="memory-search-clear"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <Tooltip label={isAtCapacity ? 'Memory limit reached' : undefined} placement="top">
              <button
                type="button"
                className="btn btn--secondary memory-add-toggle-btn"
                onClick={isAdding ? cancelAddForm : openAddForm}
                disabled={!isAdding && isAtCapacity}
              >
                <Plus size={15} />
                <span>Add memory</span>
              </button>
            </Tooltip>
          </div>

          {isAdding && (
            <div className="memory-editor">
              <div className="form-group">
                <div className="form-label-row">
                  <label htmlFor={addTextareaId} className="form-label">
                    New memory
                  </label>
                  <span
                    className={`field-counter ${newContent.length >= MAX_MEMORY_ITEM_CHARS ? 'is-full' : ''}`}
                  >
                    {newContent.length} / {MAX_MEMORY_ITEM_CHARS}
                  </span>
                </div>
                <textarea
                  id={addTextareaId}
                  value={newContent}
                  onChange={(e) => {
                    setNewContent(e.target.value.slice(0, MAX_MEMORY_ITEM_CHARS));
                    if (addError) setAddError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      cancelAddForm();
                    } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      handleAddSubmit();
                    }
                  }}
                  placeholder="e.g. Prefers concise replies in English"
                  maxLength={MAX_MEMORY_ITEM_CHARS}
                  rows={2}
                  className="form-input memory-editor-textarea"
                  autoFocus
                />
              </div>

              {addError && (
                <div className="field-status is-invalid" role="alert">
                  <AlertCircle size={14} />
                  <span>{addError}</span>
                </div>
              )}

              <div className="memory-editor-controls">
                <div className="memory-editor-left">
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as SavedMemoryCategory)}
                    className="form-input memory-category-select"
                    aria-label="Memory category"
                  >
                    {SAVED_MEMORY_CATEGORIES.map((category) => (
                      <option key={category} value={category}>
                        {CATEGORY_LABELS[category]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="memory-editor-actions">
                  <button
                    type="button"
                    className="btn btn--ghost memory-inline-btn"
                    onClick={cancelAddForm}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary memory-inline-btn"
                    onClick={handleAddSubmit}
                    disabled={!newContent.trim()}
                  >
                    <Check size={14} />
                    <span>Add</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {memories.length === 0 ? (
            <div className="memory-empty">
              <p className="memory-empty-title">No saved memories yet</p>
              <p className="memory-empty-hint">
                Share preferences, projects, or instructions in chat—or add one manually above—so{' '}
                {persona.name} remembers them across sessions.
              </p>
            </div>
          ) : filteredMemories.length === 0 ? (
            <div className="memory-empty">
              <p className="memory-empty-title">No matching memories</p>
              <p className="memory-empty-hint">No saved memories match "{searchQuery.trim()}".</p>
            </div>
          ) : (
            <ul className="memory-list" aria-label="Saved memories">
              {filteredMemories.map((item) => {
                const isEditingItem = editingId === item.id;

                if (isEditingItem) {
                  return (
                    <li key={item.id} className="memory-card is-editing">
                      <div className="memory-editor">
                        <div className="form-group">
                          <div className="form-label-row">
                            <span className="form-label">Edit memory</span>
                            <span
                              className={`field-counter ${editContent.length >= MAX_MEMORY_ITEM_CHARS ? 'is-full' : ''}`}
                            >
                              {editContent.length} / {MAX_MEMORY_ITEM_CHARS}
                            </span>
                          </div>
                          <textarea
                            value={editContent}
                            onChange={(e) => {
                              setEditContent(e.target.value.slice(0, MAX_MEMORY_ITEM_CHARS));
                              if (editError) setEditError(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.stopPropagation();
                                cancelEdit();
                              } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                e.preventDefault();
                                handleEditSave(item.id);
                              }
                            }}
                            maxLength={MAX_MEMORY_ITEM_CHARS}
                            rows={2}
                            className="form-input memory-editor-textarea"
                            aria-label="Edit memory content"
                            autoFocus
                          />
                        </div>

                        {editError && (
                          <div className="field-status is-invalid" role="alert">
                            <AlertCircle size={14} />
                            <span>{editError}</span>
                          </div>
                        )}

                        <div className="memory-editor-controls">
                          <div className="memory-editor-left">
                            <select
                              value={editCategory}
                              onChange={(e) =>
                                setEditCategory(e.target.value as SavedMemoryCategory)
                              }
                              className="form-input memory-category-select"
                              aria-label="Edit memory category"
                            >
                              {SAVED_MEMORY_CATEGORIES.map((category) => (
                                <option key={category} value={category}>
                                  {CATEGORY_LABELS[category]}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="memory-editor-actions">
                            <button
                              type="button"
                              className="btn btn--ghost memory-inline-btn"
                              onClick={cancelEdit}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="btn btn--primary memory-inline-btn"
                              onClick={() => handleEditSave(item.id)}
                              disabled={!editContent.trim()}
                            >
                              <Check size={14} />
                              <span>Save</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                }

                return (
                  <li key={item.id} className="memory-card">
                    <div className="memory-card-top">
                      <p className="memory-card-content">{item.content}</p>
                      <div className="memory-card-actions">
                        <Tooltip label="Edit" placement="top">
                          <button
                            type="button"
                            className="memory-icon-btn"
                            onClick={() => startEdit(item)}
                            aria-label="Edit memory"
                          >
                            <Pencil size={14} />
                          </button>
                        </Tooltip>
                        <Tooltip label="Delete" placement="top">
                          <button
                            type="button"
                            className="memory-icon-btn is-danger"
                            onClick={() => onDeleteMemory(item.id)}
                            aria-label="Delete memory"
                          >
                            <Trash2 size={14} />
                          </button>
                        </Tooltip>
                      </div>
                    </div>

                    <div className="memory-card-meta">
                      <span className={`memory-pill memory-pill--${item.category}`}>
                        {CATEGORY_LABELS[item.category]}
                      </span>
                      <span className="memory-source-badge">
                        {item.source === 'auto' ? 'Auto' : 'Manual'}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {memories.length > 0 && (
            <div className="memory-clear-bar">
              {confirmingClearAll ? (
                <div className="memory-clear-confirm">
                  <span className="memory-clear-confirm-text">
                    Clear all {memories.length} saved {memories.length === 1 ? 'memory' : 'memories'}?
                  </span>
                  <div className="memory-clear-confirm-actions">
                    <button
                      type="button"
                      className="btn btn--secondary memory-inline-btn"
                      onClick={() => setConfirmingClearAll(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn--danger memory-inline-btn"
                      onClick={() => {
                        onClearAllMemories();
                        setConfirmingClearAll(false);
                      }}
                    >
                      Confirm clear?
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn--ghost is-danger memory-inline-btn"
                  onClick={() => setConfirmingClearAll(true)}
                >
                  <Trash2 size={14} />
                  <span>Clear All</span>
                </button>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="memory-lore-panel">
          <p className="memory-subtitle">
            Define custom worldbuilding, roleplay framing, or an alternate relationship for{' '}
            {persona.name}. Scenario &amp; Lore takes highest priority over saved memories.
          </p>

          <div className="form-group">
            <div className="form-label-row">
              <label htmlFor={loreTextareaId} className="form-label">
                Custom Scenario &amp; Lore
              </label>
              <span className="memory-word-count">{wordCount} words</span>
            </div>
            <textarea
              id={loreTextareaId}
              value={lore}
              onChange={(e) => {
                setLore(e.target.value);
                if (loreJustSaved) setLoreJustSaved(false);
              }}
              placeholder="Describe the background details or scenario you want the character to always remember"
              rows={8}
              className="form-input memory-lore-textarea"
            />
          </div>

          <div className="memory-lore-actions">
            <button
              type="button"
              className="btn btn--ghost is-danger memory-inline-btn"
              onClick={() => {
                setLore('');
                if (loreJustSaved) setLoreJustSaved(false);
              }}
              disabled={!hasLore}
              aria-label="Clear Lore content"
            >
              <RotateCcw size={14} />
              <span>Clear Lore</span>
            </button>

            <div className="memory-lore-save-group">
              {isLoreDirty ? (
                <span className="memory-lore-status is-dirty">Unsaved changes</span>
              ) : loreJustSaved ? (
                <span className="memory-lore-status is-saved">Saved</span>
              ) : null}
              <button
                type="button"
                className="btn btn--primary memory-inline-btn"
                onClick={handleSaveLore}
                disabled={!isLoreDirty}
              >
                <Save size={14} />
                <span>Save Lore</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
