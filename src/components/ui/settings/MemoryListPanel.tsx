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
  type SavedMemoryItem,
} from '../../../services/memory/memoryTypes';
import { Tooltip } from '../Tooltip';
import {
  MEMORY_SOURCE_META,
  filterSavedMemories,
} from './characterMemoryConfig';

interface MemoryListPanelProps {
  characterName: string;
  memories: SavedMemoryItem[];
  onAddMemory: (content: string) => boolean;
  onEditMemory: (id: string, content: string) => boolean;
  onDeleteMemory: (id: string) => void;
  onClearAllMemories: () => void;
}

/**
 * Spacious Saved Memories view inside Settings -> Character -> Memories.
 * Uses a single calm card style without categories or nested scroll boxes.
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

  const [isAdding, setIsAdding] = useState(false);
  const [newContent, setNewContent] = useState('');
  const [addError, setAddError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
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

  const filteredMemories = useMemo(
    () => filterSavedMemories(sortedMemories, searchQuery),
    [sortedMemories, searchQuery]
  );

  const capacityRatio = memories.length / MAX_SAVED_MEMORIES_PER_CHARACTER;
  const capacityPercent = Math.min(100, Math.round(capacityRatio * 100));
  const isAtCapacity = memories.length >= MAX_SAVED_MEMORIES_PER_CHARACTER;
  const isNearCapacity = !isAtCapacity && capacityRatio >= MEMORY_CAPACITY_WARNING_RATIO;

  const openAddForm = () => {
    setIsAdding(true);
    setAddError(null);
    setEditingId(null);
    setEditError(null);
    setConfirmingDeleteId(null);
  };

  const cancelAddForm = () => {
    setIsAdding(false);
    setNewContent('');
    setAddError(null);
  };

  const handleAddSubmit = () => {
    const trimmed = newContent.trim();
    if (!trimmed) {
      setAddError('Write a short note to remember.');
      return;
    }
    const added = onAddMemory(trimmed);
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
    const updated = onEditMemory(id, trimmed);
    if (!updated) {
      setEditError("That matches an existing note or couldn't be saved.");
      return;
    }
    cancelEdit();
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
            Nothing matches &ldquo;{searchQuery.trim()}&rdquo;.
          </p>
          <button
            type="button"
            className="btn btn--secondary char-inline-btn"
            onClick={() => setSearchQuery('')}
          >
            Clear search
          </button>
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

            const sourceMeta = MEMORY_SOURCE_META[item.source];
            const isConfirmingDelete = confirmingDeleteId === item.id;

            return (
              <li
                key={item.id}
                className={`char-memory-item ${isConfirmingDelete ? 'is-confirming' : ''}`}
              >
                <div className="char-memory-body">
                  <p className="char-memory-text">{item.content}</p>
                  <Tooltip label={sourceMeta.tooltip} placement="top">
                    <span className="char-source-label">{sourceMeta.label}</span>
                  </Tooltip>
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
