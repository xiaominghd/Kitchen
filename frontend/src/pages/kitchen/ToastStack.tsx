import type { ToastItem } from './types';
import { Icon } from './icons';

export function ToastStack({ toasts }: { toasts: ToastItem[] }) {
  return (
    <div
      className="k-toast-stack"
      role="status"
      aria-live="polite"
      aria-atomic="false"
      data-testid="toast-stack"
    >
      {toasts.map((toast) => (
        <div key={toast.id} className={`k-toast k-toast-${toast.type}`} data-testid="toast">
          <Icon name={toast.type === 'success' ? 'check' : 'info'} />
          <span>{toast.message}</span>
        </div>
      ))}
    </div>
  );
}
