import { useEffect } from 'react';

/**
 * 全局弹层手势：右滑或下滑退出当前最上层弹层。
 *
 * 这里只负责识别手势、跟手位移和退场动画；真正的关闭复用各弹层已有的
 * Escape 处理，因此确认框只会走“取消”，不会误触确认。CartSheet 有自己的
 * 手势实现和背景下沉联动，这里明确排除。
 */

const PANEL_SELECTOR = [
  '.order-sheet:not(.cart-sheet)',
  '.dish-detail-panel',
  '.ai-pick-sheet',
  '.invite-sheet',
  '.recipe-share-sheet',
  '.confirm-card',
  '.celebrate-card',
  '.k-sheet',
  '.k-confirm'
].join(',');

const OVERLAY_SELECTOR = [
  '.sheet-layer',
  '.dish-detail-layer',
  '.modal-layer',
  '.celebrate-layer',
  '.ai-pick-overlay',
  '.invite-overlay',
  '.recipe-share-overlay',
  '.k-sheet-overlay',
  '.k-overlay'
].join(',');

const IGNORE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [data-swipe-ignore]';

const SLOP = 12;
const RATIO = 1.4;
const CLOSE_MS = 230;
const SNAP_MS = 220;
const VELOCITY = 0.55;
const PROJECT_MS = 120;
const CLICK_SUPPRESS_MS = 300;

interface Sample {
  x: number;
  y: number;
  t: number;
}

interface Gesture {
  panel: HTMLElement;
  overlay: HTMLElement | null;
  touchId: number;
  startX: number;
  startY: number;
  startedAt: number;
  direction: 'right' | 'down' | null;
  canDragDown: boolean;
  width: number;
  height: number;
  samples: Sample[];
}

interface SuppressedClick {
  panel: HTMLElement;
  until: number;
}

function isHorizontalScroller(target: Element, panel: Element): boolean {
  let element: Element | null = target;
  while (element && element !== panel.parentElement) {
    const style = window.getComputedStyle(element);
    if (
      (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
      element.scrollWidth > element.clientWidth + 4
    ) {
      return true;
    }
    element = element.parentElement;
  }
  return false;
}

function nearestVerticalScroller(
  target: Element,
  panel: HTMLElement
): HTMLElement | null {
  let element: Element | null = target;
  while (element && element !== panel) {
    const style = window.getComputedStyle(element);
    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      element.scrollHeight > element.clientHeight + 4
    ) {
      return element as HTMLElement;
    }
    element = element.parentElement;
  }
  const style = window.getComputedStyle(panel);
  if (
    (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
    panel.scrollHeight > panel.clientHeight + 4
  ) {
    return panel;
  }
  return null;
}

function findTouch(list: TouchList, id: number): Touch | null {
  for (let index = 0; index < list.length; index += 1) {
    const touch = list[index];
    if (touch.identifier === id) return touch;
  }
  return null;
}

function velocityOf(samples: Sample[]): { vx: number; vy: number } {
  if (samples.length < 2) return { vx: 0, vy: 0 };
  const last = samples[samples.length - 1];
  let past = samples[0];
  for (let index = samples.length - 2; index >= 0; index -= 1) {
    if (last.t - samples[index].t >= 80) {
      past = samples[index];
      break;
    }
  }
  const elapsed = Math.max(1, last.t - past.t);
  return {
    vx: (last.x - past.x) / elapsed,
    vy: (last.y - past.y) / elapsed
  };
}

export function useOverlaySwipeDismiss(): void {
  useEffect(() => {
    let gesture: Gesture | null = null;
    let suppressed: SuppressedClick | null = null;
    let closingPanel: HTMLElement | null = null;
    const timers = new Set<number>();

    const later = (callback: () => void, delay: number) => {
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        callback();
      }, delay);
      timers.add(timer);
    };

    const clearPanelStyle = (panel: HTMLElement) => {
      panel.style.removeProperty('translate');
      panel.style.removeProperty('transition');
      panel.style.removeProperty('will-change');
      panel.style.removeProperty('user-select');
    };

    const removeClosingClass = (overlay: HTMLElement | null) => {
      overlay?.classList.remove('is-swipe-closing');
    };

    const resetGesture = () => {
      if (gesture?.direction) clearPanelStyle(gesture.panel);
      gesture = null;
    };

    const suppressNextClick = (panel: HTMLElement) => {
      suppressed = { panel, until: performance.now() + CLICK_SUPPRESS_MS };
    };

    const closeGesture = (current: Gesture, direction: 'right' | 'down') => {
      const { panel, overlay, width, height } = current;
      closingPanel = panel;
      overlay?.classList.add('is-swipe-closing');
      panel.style.setProperty('transition', 'translate 0.23s cubic-bezier(0.22, 0.61, 0.36, 1)');
      panel.style.setProperty(
        'translate',
        direction === 'right'
          ? `${width + 32}px 0px`
          : `0px ${height + 32}px`
      );

      later(() => {
        if (!panel.isConnected) return;
        panel.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true
          })
        );
        later(() => {
          if (closingPanel === panel) closingPanel = null;
          if (!panel.isConnected) return;
          panel.style.setProperty('transition', 'translate 0.2s ease');
          panel.style.setProperty('translate', '0px 0px');
          removeClosingClass(overlay);
          later(() => {
            if (!panel.isConnected) return;
            clearPanelStyle(panel);
          }, 220);
        }, 300);
      }, CLOSE_MS);
    };

    const snapBack = (panel: HTMLElement) => {
      panel.style.setProperty('transition', 'translate 0.22s cubic-bezier(0.2, 0, 0, 1)');
      panel.style.setProperty('translate', '0px 0px');
      later(() => {
        if (panel.isConnected) clearPanelStyle(panel);
      }, SNAP_MS + 30);
    };

    const canDismiss = (panel: HTMLElement): boolean => {
      if (panel.getAttribute('aria-busy') === 'true') return false;
      if (panel.closest('[data-swipe-disabled="true"]')) return false;
      if (panel.closest('[aria-busy="true"]')) return false;
      return true;
    };

    const onTouchStart = (event: TouchEvent) => {
      suppressed = null;
      if (gesture) return;
      if (event.touches.length !== 1) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const panel = target.closest<HTMLElement>(PANEL_SELECTOR);
      if (!panel) return;
      if (closingPanel === panel && panel.isConnected) return;
      if (closingPanel && !closingPanel.isConnected) closingPanel = null;
      if (!canDismiss(panel)) return;
      if (target.closest(IGNORE_SELECTOR)) return;
      if (isHorizontalScroller(target, panel)) return;

      const scrollable = nearestVerticalScroller(target, panel);
      const canDragDown = !scrollable || scrollable.scrollTop <= 0;
      const touch = event.touches[0];
      const overlay = panel.closest<HTMLElement>(OVERLAY_SELECTOR);
      gesture = {
        panel,
        overlay,
        touchId: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        startedAt: performance.now(),
        direction: null,
        canDragDown,
        width: panel.offsetWidth,
        height: panel.offsetHeight,
        samples: [
          {
            x: touch.clientX,
            y: touch.clientY,
            t: performance.now()
          }
        ]
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      const current = gesture;
      if (!current) return;
      const touch = findTouch(event.touches, current.touchId);
      if (!touch) return;
      const now = performance.now();
      const dx = touch.clientX - current.startX;
      const dy = touch.clientY - current.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (!current.direction) {
        if (absX < SLOP && absY < SLOP) return;
        if (absX > absY * RATIO) {
          if (dx <= 0) {
            resetGesture();
            return;
          }
          current.direction = 'right';
        } else if (absY > absX * RATIO) {
          if (dy <= 0 || !current.canDragDown) {
            resetGesture();
            return;
          }
          current.direction = 'down';
        } else {
          return;
        }
        current.panel.style.setProperty('transition', 'none');
        current.panel.style.setProperty('will-change', 'translate');
        current.panel.style.setProperty('user-select', 'none');
      }

      event.preventDefault();
      current.samples.push({ x: touch.clientX, y: touch.clientY, t: now });
      if (current.samples.length > 8) current.samples.shift();

      if (current.direction === 'right') {
        const x = Math.min(Math.max(0, dx), current.width + 24);
        current.panel.style.setProperty('translate', `${x}px 0px`);
      } else {
        const y = Math.min(Math.max(0, dy), current.height + 24);
        current.panel.style.setProperty('translate', `0px ${y}px`);
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      const current = gesture;
      if (!current) return;
      const touch = findTouch(event.changedTouches, current.touchId);
      if (!touch) {
        resetGesture();
        return;
      }
      gesture = null;
      if (!current.direction) return;

      const dx = touch.clientX - current.startX;
      const dy = touch.clientY - current.startY;
      const { vx, vy } = velocityOf(current.samples);
      suppressNextClick(current.panel);

      if (!canDismiss(current.panel)) {
        snapBack(current.panel);
        return;
      }

      const rightThreshold = Math.min(96, current.width * 0.28);
      const downThreshold = Math.min(96, current.height * 0.2);
      const projectedX = dx + vx * PROJECT_MS;
      const projectedY = dy + vy * PROJECT_MS;

      if (current.direction === 'right') {
        const shouldClose =
          dx >= rightThreshold ||
          (dx >= 32 && (vx >= VELOCITY || projectedX >= rightThreshold));
        if (shouldClose) {
          closeGesture(current, 'right');
          return;
        }
      } else {
        const shouldClose =
          dy >= downThreshold ||
          (dy >= 32 && (vy >= VELOCITY || projectedY >= downThreshold));
        if (shouldClose) {
          closeGesture(current, 'down');
          return;
        }
      }
      snapBack(current.panel);
    };

    const onTouchCancel = () => {
      const current = gesture;
      if (!current) return;
      gesture = null;
      if (!current.direction) return;
      snapBack(current.panel);
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!suppressed) return;
      if (performance.now() > suppressed.until) {
        suppressed = null;
        return;
      }
      const target = event.target;
      if (!(target instanceof Node) || !suppressed.panel.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      suppressed = null;
    };

    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend', onTouchEnd, { passive: false });
    document.addEventListener('touchcancel', onTouchCancel, { passive: true });
    document.addEventListener('click', onClickCapture, true);

    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', onTouchEnd);
      document.removeEventListener('touchcancel', onTouchCancel);
      document.removeEventListener('click', onClickCapture, true);
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
      if (gesture?.direction) clearPanelStyle(gesture.panel);
      removeClosingClass(gesture?.overlay ?? null);
      gesture = null;
      closingPanel = null;
    };
  }, []);
}
