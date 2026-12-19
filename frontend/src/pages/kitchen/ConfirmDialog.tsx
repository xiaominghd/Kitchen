import { useRef } from 'react';
import type { ConfirmOptions } from './types';
import { trapTabKey, useDialogMount, useEscapeKey } from './hooks';

export interface ConfirmDialogProps extends ConfirmOptions {
  onResult: (ok: boolean) => void;
}

/**
 * 通用确认框：取消订单、清空历史、删除菜品/分类、AI 覆盖确认共用。
 * 与旧后厨页一样，默认焦点落在「再想想」上，避免误触危险操作。
 */
export function ConfirmDialog({
  title,
  text,
  okText = '确定',
  cancelText = '再想想',
  danger = true,
  onResult
}: ConfirmDialogProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useDialogMount(dialogRef, cancelRef);
  useEscapeKey(
    true,
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      onResult(false);
    },
    true
  );

  return (
    <div
      className="k-overlay k-overlay-top"
      ref={overlayRef}
      onMouseDown={(event) => {
        if (event.target === overlayRef.current) onResult(false);
      }}
    >
      <div
        className="k-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="k-confirm-title"
        aria-describedby="k-confirm-text"
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={(event) => trapTabKey(event, dialogRef.current)}
        data-testid="confirm-dialog"
      >
        <div className="k-confirm-icon" aria-hidden="true">
          !
        </div>
        <h2 id="k-confirm-title" data-testid="confirm-title">
          {title}
        </h2>
        <p id="k-confirm-text" data-testid="confirm-text">
          {text}
        </p>
        <div className="k-confirm-actions">
          <button
            className="k-btn k-btn-ghost"
            type="button"
            ref={cancelRef}
            onClick={() => onResult(false)}
            data-action="confirm-cancel"
            data-testid="confirm-cancel"
          >
            {cancelText}
          </button>
          <button
            className={danger ? 'k-btn k-btn-danger' : 'k-btn k-btn-primary'}
            type="button"
            onClick={() => onResult(true)}
            data-action="confirm-ok"
            data-testid="confirm-ok"
          >
            {okText}
          </button>
        </div>
      </div>
    </div>
  );
}
