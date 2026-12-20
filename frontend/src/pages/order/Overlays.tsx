import {
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import type { CSSProperties } from 'react';
import type { Order } from '../../types';
import { hasMealRecord } from '../../lib/orderRecord';
import {
  CELEBRATE_COLORS,
  timeWord
} from './utils';
import { Icon } from './Icons';
import { useModalLayer } from './useModalLayer';

/* -------------------------------------------------------------------------- */
/* Toast                                                                       */
/* -------------------------------------------------------------------------- */

export type ToastTone = 'info' | 'success' | 'heart';

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  duration: number;
}

function ToastRow({
  toast,
  onDismiss
}: {
  toast: ToastItem;
  onDismiss: (id: number) => void;
}) {
  const [leaving, setLeaving] = useState(false);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    const duration = Math.max(2800, Number(toast.duration) || 3200);
    const leaveTimer = window.setTimeout(
      () => setLeaving(true),
      Math.max(0, duration - 260)
    );
    const removeTimer = window.setTimeout(
      () => dismissRef.current(toast.id),
      duration
    );
    return () => {
      window.clearTimeout(leaveTimer);
      window.clearTimeout(removeTimer);
    };
  }, [toast.id, toast.duration]);

  const iconName =
    toast.tone === 'success'
      ? 'check'
      : toast.tone === 'heart'
        ? 'heart'
        : 'sparkles';

  return (
    <div
      className={`toast toast-${toast.tone}${
        leaving ? ' is-leaving' : ''
      }`}
      data-testid="toast"
      data-tone={toast.tone}
    >
      <Icon name={iconName} />
      <span>{toast.message}</span>
    </div>
  );
}

export function ToastStack({
  toasts,
  onDismiss
}: {
  toasts: ReadonlyArray<ToastItem>;
  onDismiss: (id: number) => void;
}) {
  return (
    <div
      className="toast-stack"
      id="toastStack"
      role="status"
      aria-live="polite"
      aria-atomic="false"
      data-testid="toast-stack"
    >
      {toasts.map((toast) => (
        <ToastRow key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Confirm                                                                     */
/* -------------------------------------------------------------------------- */

export interface ConfirmRequest {
  title: string;
  text: string;
  okText?: string;
  cancelText?: string;
  danger?: boolean;
  onOk?: () => void | Promise<void>;
  /** 触发按钮已被移除时，关闭后回到这里。 */
  fallbackFocusSelector?: string;
}

export function ConfirmDialog({
  request,
  onClose
}: {
  request: ConfirmRequest;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useModalLayer({
    active: true,
    panelRef,
    onEscape: () => {
      if (!busyRef.current && !inFlightRef.current) onCloseRef.current();
    },
    initialFocusSelector: '[data-testid="confirm-cancel-button"]',
    fallbackFocusSelector: request.fallbackFocusSelector
  });

  const handleConfirm = () => {
    if (busy || inFlightRef.current) return;
    if (!request.onOk) {
      onCloseRef.current();
      return;
    }

    inFlightRef.current = true;
    let result: void | Promise<void>;
    try {
      result = request.onOk();
    } catch {
      inFlightRef.current = false;
      onCloseRef.current();
      return;
    }

    if (
      result &&
      typeof (result as Promise<void>).then === 'function'
    ) {
      setBusy(true);
      Promise.resolve(result)
        .catch(() => undefined)
        .then(() => {
          inFlightRef.current = false;
          if (!mountedRef.current) return;
          setBusy(false);
          onCloseRef.current();
        });
      return;
    }

    inFlightRef.current = false;
    onCloseRef.current();
  };

  return (
    <div className="modal-layer">
      <div
        className="layer-backdrop"
        aria-hidden="true"
        onClick={() => {
          if (!busy && !inFlightRef.current) onCloseRef.current();
        }}
      />
      <div
        className="confirm-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirmTitle"
        aria-describedby="confirmText"
        aria-busy={busy}
        tabIndex={-1}
        ref={panelRef}
        data-testid="confirm-dialog"
      >
        <div className="confirm-heart" aria-hidden="true">
          ♡
        </div>
        <h2 id="confirmTitle">{request.title}</h2>
        <p id="confirmText">{request.text}</p>
        <div className="confirm-actions">
          <button
            className="btn btn-quiet"
            type="button"
            id="confirmCancel"
            disabled={busy}
            onClick={() => {
              if (!inFlightRef.current) onCloseRef.current();
            }}
            data-testid="confirm-cancel-button"
          >
            {request.cancelText || '再想想'}
          </button>
          <button
            className={`btn btn-primary${request.danger ? ' is-danger' : ''}`}
            type="button"
            id="confirmOk"
            disabled={busy}
            onClick={handleConfirm}
            data-testid="confirm-ok-button"
          >
            {busy ? '处理中…' : request.okText || '确定'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Celebration                                                                 */
/* -------------------------------------------------------------------------- */

interface ConfettiPiece {
  key: number;
  style: CSSProperties;
}

export function Celebration({
  order,
  onDismiss,
  onRecord
}: {
  order: Order;
  onDismiss: () => void;
  onRecord?: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useModalLayer({
    active: true,
    panelRef,
    onEscape: onDismiss,
    initialFocusSelector: '[data-testid="celebration-dismiss-button"]',
    fallbackFocusSelector: '#menuTitle'
  });

  useEffect(() => {
    const timer = window.setTimeout(() => {
      dismissRef.current();
    }, 12000);
    return () => window.clearTimeout(timer);
  }, [order.id]);

  const pieces = useMemo<ConfettiPiece[]>(
    () =>
      Array.from({ length: 26 }, (_, index) => {
        const color =
          CELEBRATE_COLORS[
            Math.floor(Math.random() * CELEBRATE_COLORS.length)
          ];
        const style = {
          '--x': `${(Math.random() * 100).toFixed(1)}%`,
          '--color': color,
          '--rot': `${(Math.random() * 140 - 70).toFixed(0)}deg`,
          '--duration': `${(2.1 + Math.random() * 1.6).toFixed(2)}s`,
          '--delay': `${(Math.random() * 0.5).toFixed(2)}s`,
          '--drift': `${(Math.random() * 120 - 60).toFixed(0)}px`
        } as CSSProperties;
        return { key: index, style };
      }),
    [order.id]
  );

  const items = Array.isArray(order.items) ? order.items : [];

  return (
    <div className="celebrate-layer" data-testid="celebration">
      <div
        className="layer-backdrop"
        aria-hidden="true"
        onClick={onDismiss}
      />
      {pieces.map((piece) => (
        <span
          className="confetti-piece"
          style={piece.style}
          key={piece.key}
          aria-hidden="true"
        />
      ))}
      <div
        className="celebrate-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="celebrateTitle"
        tabIndex={-1}
        ref={panelRef}
      >
        <div className="celebrate-mark" aria-hidden="true">
          🍽️
        </div>
        <h2 id="celebrateTitle">开饭啦！</h2>
        <p>{timeWord()}的饭桌准备好了，趁热吃。</p>
        <div className="celebrate-dishes">
          {items.map((item, index) => {
            const qty = Number(item.qty) || 1;
            return (
              <span
                className="celebrate-chip"
                key={`${item.id}-${index}`}
              >
                {item.emoji || '🍽️'} {item.name}
                {qty > 1 ? ` ×${qty}` : ''}
              </span>
            );
          })}
        </div>
        <div className="celebrate-actions">
          <button
            className="btn btn-primary"
            type="button"
            onClick={onDismiss}
            data-testid="celebration-dismiss-button"
          >
            来啦来啦
          </button>
          {onRecord ? (
            <button
              className="btn btn-soft"
              type="button"
              onClick={onRecord}
              data-testid="celebration-record-button"
            >
              <Icon name="camera" /> {hasMealRecord(order) ? '编辑记录' : '写用餐记录'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
