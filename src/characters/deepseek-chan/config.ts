import type { CharacterModelConfig } from '../types';

/**
 * DeepSeek-chan Live2D model (free model, see its terms of use file).
 * Files live in public/models/deepseek-chan/.
 * Emotion values are a first pass and need visual tuning.
 */
export const DEEPSEEK_CHAN_MODEL_CONFIG: CharacterModelConfig = {
  modelUrl: '/models/deepseek-chan/%E5%A4%A7%E8%82%A5%E9%B1%BC.model3.json',
  scale: 1.80,
  anchor: [0.5, 0.79],
  maskRenderTextures: 2, // the model has 49 clipping masks (> 36)
  interactiveRig: 'deepseek-chan',
  params: {
    angleX: 'ParamAngleX',
    angleY: 'ParamAngleY',
    angleZ: 'ParamAngleZ',
    bodyAngleX: 'ParamBodyAngleX',
    bodyAngleZ: 'ParamBodyAngleZ',
    eyeBallX: 'ParamEyeBallX',
    eyeBallY: 'ParamEyeBallY',
    mouthOpen: 'ParamMouthOpenY',
    mouthForm: 'ParamMouthForm',
    breath: 'ParamBreath',
    // Added on top of physics output. Ranges: ChestY* -1..1, BodyAngleY/ShoulderY/ShoulderYy -30..30.
    breathTargets: [
      { id: 'ChestY4', amount: 1, channel: 'chest' },
      { id: 'ParamBodyAngleY', amount: 3, channel: 'chest' },
      { id: 'ShoulderY', amount: 6, channel: 'shoulder' },
      { id: 'ShoulderYy', amount: 8, channel: 'shoulder' }
    ],
    // Chest jiggle on top of physics. Ranges: ChestX*/ChestY* -1..1.
    jiggleTargets: [
      { id: 'ChestX1', amount: 0.3, axis: 'x' },
      { id: 'ChestX2', amount: 0.3, axis: 'x' },
      { id: 'ChestY1', amount: 0.4, axis: 'y' },
      { id: 'ChestY2', amount: 0.3, axis: 'y' },
      { id: 'ChestY3', amount: 0.3, axis: 'y' }
    ],
    // Ribbon swing on top of physics. Amounts are fractions of each parameter's half-range.
    ribbonTargets: [
      ...['LRibbonX1', 'LRibbonX2', 'LRibbonX3', 'LRibbonX4'].map((id) => ({ id, amount: 0.25, axis: 'x' as const, relative: true })),
      ...['RRibbonX1', 'RRibbonX2', 'RRibbonX3', 'RRibbonX4'].map((id) => ({ id, amount: 0.25, axis: 'x' as const, relative: true })),
      ...['ribbonX1', 'ribbonX2', 'ribbonX3', 'ribbonX4', 'ribbonX5', 'ribbonX6', 'ribbonX7'].map((id) => ({ id, amount: 0.25, axis: 'x' as const, relative: true })),
      ...['ribbonY1', 'ribbonY2', 'ribbonY3', 'ribbonY4', 'ribbonY5', 'ribbonY6', 'ribbonY7'].map((id) => ({ id, amount: 0.25, axis: 'y' as const, relative: true }))
    ],
    // Verified short-skirt vertical chains (SkirtY6/7/9/8) + horizontal sway parameters.
    skirtTargets: [
      ...['SkirtX1', 'SkirtX2', 'SkirtX3', 'SkirtX4'].map((id) => ({ id, amount: 0.08, axis: 'x' as const, relative: true })),
      ...['SkirtLayerX1', 'SkirtLayerX2', 'SkirtLayerX3', 'SkirtLayerX4', 'SkirtLayerX5', 'SkirtLayerX6'].map((id) => ({ id, amount: 0.06, axis: 'x' as const, relative: true })),
      ...['SkirtY6', 'SkirtY7', 'SkirtY9', 'SkirtY8'].map((id) => ({ id, amount: 0.05, axis: 'y' as const, relative: true }))
    ],
    // Standing weight shift and breath coupling at the hips, on top of physics. Amounts are
    // fractions of each parameter's half-range. First pass: the ranges and the direction of
    // each parameter were not checked, and HipAngleYUP / HipAngleYDOWN are assumed to be
    // opposite halves. Needs visual tuning.
    hipTargets: [
      { id: 'HipAngleZ', amount: 0.12, channel: 'shift' },
      { id: 'HipZ1', amount: 0.1, channel: 'shift' },
      { id: 'HipZ2', amount: 0.1, channel: 'shift' },
      { id: 'HipAngleYUP', amount: 0.05, channel: 'breath' },
      { id: 'HipAngleYDOWN', amount: -0.05, channel: 'breath' }
    ],
    // Arm sway and speaking gestures. Amounts are fractions of each parameter's half-range;
    // signs and sizes are a first pass and need visual tuning.
    armTargets: [
      { id: 'LArm', amount: 0.35, channel: 'arm', side: 'l' },
      { id: 'LForearm', amount: 0.4, channel: 'forearm', side: 'l' },
      { id: 'LWrist', amount: 0.4, channel: 'wrist', side: 'l' },
      { id: 'LHand', amount: 0.3, channel: 'hand', side: 'l' },
      { id: 'RArm', amount: 0.35, channel: 'arm', side: 'r' },
      { id: 'RForearm', amount: 0.4, channel: 'forearm', side: 'r' },
      { id: 'RWrist', amount: 0.4, channel: 'wrist', side: 'r' },
      { id: 'RHand', amount: 0.3, channel: 'hand', side: 'r' },
      // Gravity compensation: counter-rotate against head pitch (pointer.y) so the arms keep
      // hanging down when the head and chest tilt up. Signs and sizes are guesses (the arm
      // parameter ranges were not checked); flip the sign if the arms lift more, not less.
      { id: 'LArm', amount: -0.5, channel: 'lift', side: 'l' },
      { id: 'RArm', amount: -0.5, channel: 'lift', side: 'r' },
      { id: 'LForearm', amount: -0.2, channel: 'lift', side: 'l' },
      { id: 'RForearm', amount: -0.2, channel: 'lift', side: 'r' },
      { id: 'ShoulderY', amount: -0.3, channel: 'lift', side: 'l' }
    ],
    visemes: { a: 'ParamA', i: 'ParamI', u: 'ParamU', e: 'ParamE', o: 'ParamO' }
  },
  emotions: {
    relaxed: {},
    // Drive ParamBrowLY2/ParamBrowRY2 and Press directly so both asymmetrical brows stay visible below the bangs.
    confused: {
      ParamBrowLY: -0.35,
      ParamBrowRY: -1,
      ParamBrowLY2: -0.35,
      ParamBrowRY2: -1,
      Press: 0.5,
      ParamBrowLAngle: 0.55,
      ParamBrowRAngle: -0.5,
      LEyeSquint: 0.15,
      REyeSquint: 0.35,
      ParamMouthForm: -0.35,
      MouthX: -0.4,
      Mouthpucker: 0.5,
      MouthPuckerWiden: -0.25
    },
    happy: {
      EyeSmile: 1,
      ParamMouthForm: 1,
      MouthSmile_L: 0.75,
      MouthSmile_R: 0.75,
      ParamBrowLY: 0.35,
      ParamBrowRY: 0.35,
      key7: 0.18
    },
    excited: {
      EyeSmile: 1,
      ParamMouthForm: 1,
      MouthSmile_L: 1,
      MouthSmile_R: 1,
      ParamBrowLY: 0.85,
      ParamBrowRY: 0.85,
      ParamBrowLAngle: 0.35,
      ParamBrowRAngle: 0.35,
      key7: 0.28
    },
    teasing: {
      EyeSmile: 0.85,
      ParamMouthForm: 1,
      MouthSmile_L: 1,
      MouthSmile_R: 0.15,
      MouthX: 0.5,
      MouthPuckerWiden: 0.3,
      LEyeSquint: 0.65,
      REyeSquint: 0.5,
      ParamBrowLY: -0.25,
      ParamBrowRY: -0.65,
      ParamBrowLAngle: 0.75,
      ParamBrowRAngle: 0.9,
      key7: 0.1
    },
    // Drive CheeckPuffR/CheeckPuffL directly because PhysicsSetting91 uses Mobility 0.01.
    pouting: {
      key7: 0.35,
      ParamMouthForm: -0.75,
      CheeckPuff: 1,
      CheeckPuffR: 1,
      CheeckPuffL: 1,
      CheeckPuff2: 0.8,
      Mouthpucker: 0.9,
      MouthPuckerWiden: -0.35,
      ParamBrowLY: -0.4,
      ParamBrowRY: -0.4,
      LEyeSquint: 0.35,
      REyeSquint: 0.35
    },
    jealous: {
      ParamMouthForm: -0.75,
      MouthX: -0.55,
      Mouthpucker: 0.45,
      ParamBrowLY: -0.7,
      ParamBrowRY: -0.7,
      ParamBrowLAngle: -0.4,
      ParamBrowRAngle: -0.4,
      LEyeSquint: 0.7,
      REyeSquint: 0.7,
      key7: 0.25
    },
    // Narrow scrutinizing squint with clearly asymmetric brows and a tight side-shifted flat mouth.
    suspicious: {
      LEyeSquint: 1,
      REyeSquint: 0.9,
      ParamBrowLY: -1,
      ParamBrowRY: -0.3,
      ParamBrowLY3: 0.85,
      ParamBrowLAngleSmoothing: -0.8,
      ParamBrowLAngle: -0.8,
      ParamBrowRAngle: -0.2,
      ParamMouthForm: -0.65,
      MouthX: 0.75,
      MouthPuckerWiden: -0.25
    },
    // Milder irritation below angry: symmetrical furrowed brows, unamused eyes, and a closed grumbling frown.
    annoyed: {
      ParamBrowLY: -0.85,
      ParamBrowRY: -0.85,
      ParamBrowLY3: 0.7,
      ParamBrowRY3: 0.7,
      ParamBrowLAngleSmoothing: -0.7,
      ParamBrowRAngleSmoothing: -0.7,
      ParamBrowLAngle: -0.7,
      ParamBrowRAngle: -0.7,
      Emotion2: -0.55,
      Emotion: -0.55,
      LEyeSquint: 0.45,
      REyeSquint: 0.45,
      ParamMouthForm: -0.95,
      MouthX: -0.45,
      Mouthpucker: 0.25,
      MouthPuckerWiden: 0.2,
      NoseNeer: 0.3
    },
    // Keep terrified brows visibly below the bangs with wide shock eyes and a tense closed frown.
    terrified: {
      ShockL: 1,
      ShockR: 1,
      BrowInnerUp: 1,
      ParamBrowLY: -0.65,
      ParamBrowRY: -0.65,
      ParamBrowLY2: -0.65,
      ParamBrowRY2: -0.65,
      ParamBrowLAngle: -1,
      ParamBrowRAngle: -1,
      ParamMouthForm: -1,
      MouthPuckerWiden: 0.55,
      NoseNeer: 0.35
    },
    surprised: {
      ParamBrowLY: 1,
      ParamBrowRY: 1,
      MouthFunnel: 0.65
    },
    // Drive physics-coupled brow and Emotion outputs directly since expressions apply post-physics.
    angry: {
      ParamBrowLY: -1,
      ParamBrowRY: -1,
      ParamBrowLY3: 1,
      ParamBrowRY3: 1,
      ParamBrowLAngleSmoothing: -1,
      ParamBrowRAngleSmoothing: -1,
      ParamBrowLAngle: -1,
      ParamBrowRAngle: -1,
      Emotion2: -1,
      Emotion: -1,
      ParamMouthForm: -1,
      MouthPuckerWiden: 0.35,
      LEyeSquint: 0.8,
      REyeSquint: 0.8,
      NoseNeer: 0.8
    },
    worried: {
      BrowInnerUp: 1,
      ParamBrowLY: -0.75,
      ParamBrowRY: -0.75,
      ParamBrowLAngle: -0.95,
      ParamBrowRAngle: -0.95,
      LEyeSquint: 0.28,
      REyeSquint: 0.28,
      ParamMouthForm: -1,
      Mouthpucker: 0.35,
      MouthPuckerWiden: -0.25
    },
    // Keep sad brows visibly below the bangs with a clear downturned outer slant.
    sad: {
      BrowInnerUp: 1,
      ParamBrowLY: -0.95,
      ParamBrowRY: -0.95,
      ParamBrowLY2: -0.85,
      ParamBrowRY2: -0.85,
      ParamBrowLAngle: -1,
      ParamBrowRAngle: -1,
      LEyeSquint: 0.1,
      REyeSquint: 0.1,
      ParamMouthForm: -0.95,
      MouthPuckerWiden: -0.15
    }
  },
  // Deltas at weight 1. Rig parameters: key7 blush, key1 black face (gloom), key2 tears, key13 cold
  // sweat. Their Exp3 files all set 1.0 with Add blend.
  modifiers: {
    blush: { key7: 1 },
    gloom: { key1: 1 },
    tears: { key2: 1 },
    // key13 enables cold sweat while SweatBurst2/4/6 toggle the droplets normally animated by IDLE.motion3.json.
    'cold-sweat': {
      key13: 1,
      SweatBurst1: 0.6,
      SweatBurst2: 1,
      SweatBurst3: 0.6,
      SweatBurst4: 1,
      SweatBurst5: 0.6,
      SweatBurst6: 1,
      Sweat1: 0.7,
      Sweat2: 0.7
    },
    // Eye shape axes. Not in the EyeBlink group, so safe to add.
    'eye-squint': { LEyeSquint: 1, REyeSquint: 1 },
    // ShockL/ShockR shrink irises; lift brows and widen eyelids too so shock reads clearly.
    'shock-eyes': { ShockL: 1, ShockR: 1, ParamBrowLY: 0.5, ParamBrowRY: 0.5 }
  },
  // Eyelid scale multiplied after automatic blink (ParamEyeLOpen/ROpen range is 0..1.5).
  eyelid: {
    paramIds: ['ParamEyeLOpen', 'ParamEyeROpen'],
    closeBy: { 'eye-squint': 0.4 },
    openBy: { 'shock-eyes': 0.45 },
    baseCloseBy: {
      confused: 0.08,
      teasing: 0.38,
      pouting: 0.15,
      jealous: 0.28,
      suspicious: 0.45,
      annoyed: 0.22,
      angry: 0.32,
      worried: 0.15,
      sad: 0.2
    },
    baseOpenBy: {
      excited: 0.12,
      surprised: 0.45,
      terrified: 0.5
    },
    maxScale: 1.5
  },
  // Idle mouth opening applied when speech lip-sync is silent.
  mouthOpen: {
    base: {
      happy: 0.16,
      excited: 0.58,
      worried: 0.24,
      angry: 0.2,
      surprised: 0.38
    }
  },
  // Eye symbols, one at a time. key3 spiral, key4 heart, key5 > <, key6 flat deadpan stare (menu label
  // "Deadpan"). Their Exp3 files set 1.0 with Add blend and zero the other three; the blender
  // relaxes the others to 0 here.
  eyes: {
    'spiral-eyes': { key3: 1 },
    'heart-eyes': { key4: 1 },
    'squeeze-eyes': { key5: 1 },
    'deadpan-eyes': { key6: 1 }
  },
  credits: 'DeepSeek-chan: illustration & PSD by Kamiya Ryoko, Live2D rigging by 霓虹猫_NeonNeko'
};

/** Persona fields are intentionally empty for now; the AI service falls back to a generic prompt. */
export const DEEPSEEK_CHAN_METADATA = {
  id: 'deepseek-chan',
  name: 'DeepSeek-chan',
  tagline: '',
  greeting: '',
  avatarUrl: '/viera-avatar.png',
  voice: { pitch: 1, rate: 1, lang: 'en-US' },
  category: 'Original' as const
};
