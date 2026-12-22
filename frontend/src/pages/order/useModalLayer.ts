import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { registerNativeBack } from '../../lib/nativeBridge';

/**
 * 弹层最基础的键盘与焦点管理：
 * - 打开时把焦点移入弹层，关闭时尽量还给触发按钮；
 * - Tab / Shift+Tab 在弹层内循环；
 * - Esc 只由最上层弹层处理；
 * - 焦点被移到弹层外时拉回来。
 *
 * 弹层栈是模块级数组，因此「详情 → 追加确认」这类叠加场景中，
 * 只有最上层响应 Esc/Tab。
 */

interface ModalStackEntry {
  id: symbol;
  panel: HTMLElement | null;
}

const modalStack: ModalStackEntry[] = [];

const FOCUSABLE_SELECTOR =
  'a[href], button, input, textarea, select, [tabindex]:not([tabindex="-1"])';

function isFocusable(node: HTMLElement): boolean {
  if (node.hasAttribute('disabled')) return false;
  if (node.getAttribute('aria-hidden') === 'true') return false;
  return node.getClientRects().length > 0;
}

function getTopEntry(): ModalStackEntry | null {
  return modalStack.length > 0
    ? modalStack[modalStack.length - 1]
    : null;
}

export interface UseModalLayerOptions {
  active: boolean;
  panelRef: RefObject<HTMLElement>;
  onEscape?: () => void;
  initialFocusSelector?: string;
  fallbackFocusSelector?: string;
}

export function useModalLayer({
  active,
  panelRef,
  onEscape,
  initialFocusSelector,
  fallbackFocusSelector
}: UseModalLayerOptions): void {
  const idRef = useRef<symbol | null>(null);
  if (idRef.current === null) idRef.current = Symbol('order-modal');
  const openerRef = useRef<HTMLElement | null>(null);

  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const initialFocusSelectorRef = useRef(initialFocusSelector);
  initialFocusSelectorRef.current = initialFocusSelector;
  const fallbackFocusSelectorRef = useRef(fallbackFocusSelector);
  fallbackFocusSelectorRef.current = fallbackFocusSelector;

  useEffect(() => {
    if (!active) return undefined;

    const id = idRef.current;
    if (!id) return undefined;

    const panel = panelRef.current;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    openerRef.current = opener;

    const entry: ModalStackEntry = { id, panel };
    modalStack.push(entry);

    const unregisterNativeBack = registerNativeBack(() => {
      const top = getTopEntry();
      if (top && top.id === id) onEscapeRef.current?.();
    });

    const focusInitial = () => {
      const currentPanel = panelRef.current;
      if (!currentPanel) return;
      const selector = initialFocusSelectorRef.current;
      const target = selector
        ? currentPanel.querySelector<HTMLElement>(selector)
        : null;
      const focusTarget =
        target && isFocusable(target) ? target : currentPanel;
      focusTarget.focus({ preventScroll: true });
    };

    const frame = window.requestAnimationFrame(focusInitial);

    const handleKeyDown = (event: KeyboardEvent) => {
      const top = getTopEntry();
      if (!top || top.id !== id) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        onEscapeRef.current?.();
        return;
      }
      if (event.key !== 'Tab') return;

      const currentPanel = panelRef.current;
      if (!currentPanel) return;

      const focusable = Array.from(
        currentPanel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter(isFocusable);

      if (focusable.length === 0) {
        event.preventDefault();
        currentPanel.focus({ preventScroll: true });
        return;
      }

      const activeElement = document.activeElement;
      const index =
        activeElement instanceof HTMLElement
          ? focusable.indexOf(activeElement)
          : -1;

      if (index === -1) {
        event.preventDefault();
        const target = event.shiftKey
          ? focusable[focusable.length - 1]
          : focusable[0];
        target.focus();
        return;
      }

      if (event.shiftKey && index === 0) {
        event.preventDefault();
        focusable[focusable.length - 1].focus();
      } else if (!event.shiftKey && index === focusable.length - 1) {
        event.preventDefault();
        focusable[0].focus();
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      const top = getTopEntry();
      if (!top || top.id !== id) return;
      const currentPanel = panelRef.current;
      if (!currentPanel) return;
      const target = event.target;
      if (target instanceof Node && !currentPanel.contains(target)) {
        currentPanel.focus({ preventScroll: true });
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('focusin', handleFocusIn);

    return () => {
      window.cancelAnimationFrame(frame);
      unregisterNativeBack();
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('focusin', handleFocusIn);

      const index = modalStack.findIndex((item) => item.id === id);
      if (index !== -1) modalStack.splice(index, 1);

      const previous = openerRef.current;
      openerRef.current = null;
      if (previous && previous.isConnected && isFocusable(previous)) {
        previous.focus({ preventScroll: true });
        return;
      }

      const fallbackSelector = fallbackFocusSelectorRef.current;
      if (fallbackSelector) {
        const fallback =
          document.querySelector<HTMLElement>(fallbackSelector);
        if (fallback) fallback.focus({ preventScroll: true });
      }
    };
    // panelRef 是稳定的 ref 对象；其他回调以 ref 形式读取最新值。
  }, [active, panelRef]);
}
