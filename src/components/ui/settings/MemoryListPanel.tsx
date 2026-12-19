import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  MAX_MEMORY_ITEM_CHARS,
  MAX_SAVED_MEMORIES_PER_CHARACTER,
  MEMORY_CAPACITY_WARNING_RATIO,
  SAVED_MEMORY_CATEGORIES,
  type SavedMemoryCategory,
  type SavedMemoryItem,
} from '../../../services/memory/memoryTypes';
import { Select } from '../forms/Select';
import { Tooltip } from '../Tooltip';
import {
  MEMORY_CATEGORY_META,
  MEMORY_CATEGORY_OPTIONS,
  MEMORY_SOURCE_META,
  countMemoriesByCategory,
  filterSavedMemories,
  type MemoryCategoryFilter,
} from './characterMemoryConfig';

interface MemoryListPanelProps {
  characterName: string;
  memories: SavedMemoryItem[];
  onAddMemory: (content: string, category: SavedMemoryCategory) => boolean;
  onEditMemory: (id: string, content: string, category: SavedMemoryCategory) => boolean;
  onDeleteMemory: (id: string) => void;
  onClearAllMemories: () => void;
}

/**
 * Spacious Saved Memories view inside Settings -> Character -> Memories.
 * Avoids nested scroll boxes so notes flow naturally inside the modal body.
 */
export const MemoryListPanel: React.FC<MemoryListPanelProps> = ({
  characterName,
  memories,
  onAddMemory,
  onEditMemory,
  onDeleteMemory,
  onClearAllMemories,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<MemoryCategoryFilter>('all');

  const [isAdding, setIsAdding] = useState(false);
  const [newContent, setNewContent] = useState('');
  const [newCategory, setNewCategory] = useState<SavedMemoryCategory>('preference');
  const [addError, setAddError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState<SavedMemoryCategory>('preference');
  const [editError, setEditError] = useState<string | null>(null);

  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [confirmingClearAll, setConfirmingClearAll] = useState(false);

  const addTextareaId = useId();
  const editTextareaId = useId();

  useEffect(() => {
    if (memories.length === 0 && confirmingClearAll) {
      setConfirmingClearAll(false);
    }
    if (confirmingDeleteId && !memories.some((item) => item.id === confirmingDeleteId)) {
      setConfirmingDeleteId(null);
    }
  }, [memories, confirmingClearAll, confirmingDeleteId]);

  const sortedMemories = useMemo(
    () => [...memories].sort((a, b) => b.updatedAt - a.updatedAt),
    [memories]
  );

  const categoryCounts = useMemo(
    () => countMemoriesByCategory(memories),
    [memories]
  );

  const filteredMemories = useMemo(
    () => filterSavedMemories(sortedMemories, searchQuery, selectedCategory),
    [sortedMemories, searchQuery, selectedCategory]
  );

  const capacityRatio = memories.length / MAX_SAVED_MEMORIES_PER_CHARACTER;
  const capacityPercent = Math.min(100, Math.round(capacityRatio * 100));
  const isAtCapacity = memories.length >= MAX_SAVED_MEMORIES_PER_CHARACTER;
  const isNearCapacity = !isAtCapacity && capacityRatio >= MEMORY_CAPACITY_WARNING_RATIO;
  const hasActiveFilter = Boolean(searchQuery.trim()) || selectedCategory !== 'all';

  const openAddForm = () => {
    setIsAdding(true);
    setAddError(null);
    setEditingId(null);
    setEditError(null);
    setConfirmingDeleteId(null);
    if (selectedCategory !== 'all') {
      setNewCategory(selectedCategory);
    }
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
      setAddError('Write a short note to remember.');
      return;
    }
    const added = onAddMemory(trimmed, newCategory);
    if (!added) {
      setAddError(
        isAtCapacity
          ? 'Limit reached. Remove an old note first.'
          : "That note is already saved or couldn't be added."
      );
      return;
    }
    cancelAddForm();
  };

  const startEdit = (item: SavedMemoryItem) => {
    setIsAdding(false);
    setAddError(null);
    setConfirmingDeleteId(null);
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
      setEditError('Write something before saving.');
      return;
    }
    const updated = onEditMemory(id, trimmed, editCategory);
    if (!updated) {
      setEditError("That matches an existing note or couldn't be saved.");
      return;
    }
    cancelEdit();
  };

  const clearFilters = () => {
    setSearchQuery('');
    setSelectedCategory('all');
  };

  return (
    <div className="char-memories-panel">
      <div className="char-memory-toolbar">
        <div className="char-memory-search">
          <Search size={14} className="settings-search-icon" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search saved notes"
            className="form-input"
            aria-label="Search saved notes"
          />
          {searchQuery && (
            <button
              type="button"
              className="char-search-clear"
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
            className="btn btn--secondary char-add-btn"
            onClick={isAdding ? cancelAddForm : openAddForm}
            disabled={!isAdding && isAtCapacity}
          >
            <Plus size={15} />
            <span>Add note</span>
          </button>
        </Tooltip>
      </div>

      <div
        className={`char-capacity-strip ${isAtCapacity ? 'is-full' : isNearCapacity ? 'is-warning' : ''}`}
      >
        <div
          className="char-capacity-track"
          role="progressbar"
          aria-valuenow={memories.length}
          aria-valuemin={0}
          aria-valuemax={MAX_SAVED_MEMORIES_PER_CHARACTER}
          aria-label="Saved note capacity"
        >
          <div className="char-capacity-fill" style={{ width: `${capacityPercent}%` }} />
        </div>
        <span className="char-capacity-text">
          {memories.length} / {MAX_SAVED_MEMORIES_PER_CHARACTER} saved
        </span>
      </div>

      {isAtCapacity && (
        <p className="char-capacity-note is-full">
          Limit reached. Remove an old note to make room for new ones.
        </p>
      )}
      {isNearCapacity && (
        <p className="char-capacity-note is-warning">
          Almost full. Remove a few old notes to make room.
        </p>
      )}

      {memories.length > 0 && (
        <div className="char-filter-row" role="group" aria-label="Filter notes by category">
          <button
            type="button"
            className={`char-filter-chip ${selectedCategory === 'all' ? 'is-active' : ''}`}
            aria-pressed={selectedCategory === 'all'}
            onClick={() => setSelectedCategory('all')}
          >
            <span>All</span>
            <span className="char-filter-count">{memories.length}</span>
          </button>

          {SAVED_MEMORY_CATEGORIES.map((category) => {
            const count = categoryCounts[category];
            const isActive = selectedCategory === category;
            return (
              <Tooltip key={category} label={MEMORY_CATEGORY_META[category].hint} placement="top">
                <button
                  type="button"
                  className={`char-filter-chip char-filter-chip--${category} ${isActive ? 'is-active' : ''}`}
                  aria-pressed={isActive}
                  onClick={() => setSelectedCategory(isActive ? 'all' : category)}
                >
                  <span className={`char-cat-dot char-cat-dot--${category}`} aria-hidden="true" />
                  <span>{MEMORY_CATEGORY_META[category].label}</span>
                  {count > 0 && <span className="char-filter-count">{count}</span>}
                </button>
              </Tooltip>
            );
          })}
        </div>
      )}

      {isAdding && (
        <div className="char-memory-editor">
          <div className="form-group">
            <div className="form-label-row">
              <label htmlFor={addTextareaId} className="form-label">
                New note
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
              placeholder="e.g. Prefers short, direct replies"
              maxLength={MAX_MEMORY_ITEM_CHARS}
              rows={2}
              className="form-input char-editor-textarea"
              autoFocus
            />
          </div>

          {addError && (
            <div className="field-status is-invalid" role="alert">
              <AlertCircle size={14} />
              <span>{addError}</span>
            </div>
          )}

          <div className="char-editor-footer">
            <div className="char-editor-select">
              <Select
                label="Category"
                options={MEMORY_CATEGORY_OPTIONS}
                value={newCategory}
                onChange={setNewCategory}
              />
            </div>

            <div className="char-editor-actions">
              <button
                type="button"
                className="btn btn--ghost char-inline-btn"
                onClick={cancelAddForm}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary char-inline-btn"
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
        <div className="char-empty-state">
          <p className="char-empty-title">Nothing saved yet</p>
          <p className="char-empty-hint">
            As you chat, {characterName} picks up helpful notes about you—or add one yourself
            with Add note.
          </p>
        </div>
      ) : filteredMemories.length === 0 ? (
        <div className="char-empty-state">
          <p className="char-empty-title">No matching notes</p>
          <p className="char-empty-hint">
            {searchQuery.trim()
              ? `Nothing matches "${searchQuery.trim()}" in this view.`
              : `No notes saved under ${selectedCategory === 'all' ? 'this view' : MEMORY_CATEGORY_META[selectedCategory].label} yet.`}
          </p>
          {hasActiveFilter && (
            <button
              type="button"
              className="btn btn--secondary char-inline-btn"
              onClick={clearFilters}
            >
              Clear filters
            </button>
          )}
        </div>
      ) : (
        <ul className="char-memory-list" aria-label="Saved memories">
          {filteredMemories.map((item) => {
            if (editingId === item.id) {
              return (
                <li key={item.id} className="char-memory-item is-editing">
                  <div className="char-memory-editor">
                    <div className="form-group">
                      <div className="form-label-row">
                        <label htmlFor={editTextareaId} className="form-label">
                          Edit note
                        </label>
                        <span
                          className={`field-counter ${editContent.length >= MAX_MEMORY_ITEM_CHARS ? 'is-full' : ''}`}
                        >
                          {editContent.length} / {MAX_MEMORY_ITEM_CHARS}
                        </span>
                      </div>
                      <textarea
                        id={editTextareaId}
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
                        className="form-input char-editor-textarea"
                        autoFocus
                      />
                    </div>

                    {editError && (
                      <div className="field-status is-invalid" role="alert">
                        <AlertCircle size={14} />
                        <span>{editError}</span>
                      </div>
                    )}

                    <div className="char-editor-footer">
                      <div className="char-editor-select">
                        <Select
                          label="Category"
                          options={MEMORY_CATEGORY_OPTIONS}
                          value={editCategory}
                          onChange={setEditCategory}
                        />
                      </div>

                      <div className="char-editor-actions">
                        <button
                          type="button"
                          className="btn btn--ghost char-inline-btn"
                          onClick={cancelEdit}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn--primary char-inline-btn"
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

            const categoryMeta = MEMORY_CATEGORY_META[item.category];
            const sourceMeta = MEMORY_SOURCE_META[item.source];
            const isConfirmingDelete = confirmingDeleteId === item.id;

            return (
              <li
                key={item.id}
                className={`char-memory-item char-memory-item--${item.category} ${isConfirmingDelete ? 'is-confirming' : ''}`}
              >
                <div className="char-memory-body">
                  <p className="char-memory-text">{item.content}</p>
                  <div className="char-memory-meta">
                    <Tooltip label={categoryMeta.hint} placement="top">
                      <span className={`char-cat-pill char-cat-pill--${item.category}`}>
                        <span
                          className={`char-cat-dot char-cat-dot--${item.category}`}
                          aria-hidden="true"
                        />
                        {categoryMeta.label}
                      </span>
                    </Tooltip>
                    <Tooltip label={sourceMeta.tooltip} placement="top">
                      <span className="char-source-label">{sourceMeta.label}</span>
                    </Tooltip>
                  </div>
                </div>

                <div className="char-memory-actions">
                  {isConfirmingDelete ? (
                    <div className="char-delete-confirm">
                      <button
                        type="button"
                        className="btn btn--ghost char-confirm-btn"
                        onClick={() => setConfirmingDeleteId(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn--danger char-confirm-btn"
                        onClick={() => {
                          onDeleteMemory(item.id);
                          setConfirmingDeleteId(null);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ) : (
                    <>
                      <Tooltip label="Edit note" placement="top">
                        <button
                          type="button"
                          className="char-icon-btn"
                          onClick={() => startEdit(item)}
                          aria-label="Edit note"
                        >
                          <Pencil size={14} />
                        </button>
                      </Tooltip>
                      <Tooltip label="Remove note" placement="top">
                        <button
                          type="button"
                          className="char-icon-btn is-danger"
                          onClick={() => setConfirmingDeleteId(item.id)}
                          aria-label="Remove note"
                        >
                          <Trash2 size={14} />
                        </button>
                      </Tooltip>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="char-memories-footer">
        <span className="char-apply-hint">Changes apply right away</span>

        {memories.length > 0 && (
          confirmingClearAll ? (
            <div className="char-clear-confirm">
              <span className="char-clear-confirm-text">
                Remove all {memories.length} {memories.length === 1 ? 'note' : 'notes'}?
              </span>
              <div className="char-clear-confirm-actions">
                <button
                  type="button"
                  className="btn btn--secondary char-inline-btn"
                  onClick={() => setConfirmingClearAll(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn--danger char-inline-btn"
                  onClick={() => {
                    onClearAllMemories();
                    setConfirmingClearAll(false);
                  }}
                >
                  Clear all
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn--ghost is-danger char-inline-btn"
              onClick={() => setConfirmingClearAll(true)}
            >
              <Trash2 size={14} />
              <span>Clear all</span>
            </button>
          )
        )}
      </div>
    </div>
  );
};
