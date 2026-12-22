import React, { useRef } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import {
  BACKGROUND_THEMES,
  DEFAULT_BACKGROUND_THEME_ID,
  type BackgroundThemeId,
} from '../../../data/backgroundThemes';
import './AppearanceSection.css';

export interface AppearanceSectionProps {
  backgroundTheme: BackgroundThemeId;
  onSelectBackgroundTheme: (themeId: BackgroundThemeId) => void;
}

/**
 * "Appearance" tab inside SettingsModal:
 * Lets the user switch between atmospheric scene background presets with instant auto-save.
 */
export const AppearanceSection: React.FC<AppearanceSectionProps> = ({
  backgroundTheme,
  onSelectBackgroundTheme,
}) => {
  const cardRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const isDefault = backgroundTheme === DEFAULT_BACKGROUND_THEME_ID;

  const handleRadioKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    const count = BACKGROUND_THEMES.length;
    let next = index;

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      next = (index + 1) % count;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      next = (index - 1 + count) % count;
    } else if (e.key === 'Home') {
      next = 0;
    } else if (e.key === 'End') {
      next = count - 1;
    } else {
      return;
    }

    e.preventDefault();
    const nextTheme = BACKGROUND_THEMES[next];
    onSelectBackgroundTheme(nextTheme.id);
    cardRefs.current[next]?.focus();
  };

  return (
    <section className="appearance-section" aria-label="Appearance settings">
      <div className="appearance-header">
        <div className="appearance-header-row">
          <h4 className="appearance-title">Background theme</h4>
          {!isDefault && (
            <button
              type="button"
              className="appearance-reset-btn"
              onClick={() => onSelectBackgroundTheme(DEFAULT_BACKGROUND_THEME_ID)}
            >
              <RotateCcw size={12} />
              <span>Reset to default</span>
            </button>
          )}
        </div>
        <p className="field-hint">
          Choose the backdrop behind the character. Changes apply immediately and stay saved on this device.
        </p>
      </div>

      <div
        className="appearance-theme-grid"
        role="radiogroup"
        aria-label="Background theme"
      >
        {BACKGROUND_THEMES.map((theme, index) => {
          const isSelected = theme.id === backgroundTheme;
          return (
            <button
              key={theme.id}
              ref={(el) => { cardRefs.current[index] = el; }}
              type="button"
              role="radio"
              aria-checked={isSelected}
              tabIndex={isSelected ? 0 : -1}
              className={`appearance-theme-card ${isSelected ? 'is-selected' : ''}`}
              onClick={() => onSelectBackgroundTheme(theme.id)}
              onKeyDown={(e) => handleRadioKeyDown(e, index)}
            >
              <span
                className="appearance-swatch"
                style={{ backgroundImage: theme.previewGradient }}
                aria-hidden="true"
              >
                <span
                  className="appearance-swatch-glow"
                  style={{ background: theme.previewGlow }}
                />
                {theme.hasParticles && (
                  <span
                    className="appearance-swatch-particles"
                    style={{ '--swatch-particle': theme.previewParticleColor } as React.CSSProperties}
                  />
                )}
                {isSelected && (
                  <span className="appearance-swatch-check">
                    <Check size={13} strokeWidth={2.75} />
                  </span>
                )}
              </span>

              <span className="appearance-card-meta">
                <span className="appearance-card-header">
                  <span className="appearance-card-name">{theme.name}</span>
                  {theme.id === DEFAULT_BACKGROUND_THEME_ID && (
                    <span className="appearance-default-tag">Default</span>
                  )}
                </span>
                <span className="appearance-card-desc">{theme.description}</span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
};
