import { describe, expect, it } from 'vitest';
import { computeTooltipPosition } from '../src/components/ui/tooltipPosition';

describe('computeTooltipPosition', () => {
  const viewport = { width: 1280, height: 720 };

  it('centers below the trigger when preferred placement is bottom and space is available', () => {
    const trigger = { top: 20, bottom: 66, left: 600, right: 646, width: 46, height: 46 };
    const tooltip = { width: 90, height: 30 };

    const pos = computeTooltipPosition(trigger, tooltip, viewport, 'bottom');

    expect(pos).toEqual({
      top: 74,
      left: 578,
      placement: 'bottom'
    });
  });

  it('centers above the trigger when preferred placement is top and space is available', () => {
    const trigger = { top: 640, bottom: 680, left: 600, right: 640, width: 40, height: 40 };
    const tooltip = { width: 100, height: 28 };

    const pos = computeTooltipPosition(trigger, tooltip, viewport, 'top');

    expect(pos).toEqual({
      top: 604,
      left: 570,
      placement: 'top'
    });
  });

  it('clamps horizontally to left viewport padding when near the left edge', () => {
    const trigger = { top: 20, bottom: 60, left: 4, right: 44, width: 40, height: 40 };
    const tooltip = { width: 140, height: 30 };

    const pos = computeTooltipPosition(trigger, tooltip, viewport, 'bottom');

    expect(pos.left).toBe(10);
    expect(pos.placement).toBe('bottom');
  });

  it('clamps horizontally to right viewport padding when near the right edge', () => {
    const trigger = { top: 20, bottom: 66, left: 1210, right: 1256, width: 46, height: 46 };
    const tooltip = { width: 140, height: 30 };

    const pos = computeTooltipPosition(trigger, tooltip, viewport, 'bottom');

    expect(pos.left).toBe(1130);
    expect(pos.placement).toBe('bottom');
  });

  it('flips from bottom to top when near the bottom viewport edge', () => {
    const trigger = { top: 660, bottom: 700, left: 500, right: 540, width: 40, height: 40 };
    const tooltip = { width: 100, height: 30 };

    const pos = computeTooltipPosition(trigger, tooltip, viewport, 'bottom');

    expect(pos).toEqual({
      top: 622,
      left: 470,
      placement: 'top'
    });
  });

  it('flips from top to bottom when near the top viewport edge', () => {
    const trigger = { top: 12, bottom: 52, left: 500, right: 540, width: 40, height: 40 };
    const tooltip = { width: 100, height: 30 };

    const pos = computeTooltipPosition(trigger, tooltip, viewport, 'top');

    expect(pos).toEqual({
      top: 60,
      left: 470,
      placement: 'bottom'
    });
  });

  it('clamps vertically inside tiny viewports where neither side has full room', () => {
    const tinyViewport = { width: 200, height: 50 };
    const trigger = { top: 10, bottom: 40, left: 80, right: 120, width: 40, height: 30 };
    const tooltip = { width: 120, height: 30 };

    const pos = computeTooltipPosition(trigger, tooltip, tinyViewport, 'bottom');

    expect(pos.top).toBe(10);
    expect(pos.left).toBe(40);
  });

  it('returns rounded integer pixel coordinates', () => {
    const trigger = { top: 20.4, bottom: 66.4, left: 500.3, right: 546.3, width: 46, height: 46 };
    const tooltip = { width: 91, height: 29 };

    const pos = computeTooltipPosition(trigger, tooltip, viewport, 'bottom');

    expect(Number.isInteger(pos.top)).toBe(true);
    expect(Number.isInteger(pos.left)).toBe(true);
  });
});
