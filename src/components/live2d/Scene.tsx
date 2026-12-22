import React, { useEffect, useRef } from 'react';
import * as PIXI from 'pixi.js';
import { Live2DModel } from 'pixi-live2d-display-lipsyncpatch/cubism4';
import type { Persona } from '../../types';
import { getCharacterPackage } from '../../characters/registry';
import type { CharacterPackage } from '../../characters/types';
import { ttsService } from '../../services/ttsService';
import { LipSyncSolver, SILENT_VISEMES, resolveLipSyncSource } from '../../services/tts/lipSyncSolver';
import { DEFAULT_EMOTION_ID, parseExpressionSpec } from '../../data/emotionRegistry';
import { setMaskRenderTextureCount } from '../../avatar/live2dMasks';
import { patchCubismPhysics } from '../../avatar/live2dPhysicsPatch';
import { patchCubismRenderer } from '../../avatar/live2dRendererPatch';
import { BreathingCycle } from '../../avatar/breathing';
import { resolveRenderQuality } from '../../avatar/renderQuality';
import { IdleSway } from '../../avatar/idleSway';
import { ChestJiggle, RIBBON_JIGGLE, SKIRT_JIGGLE } from '../../avatar/chestJiggle';
import { ArmMotion } from '../../avatar/armMotion';
import { HipMotion } from '../../avatar/hipMotion';
import { SaccadeGenerator } from '../../avatar/saccade';
import { ParamBlender, resolveEyelidFactor, resolveExpressionTargets, resolveMouthOpenTarget, smoothFactor } from '../../avatar/paramBlender';
import { createDeepSeekRig } from '../../avatar/rig/createDeepSeekRig';
import { createParamAccessors } from '../../avatar/rig/math';
import type { CoreModelLike, Live2DModelLike } from '../../avatar/rig/types';

// pixi-live2d-display reads window.PIXI.Ticker to auto-update models.
(window as unknown as { PIXI: typeof PIXI }).PIXI = PIXI;
Live2DModel.registerTicker(PIXI.Ticker);

const MAX_HEAD_ANGLE = 30;
// Pointer tracking is led by the eyes and head; the body follows only a little so the
// shoulders and arms are not dragged along.
const MAX_BODY_ANGLE = 5;
// Head lifts slightly (degrees) while inhaling
const BREATH_HEAD_NOD = 1.5;
// Idle sway / saccade strength while replying (the character stays calmer)
const REPLY_SWAY_AMOUNT = 0.5;
const REPLY_SACCADE_AMOUNT = 0.4;

// Serialize Live2D model loads across mounts/remounts (including React StrictMode double-invoke)
// so two .moc3 allocations never overlap in the shared Cubism Core WASM memory and detach cached
// parameter Float32Array views.
let modelLoadChain: Promise<void> = Promise.resolve();

interface SceneProps {
  currentPersona: CharacterPackage | Persona;
  currentEmotion: string;
  /** True while the LLM is generating or the reply is being spoken; eyes lock on the viewer */
  isReplying?: boolean;
}

/** Live2D viewport: loads the character's model and drives gaze, breathing, emotion and lip-sync. */
export const Scene: React.FC<SceneProps> = React.memo(({
  currentPersona,
  currentEmotion,
  isReplying = false
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  // Refs so state changes do not reload the model
  const emotionRef = useRef(parseExpressionSpec(currentEmotion));
  const replyingRef = useRef(isReplying);
  useEffect(() => { emotionRef.current = parseExpressionSpec(currentEmotion); }, [currentEmotion]);
  useEffect(() => { replyingRef.current = isReplying; }, [isReplying]);

  const personaId = currentPersona.id;

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    const config = getCharacterPackage(personaId).model;
    let disposed = false;
    let cleanup: (() => void) | null = null;

    modelLoadChain = modelLoadChain
      .then(async () => {
        if (disposed) return;

        const quality = resolveRenderQuality(window.devicePixelRatio);
        const app = new PIXI.Application({
          resizeTo: host,
          backgroundAlpha: 0,
          antialias: quality.antialias,
          autoDensity: true,
          resolution: quality.resolution
        });
        // Cap deltaMS to 50ms so GC pauses or background resumes never trigger a physics catch-up spike.
        app.ticker.minFPS = 20;
        host.appendChild(app.view as HTMLCanvasElement);

        let model: Live2DModel;
        try {
          model = await Live2DModel.from(config.modelUrl, {
            autoHitTest: false,
            autoFocus: false,
            ticker: app.ticker
          });
        } catch (err: unknown) {
          app.destroy(true, { children: true, texture: true, baseTexture: true });
          console.error('Failed to load Live2D model:', err);
          return;
        }

        if (disposed) {
          model.destroy({ children: true, texture: true, baseTexture: true });
          app.destroy(true, { children: true, texture: true, baseTexture: true });
          return;
        }

        const internal = model.internalModel;
        // The plugin's typings do not expose the EventEmitter methods of InternalModel.
        const events = internal as unknown as {
          on(event: 'beforeModelUpdate' | 'afterMotionUpdate', fn: () => void): void;
          off(event: 'beforeModelUpdate' | 'afterMotionUpdate', fn: () => void): void;
        };
        const core = internal.coreModel as unknown as CoreModelLike;
        const paramAccess = createParamAccessors(core);

        const setParam = (id: string | undefined, value: number): void => {
          if (!id) return;
          paramAccess.setParam(id, value);
        };

        // Adds `delta` to the value physics/motion already set this frame (clamped to the range).
        const addParam = (id: string, delta: number): void => {
          paramAccess.addParam(id, delta);
        };

        setMaskRenderTextureCount(internal, config.maskRenderTextures ?? 1);
        patchCubismPhysics(internal);
        patchCubismRenderer(model);

        const rig = config.interactiveRig === 'deepseek-chan'
          ? createDeepSeekRig(model as unknown as Live2DModelLike, app)
          : null;

        const pointer = { targetX: 0, targetY: 0, x: 0, y: 0 };
        const onPointerMove = (e: PointerEvent): void => {
          const rect = host.getBoundingClientRect();
          const cx = rect.left + rect.width * config.anchor[0];
          const cy = rect.top + rect.height * config.anchor[1];
          pointer.targetX = Math.max(-1, Math.min(1, (e.clientX - cx) / (rect.width / 2)));
          pointer.targetY = Math.max(-1, Math.min(1, -(e.clientY - cy) / (rect.height / 2)));
        };
        if (!rig) {
          window.addEventListener('pointermove', onPointerMove);
        }

        const blender = new ParamBlender();
        const breathing = new BreathingCycle();
        const lipSync = new LipSyncSolver();
        // Generic procedural fallback controllers (allocated only for characters without an interactiveRig).
        const fallback = rig ? null : {
          sway: new IdleSway(),
          chestJiggle: new ChestJiggle(),
          ribbonJiggle: new ChestJiggle(RIBBON_JIGGLE),
          skirtJiggle: new ChestJiggle(SKIRT_JIGGLE),
          hipMotion: new HipMotion(),
          armMotion: new ArmMotion(),
          saccade: new SaccadeGenerator(),
        };
        let elapsed = 0;
        let eyelidScale = 1;
        let mouthOpenOffset = 0;
        const allModifiers = { ...config.modifiers, ...config.eyes };
        let lastSpec: ReturnType<typeof parseExpressionSpec> | null = null;
        let cachedTargets: Record<string, number> = {};
        let cachedEyelidTarget = 1;
        let cachedMouthOpenTarget = 0;

        // Physics reads ParamBreath and PositionX/Y/Z, and runs before `beforeModelUpdate`.
        // Update them right after motion update so hair, skirt, ribbons, ears, and tail react naturally.
        let breath = breathing.step(0, 0);
        const onAfterMotionUpdate = (): void => {
          const delta = Math.min(app.ticker.deltaMS / 1000, 0.1);
          elapsed += delta;
          breath = breathing.step(delta, elapsed);
          setParam(config.params.breath, breath.level);
          if (rig) {
            rig.stepPrePhysics(Math.min(delta, 1 / 30), {
              spec: emotionRef.current,
              isReplying: replyingRef.current,
              breath
            });
          }
        };

        // Runs right before the core model is updated, so these values win over motions.
        const onBeforeModelUpdate = (): void => {
          const delta = Math.min(app.ticker.deltaMS / 1000, 0.1);
          const p = config.params;
          const replying = replyingRef.current;
          const spec = emotionRef.current;

          if (spec !== lastSpec) {
            lastSpec = spec;
            const baseId = spec.base ?? DEFAULT_EMOTION_ID;
            const weights = spec.eye ? { ...spec.modifiers, [spec.eye.id]: spec.eye.weight } : spec.modifiers;
            cachedTargets = resolveExpressionTargets(config.emotions, allModifiers, baseId, weights, DEFAULT_EMOTION_ID, spec.baseWeight);
            cachedEyelidTarget = config.eyelid ? resolveEyelidFactor(baseId, spec.baseWeight, weights, config.eyelid) : 1;
            cachedMouthOpenTarget = resolveMouthOpenTarget(baseId, spec.baseWeight, weights, config.mouthOpen);
          }
          blender.step(cachedTargets, delta).forEach((value, id) => setParam(id, value));

          // Lower the eyelids by multiplying the value the automatic blink already wrote this
          // frame, so blinking keeps working (the blender cannot do this, see CharacterModelConfig).
          const eyelid = config.eyelid;
          if (eyelid) {
            eyelidScale += (cachedEyelidTarget - eyelidScale) * smoothFactor(7, delta);
            eyelid.paramIds.forEach((id) => {
              if (paramAccess.hasParam(id)) setParam(id, paramAccess.getParam(id) * eyelidScale);
            });
          }

          const source = resolveLipSyncSource({
            isWebAudioPlaying: ttsService.isWebAudioPlaying(),
            isWebSpeechSpeaking: ttsService.isWebSpeechSpeaking()
          });
          const visemes = source === 'audio' ? ttsService.getVisemeWeights() : SILENT_VISEMES;
          const frame = lipSync.step(source, visemes, delta, elapsed);
          const mouthOpenGoal = source === 'none' ? cachedMouthOpenTarget : 0;
          mouthOpenOffset += (mouthOpenGoal - mouthOpenOffset) * smoothFactor(7, delta);
          setParam(p.mouthOpen, Math.max(frame.openness, mouthOpenOffset));
          if (p.visemes) {
            setParam(p.visemes.a, frame.a);
            setParam(p.visemes.i, frame.i);
            setParam(p.visemes.u, frame.u);
            setParam(p.visemes.e, frame.e);
            setParam(p.visemes.o, frame.o);
          }

          if (rig) {
            rig.stepPostPhysics(Math.min(delta, 1 / 30), {
              spec,
              isReplying: replying,
              speechLevel: frame.openness,
              breath
            });
            return;
          }

          if (!fallback) return;

          // Generic fallback for characters without a dedicated interactive rig.
          const follow = smoothFactor(4, delta);
          pointer.x += (pointer.targetX - pointer.x) * follow;
          pointer.y += (pointer.targetY - pointer.y) * follow;

          const swayFrame = fallback.sway.step(delta, elapsed, pointer.x, replying ? REPLY_SWAY_AMOUNT : 1);
          const eyeJitter = fallback.saccade.step(delta, replying ? REPLY_SACCADE_AMOUNT : 1);

          setParam(p.angleX, pointer.x * MAX_HEAD_ANGLE + swayFrame.headYaw);
          setParam(p.angleY, pointer.y * MAX_HEAD_ANGLE + (breath.head - 0.5) * BREATH_HEAD_NOD);
          setParam(p.angleZ, swayFrame.headRoll);
          setParam(p.bodyAngleX, pointer.x * MAX_BODY_ANGLE + swayFrame.bodyX);
          setParam(p.bodyAngleZ, swayFrame.bodyZ);
          setParam(p.eyeBallX, pointer.x + eyeJitter.x);
          setParam(p.eyeBallY, pointer.y + eyeJitter.y);
          p.breathTargets?.forEach((t) => addParam(t.id, t.amount * breath[t.channel === 'chest' ? 'level' : t.channel]));

          const jiggle = fallback.chestJiggle.step(
            delta,
            pointer.x * MAX_BODY_ANGLE + swayFrame.bodyX,
            breath.level
          );
          p.jiggleTargets?.forEach((t) => addParam(t.id, t.amount * jiggle[t.axis]));

          // Ribbons trail the head and body, and lift slightly with the breath.
          const ribbon = fallback.ribbonJiggle.step(
            delta,
            pointer.x * (MAX_HEAD_ANGLE + MAX_BODY_ANGLE) + swayFrame.headYaw + swayFrame.bodyX,
            pointer.y * MAX_HEAD_ANGLE + breath.level,
            replying ? REPLY_SWAY_AMOUNT : 1
          );
          p.ribbonTargets?.forEach((t) => {
            const index = core.getParameterIndex(t.id);
            if (index < 0) return;
            const halfRange = t.relative ? (core.getParameterMaximumValue(index) - core.getParameterMinimumValue(index)) / 2 : 1;
            addParam(t.id, t.amount * halfRange * ribbon[t.axis]);
          });

          // Skirt trails the body lean and sway, and lifts slightly with the breath.
          const skirt = fallback.skirtJiggle.step(
            delta,
            pointer.x * MAX_BODY_ANGLE + swayFrame.bodyX - swayFrame.bodyZ,
            breath.level
          );
          p.skirtTargets?.forEach((t) => {
            const index = core.getParameterIndex(t.id);
            if (index < 0) return;
            const halfRange = t.relative ? (core.getParameterMaximumValue(index) - core.getParameterMinimumValue(index)) / 2 : 1;
            addParam(t.id, t.amount * halfRange * skirt[t.axis]);
          });

          // Hips shift weight slowly and rise a little with the breath.
          const hips = fallback.hipMotion.step(delta, elapsed, breath.level, replying ? REPLY_SWAY_AMOUNT : 1);
          p.hipTargets?.forEach((t) => {
            const index = core.getParameterIndex(t.id);
            if (index < 0) return;
            const halfRange = (core.getParameterMaximumValue(index) - core.getParameterMinimumValue(index)) / 2;
            addParam(t.id, t.amount * halfRange * hips[t.channel]);
          });

          // Arms sway on their own, gesture while speech is audible, and swing when the body follows the pointer.
          const arms = fallback.armMotion.step(delta, elapsed, frame.openness, 1, pointer.x * MAX_BODY_ANGLE + swayFrame.bodyX, pointer.y);
          p.armTargets?.forEach((t) => {
            const index = core.getParameterIndex(t.id);
            if (index < 0) return;
            const halfRange = (core.getParameterMaximumValue(index) - core.getParameterMinimumValue(index)) / 2;
            addParam(t.id, t.amount * halfRange * arms[t.side][t.channel]);
          });
        };
        events.on('afterMotionUpdate', onAfterMotionUpdate);
        events.on('beforeModelUpdate', onBeforeModelUpdate);

        model.anchor.set(0.5, 0.5);
        if (!model.deltaTime) {
          model.update(app.ticker.deltaMS);
        }
        app.stage.addChild(model);

        const layout = (): void => {
          const width = host.clientWidth;
          const height = host.clientHeight;
          const s = (height * config.scale) / internal.originalHeight;
          model.scale.set(s);
          model.position.set(width * config.anchor[0], height * config.anchor[1]);
          app.resize();
        };
        layout();
        const resizeObserver = new ResizeObserver(layout);
        resizeObserver.observe(host);

        cleanup = () => {
          events.off('afterMotionUpdate', onAfterMotionUpdate);
          events.off('beforeModelUpdate', onBeforeModelUpdate);
          rig?.dispose();
          if (!rig) {
            window.removeEventListener('pointermove', onPointerMove);
          }
          resizeObserver.disconnect();
          app.destroy(true, { children: true, texture: true, baseTexture: true });
        };
      })
      .catch((err: unknown) => {
        console.error('Failed to load Live2D model:', err);
      });

    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [personaId]);

  return (
    <div className="scene-container">
      <div ref={containerRef} className="live2d-canvas-container" />
    </div>
  );
});
