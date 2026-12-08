import { useState, useCallback } from 'react';
import type { ToastAction, ToastMessage } from '../components/ui/Toast';

export interface AddToastOptions {
  action?: ToastAction;
  actions?: ToastAction[];
  durationMs?: number;
}

/** Manages the transient toast queue shown in `ToastContainer`. */
export function useToasts() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const addToast = useCallback(
    (
      type: ToastMessage['type'],
      title: string,
      message: string,
      options?: AddToastOptions
    ) => {
      const newToast: ToastMessage = {
        id: Date.now().toString() + Math.random().toString(36).substring(2, 6),
        type,
        title,
        message,
        ...(options?.action ? { action: options.action } : {}),
        ...(options?.actions ? { actions: options.actions } : {}),
        ...(options?.durationMs !== undefined ? { durationMs: options.durationMs } : {})
      };
      setToasts((prev) => [...prev.slice(-3), newToast]);
    },
    []
  );

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return {
    toasts,
    addToast,
    removeToast
  };
}
