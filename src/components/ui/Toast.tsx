import React, { useEffect } from 'react';
import { AlertCircle, CheckCircle, Info, AlertTriangle, X } from 'lucide-react';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastMessage {
  id: string;
  type: 'info' | 'success' | 'warning' | 'error';
  title?: string;
  message: string;
  action?: ToastAction;
  actions?: ToastAction[];
  durationMs?: number;
}

interface ToastContainerProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export const ToastContainer: React.FC<ToastContainerProps> = ({ toasts, onDismiss }) => {
  return (
    <div className="toast-viewport" aria-live="polite" aria-label="Notifications">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
};

const ToastItem: React.FC<{ toast: ToastMessage; onDismiss: (id: string) => void }> = ({
  toast,
  onDismiss
}) => {
  const resolvedActions: ToastAction[] =
    toast.actions && toast.actions.length > 0
      ? toast.actions
      : toast.action
        ? [toast.action]
        : [];
  const hasActions = resolvedActions.length > 0;
  const durationMs = toast.durationMs ?? (hasActions ? 7000 : 4500);

  useEffect(() => {
    const timer = setTimeout(() => {
      onDismiss(toast.id);
    }, durationMs);
    return () => clearTimeout(timer);
  }, [toast.id, durationMs, onDismiss]);

  const renderIcon = () => {
    switch (toast.type) {
      case 'success':
        return <CheckCircle size={18} className="toast-icon success" />;
      case 'error':
        return <AlertCircle size={18} className="toast-icon error" />;
      case 'warning':
        return <AlertTriangle size={18} className="toast-icon warning" />;
      default:
        return <Info size={18} className="toast-icon info" />;
    }
  };

  const handleActionClick = (action: ToastAction) => {
    action.onClick();
    onDismiss(toast.id);
  };

  return (
    <div className={`toast-card glass-panel fade-in toast-${toast.type}`} role="status">
      <div className="toast-content-row">
        {renderIcon()}
        <div className="toast-text-col">
          {toast.title && <h5 className="toast-title">{toast.title}</h5>}
          <p className="toast-body">{toast.message}</p>
          {resolvedActions.length > 1 && (
            <div
              className="toast-actions"
              style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px', flexWrap: 'wrap' }}
            >
              {resolvedActions.map((action, index) => (
                <button
                  key={`${action.label}-${index}`}
                  type="button"
                  className="toast-action-btn"
                  onClick={() => handleActionClick(action)}
                >
                  {action.label}
                </button>
              ))}
            </div>
          )}
        </div>
        {resolvedActions.length === 1 && (
          <button
            type="button"
            className="toast-action-btn"
            onClick={() => handleActionClick(resolvedActions[0])}
          >
            {resolvedActions[0].label}
          </button>
        )}
        <button
          type="button"
          className="toast-dismiss-btn"
          onClick={() => onDismiss(toast.id)}
          aria-label="Dismiss notification"
        >
          <X size={15} />
        </button>
      </div>
    </div>
  );
};
