export type BackgroundThemeId =
  | 'deep-sea'
  | 'cosmic-night'
  | 'sunset-dusk'
  | 'sakura-bloom'
  | 'emerald-grove'
  | 'minimal-dark';

export interface BackgroundThemeDefinition {
  id: BackgroundThemeId;
  name: string;
  description: string;
  /** CSS gradient shown in the Appearance swatch preview. */
  previewGradient: string;
  /** Radial glow overlay layered on top of the swatch gradient. */
  previewGlow: string;
  /** Subtle ambient particle color for swatch previews. */
  previewParticleColor: string;
  /** Whether the theme renders animated CSS ambient particles. */
  hasParticles: boolean;
}

/** Default background theme: clean dark studio backdrop without ambient particles. */
export const DEFAULT_BACKGROUND_THEME_ID: BackgroundThemeId = 'minimal-dark';

/** Ordered list of selectable scene background themes shown in Settings -> Appearance. */
export const BACKGROUND_THEMES: readonly BackgroundThemeDefinition[] = [
  {
    id: 'minimal-dark',
    name: 'Minimal Dark',
    description: 'Clean dark charcoal backdrop with subtle spotlight, no particles.',
    previewGradient: 'linear-gradient(180deg, #0a0b10 0%, #11131b 52%, #161923 100%)',
    previewGlow:
      'radial-gradient(ellipse 56% 70% at 50% 44%, rgba(255, 255, 255, 0.14) 0%, rgba(148, 163, 184, 0.05) 50%, transparent 80%)',
    previewParticleColor: 'transparent',
    hasParticles: false,
  },
  {
    id: 'deep-sea',
    name: 'Deep Sea',
    description: 'Abyssal navy gradient with soft teal glow and rising bubbles.',
    previewGradient: 'linear-gradient(180deg, #080c22 0%, #09132b 45%, #081f2d 80%, #09262f 100%)',
    previewGlow:
      'radial-gradient(ellipse 55% 70% at 50% 44%, rgba(70, 150, 255, 0.28) 0%, rgba(40, 110, 200, 0.1) 50%, transparent 78%), radial-gradient(ellipse 75% 38% at 50% 100%, rgba(0, 200, 210, 0.2) 0%, transparent 82%)',
    previewParticleColor: 'rgba(170, 225, 255, 0.65)',
    hasParticles: true,
  },
  {
    id: 'cosmic-night',
    name: 'Cosmic Night',
    description: 'Starlit indigo nebula with gentle drifting stardust.',
    previewGradient: 'linear-gradient(180deg, #070616 0%, #110c2a 44%, #1a113b 78%, #101230 100%)',
    previewGlow:
      'radial-gradient(ellipse 58% 68% at 50% 42%, rgba(129, 140, 248, 0.34) 0%, rgba(99, 102, 241, 0.12) 52%, transparent 80%), radial-gradient(ellipse 56% 42% at 22% 24%, rgba(168, 85, 247, 0.24) 0%, transparent 76%)',
    previewParticleColor: 'rgba(224, 231, 255, 0.78)',
    hasParticles: true,
  },
  {
    id: 'sunset-dusk',
    name: 'Sunset Dusk',
    description: 'Warm twilight horizon with amber glow and floating embers.',
    previewGradient: 'linear-gradient(180deg, #0d0b1e 0%, #1e132c 38%, #34192d 72%, #4a232b 100%)',
    previewGlow:
      'radial-gradient(ellipse 60% 66% at 50% 48%, rgba(251, 146, 60, 0.3) 0%, rgba(244, 114, 182, 0.14) 52%, transparent 80%), radial-gradient(ellipse 84% 40% at 50% 100%, rgba(251, 191, 36, 0.28) 0%, transparent 82%)',
    previewParticleColor: 'rgba(253, 214, 152, 0.7)',
    hasParticles: true,
  },
  {
    id: 'sakura-bloom',
    name: 'Sakura Bloom',
    description: 'Moonlit plum dusk with soft rose aura and drifting petals.',
    previewGradient: 'linear-gradient(180deg, #120c1c 0%, #21132b 44%, #311936 78%, #3d1e3b 100%)',
    previewGlow:
      'radial-gradient(ellipse 58% 68% at 50% 44%, rgba(244, 114, 182, 0.32) 0%, rgba(217, 70, 239, 0.12) 52%, transparent 80%), radial-gradient(ellipse 74% 38% at 50% 100%, rgba(251, 207, 232, 0.22) 0%, transparent 80%)',
    previewParticleColor: 'rgba(251, 207, 232, 0.75)',
    hasParticles: true,
  },
  {
    id: 'emerald-grove',
    name: 'Emerald Grove',
    description: 'Nocturnal jade forest backdrop with drifting firefly light.',
    previewGradient: 'linear-gradient(180deg, #061113 0%, #091d1c 44%, #0c2b26 78%, #103329 100%)',
    previewGlow:
      'radial-gradient(ellipse 56% 68% at 50% 44%, rgba(52, 211, 153, 0.28) 0%, rgba(16, 185, 129, 0.1) 50%, transparent 80%), radial-gradient(ellipse 72% 36% at 50% 100%, rgba(163, 230, 53, 0.2) 0%, transparent 80%)',
    previewParticleColor: 'rgba(187, 247, 208, 0.72)',
    hasParticles: true,
  },
];

const BACKGROUND_THEME_IDS = new Set<string>(BACKGROUND_THEMES.map((theme) => theme.id));

/** Type guard checking whether a raw string matches a known background theme ID. */
export function isBackgroundThemeId(value: string): value is BackgroundThemeId {
  return BACKGROUND_THEME_IDS.has(value);
}

/** Resolve a theme ID (or unknown/missing value) to its full definition, falling back to the default theme. */
export function getBackgroundThemeById(id: string | null | undefined): BackgroundThemeDefinition {
  if (id && isBackgroundThemeId(id)) {
    const found = BACKGROUND_THEMES.find((theme) => theme.id === id);
    if (found) return found;
  }
  return (
    BACKGROUND_THEMES.find((theme) => theme.id === DEFAULT_BACKGROUND_THEME_ID) ??
    BACKGROUND_THEMES[0]
  );
}
