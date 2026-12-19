import React, { useEffect, useId, useRef, useState } from 'react';
import {
  Brain,
  RotateCcw,
  Save,
  Sparkles,
} from 'lucide-react';
import type { Persona } from '../../../types';
import {
  MAX_CHARACTER_NAME_CHARS,
  normalizeCharacterName,
} from '../../../services/characterNameService';
import type {
  MemorySettings,
  SavedMemoryCategory,
  SavedMemoryItem,
} from '../../../services/memory/memoryTypes';
import {
  areAllMemoryEnabled,
  buildMasterMemoryPatch,
  isAnyMemoryEnabled,
} from './characterMemoryConfig';
import { MemoryListPanel } from './MemoryListPanel';
import './CharacterSection.css';

export interface CharacterSectionProps {
  persona: Persona;
  memories: SavedMemoryItem[];
  settings: MemorySettings;
  onUpdateSettings: (patch: Partial<MemorySettings>) => void;
  onAddMemory: (content: string, category: SavedMemoryCategory) => boolean;
  onEditMemory: (id: string, content: string, category: SavedMemoryCategory) => boolean;
  onDeleteMemory: (id: string) => void;
  onClearAllMemories: () => void;
  onSaveCharacterProfile: (next: { name: string; lore: string }) => void;
}

type CharacterSubTab = 'profile' | 'memories';

/**
 * "Character" tab inside SettingsModal:
 * - Profile: display name, single Long-term memory toggle, and Backstory & scenario.
 * - Memories: spacious saved notes browser with category filters and instant updates.
 */
export const CharacterSection: React.FC<CharacterSectionProps> = ({
  persona,
  memories,
  settings,
  onUpdateSettings,
  onAddMemory,
  onEditMemory,
  onDeleteMemory,
  onClearAllMemories,
  onSaveCharacterProfile,
}) => {
  const [subTab, setSubTab] = useState<CharacterSubTab>('profile');

  const defaultName = persona.defaultName || persona.name;
  const persistedLore = persona.customLore || '';

  const [nameDraft, setNameDraft] = useState<string>(persona.name);
  const [loreDraft, setLoreDraft] = useState<string>(persistedLore);
  const [justSaved, setJustSaved] = useState(false);

  const lastSavedRef = useRef<{ personaId: string; name: string; lore: string } | null>(null);
  const nameInputId = useId();
  const loreTextareaId = useId();

  useEffect(() => {
    setNameDraft(persona.name);
    setLoreDraft(persistedLore);
    const pending = lastSavedRef.current;
    if (
      pending &&
      pending.personaId === persona.id &&
      pending.name === persona.name &&
      pending.lore === persistedLore
    ) {
      lastSavedRef.current = null;
      return;
    }
    setJustSaved(false);
  }, [persona.id, persona.name, persistedLore]);

  const effectiveDraftName = normalizeCharacterName(nameDraft, defaultName);
  const normalizedLoreDraft = loreDraft.trim();
  const persistedLoreTrimmed = persistedLore.trim();
  const isNameDirty = effectiveDraftName !== persona.name;
  const isLoreDirty = normalizedLoreDraft !== persistedLoreTrimmed;
  const isProfileDirty = isNameDirty || isLoreDirty;
  const isCustomName = effectiveDraftName !== defaultName;
  const wordCount = normalizedLoreDraft ? normalizedLoreDraft.split(/\s+/).length : 0;

  const anyMemoryOn = isAnyMemoryEnabled(settings);
  const allMemoryOn = areAllMemoryEnabled(settings);
  const hasPartialMemoryState = anyMemoryOn && !allMemoryOn;

  const handleSaveProfile = () => {
    if (!isProfileDirty) return;
    lastSavedRef.current = {
      personaId: persona.id,
      name: effectiveDraftName,
      lore: normalizedLoreDraft,
    };
    setNameDraft(effectiveDraftName);
    setLoreDraft(normalizedLoreDraft);
    onSaveCharacterProfile({
      name: effectiveDraftName,
      lore: normalizedLoreDraft,
    });
    setJustSaved(true);
  };

  const handleRevertProfile = () => {
    setNameDraft(persona.name);
    setLoreDraft(persistedLore);
    setJustSaved(false);
  };

  const handleResetName = () => {
    setNameDraft(defaultName);
    if (justSaved) setJustSaved(false);
  };

  return (
    <section className="character-section" aria-label="Character settings">
      <div className="char-subtabs" role="tablist" aria-label="Character views">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'profile'}
          className={`char-subtab ${subTab === 'profile' ? 'active' : ''}`}
          onClick={() => setSubTab('profile')}
        >
          <Sparkles size={14} />
          <span>Profile</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'memories'}
          className={`char-subtab ${subTab === 'memories' ? 'active' : ''}`}
          onClick={() => setSubTab('memories')}
        >
          <Brain size={14} />
          <span>Memories</span>
          <span className="char-subtab-count">{memories.length}</span>
        </button>
      </div>

      {subTab === 'profile' ? (
        <div className="char-profile-panel">
          <div className="char-identity-card">
            {persona.avatarUrl ? (
              <img
                src={persona.avatarUrl}
                alt={effectiveDraftName}
                className="char-avatar"
              />
            ) : null}

            <div className="char-identity-fields">
              <div className="form-group">
                <div className="form-label-row">
                  <label htmlFor={nameInputId} className="form-label">
                    Display name
                  </label>
                  <span
                    className={`field-counter ${nameDraft.length >= MAX_CHARACTER_NAME_CHARS ? 'is-full' : ''}`}
                  >
                    {nameDraft.length} / {MAX_CHARACTER_NAME_CHARS}
                  </span>
                </div>

                <div className="char-name-row">
                  <input
                    id={nameInputId}
                    type="text"
                    value={nameDraft}
                    onChange={(e) => {
                      setNameDraft(e.target.value.slice(0, MAX_CHARACTER_NAME_CHARS));
                      if (justSaved) setJustSaved(false);
                    }}
                    maxLength={MAX_CHARACTER_NAME_CHARS}
                    placeholder={defaultName}
                    className="form-input"
                  />
                  {isCustomName && (
                    <button
                      type="button"
                      className="btn btn--ghost char-inline-btn char-reset-btn"
                      onClick={handleResetName}
                    >
                      <RotateCcw size={13} />
                      <span>Reset</span>
                    </button>
                  )}
                </div>

                <span className="field-hint">
                  {isCustomName
                    ? `Shown in chat, memory, and games. Based on ${defaultName}.`
                    : 'Shown in chat, memory, and games. Leave blank to keep the default name.'}
                </span>
              </div>
            </div>
          </div>

          <div className="char-memory-toggle-card">
            <label className="settings-toggle-row">
              <span className="settings-toggle-text">
                <span className="settings-toggle-title">Long-term memory</span>
                <span className="field-hint">
                  Let {effectiveDraftName} remember facts about you, save new ones from chat, and
                  look back at earlier conversations.
                </span>
              </span>
              <input
                type="checkbox"
                className="settings-switch settings-switch--accent"
                checked={anyMemoryOn}
                onChange={(e) => onUpdateSettings(buildMasterMemoryPatch(e.target.checked))}
              />
            </label>
            {hasPartialMemoryState && (
              <div className="char-partial-note">
                <span>Some older memory options are currently off.</span>
                <button
                  type="button"
                  className="char-link-btn"
                  onClick={() => onUpdateSettings(buildMasterMemoryPatch(true))}
                >
                  Turn on all
                </button>
              </div>
            )}
          </div>

          <div className="char-lore-card">
            <div className="form-group">
              <div className="form-label-row">
                <label htmlFor={loreTextareaId} className="form-label">
                  Backstory &amp; scenario
                </label>
                <div className="char-lore-label-meta">
                  <span className="char-word-count">{wordCount} {wordCount === 1 ? 'word' : 'words'}</span>
                  {loreDraft.trim() && (
                    <button
                      type="button"
                      className="char-link-btn is-danger"
                      onClick={() => {
                        setLoreDraft('');
                        if (justSaved) setJustSaved(false);
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <textarea
                id={loreTextareaId}
                value={loreDraft}
                onChange={(e) => {
                  setLoreDraft(e.target.value);
                  if (justSaved) setJustSaved(false);
                }}
                placeholder="Write a custom backstory, setting, or relationship you want the character to always follow"
                rows={6}
                className="form-input char-lore-textarea"
              />
              <span className="field-hint">
                Details here always guide how {effectiveDraftName} acts, even if they differ from
                saved notes.
              </span>
            </div>
          </div>

          <div className="char-profile-footer">
            <span
              className={`char-save-status ${isProfileDirty ? 'is-dirty' : justSaved ? 'is-saved' : ''}`}
            >
              {isProfileDirty
                ? 'Unsaved changes'
                : justSaved
                  ? 'Saved'
                  : 'Long-term memory toggle applies right away'}
            </span>

            <div className="char-profile-actions">
              {isProfileDirty && (
                <button
                  type="button"
                  className="btn btn--ghost char-inline-btn"
                  onClick={handleRevertProfile}
                >
                  Revert
                </button>
              )}
              <button
                type="button"
                className="btn btn--primary char-inline-btn"
                onClick={handleSaveProfile}
                disabled={!isProfileDirty}
              >
                <Save size={14} />
                <span>Save changes</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <MemoryListPanel
          characterName={persona.name}
          memories={memories}
          onAddMemory={onAddMemory}
          onEditMemory={onEditMemory}
          onDeleteMemory={onDeleteMemory}
          onClearAllMemories={onClearAllMemories}
        />
      )}
    </section>
  );
};
