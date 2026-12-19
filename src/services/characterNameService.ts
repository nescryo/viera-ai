/** Maximum allowed length for a custom character display name. */
export const MAX_CHARACTER_NAME_CHARS = 40;

function getCustomCharacterNameKey(characterId: string): string {
  return `viera_custom_name_${characterId}`;
}

/** Normalize user-entered character name whitespace and enforce length bounds. */
export function normalizeCharacterName(raw: string, defaultName: string): string {
  const normalized = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_CHARACTER_NAME_CHARS).trim();
  return normalized || defaultName;
}

/** Read the locally saved custom display name for a character, if one is set. */
export function getCustomCharacterName(characterId: string): string | null {
  try {
    const raw = localStorage.getItem(getCustomCharacterNameKey(characterId));
    if (!raw) return null;
    const normalized = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_CHARACTER_NAME_CHARS).trim();
    return normalized || null;
  } catch {
    return null;
  }
}

/**
 * Persist or clear a character's custom display name on this device.
 * Returns the effective display name after normalization.
 */
export function saveCustomCharacterName(
  characterId: string,
  name: string,
  defaultName: string
): string {
  const effective = normalizeCharacterName(name, defaultName);
  const key = getCustomCharacterNameKey(characterId);
  try {
    if (effective === defaultName.trim()) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, effective);
    }
  } catch {
    console.warn('[Viera] Could not save custom character name.');
  }
  return effective;
}
