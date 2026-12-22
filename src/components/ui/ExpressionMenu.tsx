import React, { useEffect, useRef, useState } from 'react';
import { Smile } from 'lucide-react';
import { Tooltip } from './Tooltip';
import {
  EMOTION_REGISTRY,
  ACTIVE_MODIFIER_REGISTRY,
  EYE_REGISTRY,
  DEFAULT_EMOTION_ID,
  formatExpressionSpec,
  parseExpressionSpec
} from '../../data/emotionRegistry';

const BASE_EMOTIONS = EMOTION_REGISTRY.filter((emo) => !emo.alias);

interface ExpressionMenuProps {
  currentEmotion: string;
  onSelectEmotion: (emotion: string) => void;
}

/**
 * Header expression menu: preview facial expressions, modifiers, and eye symbols.
 * Closes on outside click or Escape.
 */
export const ExpressionMenu: React.FC<ExpressionMenuProps> = ({
  currentEmotion,
  onSelectEmotion
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const spec = parseExpressionSpec(currentEmotion);
  const activeBase = spec.base ?? DEFAULT_EMOTION_ID;
  const hasModifiers = Object.keys(spec.modifiers).length > 0;

  const selectBase = (id: string) => {
    onSelectEmotion(formatExpressionSpec({ ...spec, base: id, baseWeight: 1 }));
  };

  /** Picks an eye symbol, or clears it with `null`. Clicking the active symbol clears it. */
  const selectEye = (id: string | null) => {
    onSelectEmotion(formatExpressionSpec({
      ...spec,
      base: activeBase,
      baseWeight: 1,
      eye: id ? { id, weight: 1 } : undefined
    }));
  };

  const toggleModifier = (id: string) => {
    const modifiers = { ...spec.modifiers };
    if ((modifiers[id] ?? 0) > 0) delete modifiers[id];
    else modifiers[id] = 1;
    onSelectEmotion(formatExpressionSpec({ ...spec, base: activeBase, baseWeight: 1, modifiers }));
  };

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div className="expression-menu-container" ref={menuRef}>
      <Tooltip label="Expressions" placement="bottom" disabled={isOpen}>
        <button
          ref={triggerRef}
          type="button"
          className={`icon-btn expression-trigger-btn ${isOpen ? 'active' : ''}`}
          onClick={() => setIsOpen((prev) => !prev)}
          aria-expanded={isOpen}
          aria-haspopup="true"
          aria-label="Open expressions menu"
        >
          <Smile size={23} strokeWidth={2} />
        </button>
      </Tooltip>

      {isOpen && (
        <div className="expression-dropdown-card">
          <div className="expression-dropdown-scroll">
          <div className="expression-dropdown-header">Expression</div>
          <div className="expression-dropdown-divider" />
          <div className="testing-emotions-list">
            {BASE_EMOTIONS.map((emo) => {
              const isActive = activeBase === emo.id;
              return (
                <button
                  key={emo.id}
                  type="button"
                  className={`emotion-test-btn ${isActive ? 'active' : ''}`}
                  onClick={() => selectBase(emo.id)}
                  aria-pressed={isActive}
                  aria-label={`Test expression: ${emo.label}`}
                >
                  {emo.label}
                </button>
              );
            })}
          </div>
          <div className="expression-dropdown-divider expression-dropdown-divider-section" />
          <div className="expression-dropdown-header">Overlays</div>
          <div className="testing-emotions-list">
            {ACTIVE_MODIFIER_REGISTRY.map((mod) => {
              const isActive = (spec.modifiers[mod.id] ?? 0) > 0;
              return (
                <button
                  key={mod.id}
                  type="button"
                  className={`emotion-test-btn ${isActive ? 'active' : ''}`}
                  onClick={() => toggleModifier(mod.id)}
                  aria-pressed={isActive}
                  aria-label={`Toggle overlay: ${mod.label}`}
                >
                  {mod.label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="emotion-test-btn emotion-reset-btn"
            disabled={!hasModifiers}
            onClick={() => onSelectEmotion(formatExpressionSpec({ ...spec, base: activeBase, baseWeight: 1, modifiers: {} }))}
          >
            Reset overlays
          </button>
          <div className="expression-dropdown-divider expression-dropdown-divider-section" />
          <div className="expression-dropdown-header">Eyes</div>
          <div className="testing-emotions-list">
            {EYE_REGISTRY.map((eye) => (
              <button
                key={eye.id}
                type="button"
                className={`emotion-test-btn ${spec.eye?.id === eye.id ? 'active' : ''}`}
                onClick={() => selectEye(spec.eye?.id === eye.id ? null : eye.id)}
                aria-pressed={spec.eye?.id === eye.id}
                aria-label={`Eye symbol: ${eye.label}`}
              >
                {eye.label}
              </button>
            ))}
          </div>
          </div>
        </div>
      )}
    </div>
  );
};
