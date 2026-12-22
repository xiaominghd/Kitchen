import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { registerNativeBack } from '../../lib/nativeBridge';
import type { ToastItem, ToastType } from './types';

/** 轻量 toast 队列：最多保留 3 条，错误提示停留更久。 */
export function useToasts(): {
  toasts: ToastItem[];
  pushToast: (message: string, type?: ToastType) => void;
} {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);
  const timersRef = useRef<number[]>([]);

  useEffect(
    () => () => {
      for (const timer of timersRef.current) window.clearTimeout(timer);
      timersRef.current = [];
    },
    []
  );

  const pushToast = useCallback((message: string, type: ToastType = 'info') => {
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    setToasts((current) => [...current, { id, message, type }].slice(-3));

    const timer = window.setTimeout(
      () => {
        setToasts((current) => current.filter((toast) => toast.id !== id));
        timersRef.current = timersRef.current.filter((item) => item !== timer);
      },
      type === 'error' ? 4600 : 3200
    );
    timersRef.current.push(timer);
  }, []);

  return { toasts, pushToast };
}

/**
 * 监听 Esc 关闭弹层。capture=true 用于更上层的确认框，
 * 这样它能在下层菜品表单之前捕获并吞掉同一个 Esc。
 */
export function useEscapeKey(
  active: boolean,
  handler: (event: KeyboardEvent) => void,
  capture = false
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!active) return undefined;
    const listener = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      handlerRef.current(event);
    };
    const unregisterNativeBack = registerNativeBack((event) => {
      handlerRef.current(event);
    });
    document.addEventListener('keydown', listener, capture);
    return () => {
      unregisterNativeBack();
      document.removeEventListener('keydown', listener, capture);
    };
  }, [active, capture]);
}

/**
 * 弹层挂载时把焦点移入、卸载时还给触发按钮。
 * 返回值不需要，调用方把 ref 传进来即可。
 */
export function useDialogMount<T extends HTMLElement>(
  containerRef: RefObject<T>,
  initialFocusRef?: RefObject<HTMLElement>
): void {
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const target = initialFocusRef?.current ?? containerRef.current;
    const raf = window.requestAnimationFrame(() => {
      try {
        target?.focus({ preventScroll: true });
      } catch {
        // 忽略无法聚焦的情况。
      }
    });

    return () => {
      window.cancelAnimationFrame(raf);
      if (opener && opener.isConnected) {
        try {
          opener.focus({ preventScroll: true });
        } catch {
          // 忽略无法恢复焦点的情况。
        }
      }
    };
    // 只在挂载/卸载时处理，后续 props 变化不重新抢焦点。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** 在弹层内循环 Tab 焦点。放在弹层容器的 onKeyDown 上即可。 */
export function trapTabKey(event: ReactKeyboardEvent, container: HTMLElement | null): void {
  if (event.key !== 'Tab' || !container) return;

  const focusable = Array.from(
    container.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex]'
    )
  ).filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.hasAttribute('disabled') &&
      !element.hasAttribute('hidden') &&
      element.getClientRects().length > 0
  );

  if (focusable.length === 0) {
    event.preventDefault();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const activeIndex = focusable.indexOf(document.activeElement as HTMLElement);

  if (activeIndex === -1) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
    return;
  }
  if (event.shiftKey && activeIndex === 0) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && activeIndex === focusable.length - 1) {
    event.preventDefault();
    first.focus();
  }
}
