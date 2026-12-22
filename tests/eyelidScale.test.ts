import { describe, expect, it } from 'vitest';
import { resolveEyelidFactor, resolveEyelidScale, resolveMouthOpenTarget } from '../src/avatar/paramBlender';

describe('resolveEyelidScale', () => {
  const closeBy = { 'eye-squint': 0.4 };

  it('leaves the eyelids untouched without an active modifier', () => {
    expect(resolveEyelidScale({}, closeBy)).toBe(1);
    expect(resolveEyelidScale({ blush: 1 }, closeBy)).toBe(1);
  });

  it('closes the eyelids in proportion to the modifier weight', () => {
    expect(resolveEyelidScale({ 'eye-squint': 1 }, closeBy)).toBeCloseTo(0.6);
    expect(resolveEyelidScale({ 'eye-squint': 0.5 }, closeBy)).toBeCloseTo(0.8);
  });

  it('sums several modifiers and clamps to 0..1', () => {
    expect(resolveEyelidScale({ a: 1, b: 1 }, { a: 0.7, b: 0.7 })).toBe(0);
    expect(resolveEyelidScale({ a: 1 }, { a: -0.5 })).toBe(1);
  });
});

describe('resolveEyelidFactor', () => {
  const eyelid = {
    paramIds: ['ParamEyeLOpen', 'ParamEyeROpen'],
    closeBy: { 'eye-squint': 0.4 },
    openBy: { 'shock-eyes': 0.45 },
    baseCloseBy: { jealous: 0.25 },
    baseOpenBy: { surprised: 0.45 },
    maxScale: 1.5
  };

  it('returns 1 for neutral base without modifiers', () => {
    expect(resolveEyelidFactor('relaxed', 1, {}, eyelid)).toBe(1);
  });

  it('applies base closure and opening scaled by baseWeight', () => {
    expect(resolveEyelidFactor('jealous', 1, {}, eyelid)).toBeCloseTo(0.75);
    expect(resolveEyelidFactor('jealous', 0.5, {}, eyelid)).toBeCloseTo(0.875);
    expect(resolveEyelidFactor('surprised', 1, {}, eyelid)).toBeCloseTo(1.45);
    expect(resolveEyelidFactor('surprised', 0.5, {}, eyelid)).toBeCloseTo(1.225);
  });

  it('combines base and modifier deltas multiplicatively for closure and clamps to 0..maxScale', () => {
    expect(resolveEyelidFactor('surprised', 1, { 'shock-eyes': 1 }, eyelid)).toBe(1.5);
    expect(resolveEyelidFactor('jealous', 1, { 'eye-squint': 1 }, eyelid)).toBeCloseTo(0.45);
    expect(resolveEyelidFactor('surprised', 1, { 'eye-squint': 1 }, eyelid)).toBeCloseTo(1.05);
  });
});

describe('resolveMouthOpenTarget', () => {
  const mouthOpen = {
    base: { happy: 0.16, surprised: 0.38 },
    modifiers: { gasp: 0.3 }
  };

  it('returns 0 when mouthOpen config is omitted', () => {
    expect(resolveMouthOpenTarget('surprised', 1, {}, undefined)).toBe(0);
  });

  it('scales base openness by baseWeight, adds modifiers, and clamps to 0..1', () => {
    expect(resolveMouthOpenTarget('relaxed', 1, {}, mouthOpen)).toBe(0);
    expect(resolveMouthOpenTarget('surprised', 0.5, {}, mouthOpen)).toBeCloseTo(0.19);
    expect(resolveMouthOpenTarget('surprised', 1, { gasp: 1 }, mouthOpen)).toBeCloseTo(0.68);
    expect(resolveMouthOpenTarget('surprised', 1, { gasp: 3 }, mouthOpen)).toBe(1);
  });
});
