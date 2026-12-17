import React, {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement
} from 'react';
import { createPortal } from 'react-dom';
import {
  computeTooltipPosition,
  type TooltipPlacement,
  type TooltipPosition
} from './tooltipPosition';
import './Tooltip.css';

interface TooltipProps {
  label?: string;
  placement?: TooltipPlacement;
  delayMs?: number;
  className?: string;
  disabled?: boolean;
  children: ReactElement<{ 'aria-describedby'?: string }>;
}

/**
 * Floating glassmorphic tooltip replacing browser-native HTML title tooltips.
 * Supports pointer hover, keyboard focus-visible, Escape dismissal, and viewport clamping.
 */
export const Tooltip: React.FC<TooltipProps> = ({
  label,
  placement = 'bottom',
  delayMs = 180,
  className,
  disabled = false,
  children
}) => {
  const trimmedLabel = label?.trim() ?? '';
  const isEnabled = !disabled && trimmedLabel.length > 0;

  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState<TooltipPosition | null>(null);

  const triggerRef = useRef<HTMLSpanElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const tooltipId = useId();

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearTimer();
  }, [clearTimer]);

  useEffect(() => {
    if (!isEnabled) {
      clearTimer();
      setIsOpen(false);
    }
  }, [isEnabled, clearTimer]);

  const visible = isOpen && isEnabled;

  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        clearTimer();
        setIsOpen(false);
      }
    };
    const handleDismiss = () => {
      clearTimer();
      setIsOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleDismiss, true);
    window.addEventListener('resize', handleDismiss);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleDismiss, true);
      window.removeEventListener('resize', handleDismiss);
    };
  }, [visible, clearTimer]);

  useLayoutEffect(() => {
    if (!visible) {
      setPosition(null);
      return;
    }
    const triggerEl = triggerRef.current;
    const tipEl = tooltipRef.current;
    if (!triggerEl || !tipEl) return;

    const triggerRect = triggerEl.getBoundingClientRect();
    const tipRect = tipEl.getBoundingClientRect();
    setPosition(
      computeTooltipPosition(
        triggerRect,
        { width: tipRect.width, height: tipRect.height },
        { width: window.innerWidth, height: window.innerHeight },
        placement
      )
    );
  }, [visible, trimmedLabel, placement]);

  const handlePointerEnter = (event: React.PointerEvent<HTMLSpanElement>) => {
    if (!isEnabled || event.pointerType === 'touch') return;
    clearTimer();
    if (delayMs <= 0) {
      setIsOpen(true);
      return;
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setIsOpen(true);
    }, delayMs);
  };

  const handleClose = () => {
    clearTimer();
    setIsOpen(false);
  };

  const handleFocus = (event: React.FocusEvent<HTMLSpanElement>) => {
    if (!isEnabled) return;
    if (event.target instanceof HTMLElement) {
      let isFocusVisible = false;
      try {
        isFocusVisible = event.target.matches(':focus-visible');
      } catch {
        isFocusVisible = false;
      }
      if (isFocusVisible) {
        clearTimer();
        setIsOpen(true);
      }
    }
  };

  let triggerChild = children;
  if (visible && isValidElement(children)) {
    const existingDescribedBy = children.props['aria-describedby'];
    const describedBy = existingDescribedBy
      ? `${existingDescribedBy} ${tooltipId}`
      : tooltipId;
    triggerChild = cloneElement(children, { 'aria-describedby': describedBy });
  }

  const wrapperClassName = [
    'tooltip-trigger',
    isEnabled ? 'tooltip-trigger--active' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ');

  const resolvedPlacement = position?.placement ?? placement;
  const tooltipClassName = [
    'viera-tooltip',
    position ? 'is-positioned' : '',
    `is-${resolvedPlacement}`
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <span
        ref={triggerRef}
        className={wrapperClassName}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handleClose}
        onPointerDown={handleClose}
        onFocus={handleFocus}
        onBlur={handleClose}
      >
        {triggerChild}
      </span>
      {visible && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={tooltipRef}
              id={tooltipId}
              role="tooltip"
              className={tooltipClassName}
              style={
                position
                  ? { top: `${position.top}px`, left: `${position.left}px` }
                  : { top: '0px', left: '0px' }
              }
            >
              {trimmedLabel}
            </div>,
            document.body
          )
        : null}
    </>
  );
};
