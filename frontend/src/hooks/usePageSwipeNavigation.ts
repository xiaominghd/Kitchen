import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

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

const IGNORE_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[data-swipe-ignore]',
  '.order-nav',
  '.category-row',
  '.cart-bar'
].join(',');

const SLOP = 14;
const RATIO = 1.4;
const VELOCITY = 0.5;
const PROJECT_MS = 120;
const EXIT_MS = 150;
const CLICK_SUPPRESS_MS = 300;

interface Gesture {
  touchId: number;
  startX: number;
  startY: number;
  direction: 'left' | 'right' | null;
  samples: Array<{ x: number; y: number; t: number }>;
}

function isHorizontalScroller(target: Element, root: Element): boolean {
  let element: Element | null = target;
  while (element && element !== root.parentElement) {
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

function findTouch(list: TouchList, id: number): Touch | null {
  for (let index = 0; index < list.length; index += 1) {
    const touch = list[index];
    if (touch.identifier === id) return touch;
  }
  return null;
}

function velocityOf(samples: Array<{ x: number; y: number; t: number }>): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  let past = samples[0];
  for (let index = samples.length - 2; index >= 0; index -= 1) {
    if (last.t - samples[index].t >= 80) {
      past = samples[index];
      break;
    }
  }
  const elapsed = Math.max(1, last.t - past.t);
  return (last.x - past.x) / elapsed;
}

/**
 * 点餐页 ↔ 历史页的左右滑动切换。
 * 只有触屏触发；横向滚动区、输入框、弹层内不会抢手势。
 */
export function usePageSwipeNavigation({
  ref,
  enabled = true,
  onSwipeLeft,
  onSwipeRight
}: {
  ref: RefObject<HTMLElement>;
  enabled?: boolean;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
}): void {
  const callbackRef = useRef({ onSwipeLeft, onSwipeRight });
  callbackRef.current = { onSwipeLeft, onSwipeRight };
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    const root = ref.current;
    if (!root) return undefined;

    let gesture: Gesture | null = null;
    let navigating = false;
    let suppressUntil = 0;
    const timers = new Set<number>();
    const rootElement = root;

    const later = (callback: () => void, delay: number) => {
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        callback();
      }, delay);
      timers.add(timer);
    };

    const clearRootStyle = () => {
      rootElement.style.removeProperty('translate');
      rootElement.style.removeProperty('transition');
      rootElement.style.removeProperty('will-change');
    };

    const snapBack = () => {
      rootElement.style.setProperty(
        'transition',
        'translate 0.22s cubic-bezier(0.2, 0, 0, 1)'
      );
      rootElement.style.setProperty('translate', '0px 0px');
      later(() => {
        if (rootElement.isConnected) clearRootStyle();
      }, 250);
    };

    const onTouchStart = (event: TouchEvent) => {
      suppressUntil = 0;
      if (!enabledRef.current || navigating || gesture) return;
      if (event.touches.length !== 1) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(OVERLAY_SELECTOR)) return;
      if (target.closest(IGNORE_SELECTOR)) return;
      if (isHorizontalScroller(target, rootElement)) return;
      const touch = event.touches[0];
      gesture = {
        touchId: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        direction: null,
        samples: [{ x: touch.clientX, y: touch.clientY, t: performance.now() }]
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      const current = gesture;
      if (!current) return;
      const touch = findTouch(event.touches, current.touchId);
      if (!touch) return;
      const dx = touch.clientX - current.startX;
      const dy = touch.clientY - current.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (!current.direction) {
        if (absX < SLOP && absY < SLOP) return;
        if (absX > absY * RATIO) {
          current.direction = dx < 0 ? 'left' : 'right';
        } else if (absY > absX * RATIO) {
          gesture = null;
          return;
        } else {
          return;
        }
        rootElement.style.setProperty('will-change', 'translate');
      }

      event.preventDefault();
      current.samples.push({ x: touch.clientX, y: touch.clientY, t: performance.now() });
      if (current.samples.length > 8) current.samples.shift();

      const hasAction =
        current.direction === 'left'
          ? Boolean(callbackRef.current.onSwipeLeft)
          : Boolean(callbackRef.current.onSwipeRight);
      if (!hasAction) return;

      const viewportWidth = window.innerWidth;
      const limit = viewportWidth * 0.32;
      const damped =
        Math.abs(dx) <= limit
          ? Math.abs(dx)
          : limit + (Math.abs(dx) - limit) * 0.25;
      const offset = dx < 0 ? -damped : damped;
      rootElement.style.setProperty('transition', 'none');
      rootElement.style.setProperty('translate', `${offset}px 0px`);
    };

    const onTouchEnd = (event: TouchEvent) => {
      const current = gesture;
      if (!current) return;
      const touch = findTouch(event.changedTouches, current.touchId);
      if (!touch) {
        gesture = null;
        clearRootStyle();
        return;
      }
      gesture = null;
      if (!current.direction) return;

      suppressUntil = performance.now() + CLICK_SUPPRESS_MS;
      const dx = touch.clientX - current.startX;
      const velocity = velocityOf(current.samples);
      const direction = current.direction;
      const callback =
        direction === 'left'
          ? callbackRef.current.onSwipeLeft
          : callbackRef.current.onSwipeRight;
      const threshold = Math.min(100, window.innerWidth * 0.28);
      const projected = Math.abs(dx + velocity * PROJECT_MS);
      const shouldNavigate =
        Boolean(callback) &&
        (Math.abs(dx) >= threshold ||
          (Math.abs(dx) >= 40 && (Math.abs(velocity) >= VELOCITY || projected >= threshold)));

      if (!shouldNavigate) {
        snapBack();
        return;
      }

      navigating = true;
      rootElement.style.setProperty(
        'transition',
        'translate 0.18s cubic-bezier(0.22, 0.61, 0.36, 1)'
      );
      rootElement.style.setProperty(
        'translate',
        direction === 'left' ? '-32% 0px' : '32% 0px'
      );
      later(() => {
        callback?.();
        later(() => {
          navigating = false;
          if (rootElement.isConnected) {
            clearRootStyle();
          }
        }, 400);
      }, EXIT_MS);
    };

    const onTouchCancel = () => {
      if (gesture?.direction) snapBack();
      gesture = null;
    };

    const onClickCapture = (event: MouseEvent) => {
      if (performance.now() > suppressUntil) return;
      event.preventDefault();
      event.stopPropagation();
      suppressUntil = 0;
    };

    rootElement.addEventListener('touchstart', onTouchStart, { passive: true });
    rootElement.addEventListener('touchmove', onTouchMove, { passive: false });
    rootElement.addEventListener('touchend', onTouchEnd, { passive: false });
    rootElement.addEventListener('touchcancel', onTouchCancel, { passive: true });
    rootElement.addEventListener('click', onClickCapture, true);

    return () => {
      rootElement.removeEventListener('touchstart', onTouchStart);
      rootElement.removeEventListener('touchmove', onTouchMove);
      rootElement.removeEventListener('touchend', onTouchEnd);
      rootElement.removeEventListener('touchcancel', onTouchCancel);
      rootElement.removeEventListener('click', onClickCapture, true);
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
      clearRootStyle();
    };
  }, [ref]);
}
