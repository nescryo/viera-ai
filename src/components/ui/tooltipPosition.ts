export type TooltipPlacement = 'top' | 'bottom';

export interface RectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface SizeLike {
  width: number;
  height: number;
}

export interface TooltipPosition {
  top: number;
  left: number;
  placement: TooltipPlacement;
}

export interface TooltipPositionOptions {
  gap?: number;
  padding?: number;
}

/**
 * Computes fixed viewport coordinates for a floating tooltip relative to its trigger element.
 * Flips between top and bottom when space is constrained and clamps within viewport edges.
 */
export function computeTooltipPosition(
  triggerRect: RectLike,
  tooltipSize: SizeLike,
  viewport: SizeLike,
  preferredPlacement: TooltipPlacement = 'bottom',
  options?: TooltipPositionOptions
): TooltipPosition {
  const gap = options?.gap ?? 8;
  const padding = options?.padding ?? 10;

  const bottomTop = triggerRect.bottom + gap;
  const topTop = triggerRect.top - gap - tooltipSize.height;

  const fitsBottom = bottomTop + tooltipSize.height + padding <= viewport.height;
  const fitsTop = topTop >= padding;

  let placement: TooltipPlacement;
  if (preferredPlacement === 'bottom') {
    placement = fitsBottom ? 'bottom' : fitsTop ? 'top' : 'bottom';
  } else {
    placement = fitsTop ? 'top' : fitsBottom ? 'bottom' : 'top';
  }

  const rawTop = placement === 'bottom' ? bottomTop : topTop;
  const maxTop = Math.max(padding, viewport.height - tooltipSize.height - padding);
  const top = Math.min(Math.max(rawTop, padding), maxTop);

  const centeredLeft = triggerRect.left + triggerRect.width / 2 - tooltipSize.width / 2;
  const maxLeft = Math.max(padding, viewport.width - tooltipSize.width - padding);
  const left = Math.min(Math.max(centeredLeft, padding), maxLeft);

  return {
    top: Math.round(top),
    left: Math.round(left),
    placement
  };
}
