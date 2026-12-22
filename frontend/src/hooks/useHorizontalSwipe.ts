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

const IGNORE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [data-swipe-ignore]';

const SLOP = 12;
const RATIO = 1.4;
const VELOCITY = 0.4;

interface Gesture {
  touchId: number;
  startX: number;
  startY: number;
  direction: 'left' | 'right' | null;
  samples: Array<{ x: number; y: number; t: number }>;
}

function findTouch(list: TouchList, id: number): Touch | null {
  for (let index = 0; index < list.length; index += 1) {
    const touch = list[index];
    if (touch.identifier === id) return touch;
  }
  return null;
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
 * 后厨标签页左右滑动切换。只负责识别手势，具体切哪一页由页面决定。
 * 横向滚动条、表单控件和弹层内会保留原生行为。
 */
export function useHorizontalSwipe({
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
    let suppressUntil = 0;

    const onTouchStart = (event: TouchEvent) => {
      suppressUntil = 0;
      if (!enabledRef.current || gesture) return;
      if (event.touches.length !== 1) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(OVERLAY_SELECTOR)) return;
      if (target.closest(IGNORE_SELECTOR)) return;
      if (isHorizontalScroller(target, root)) return;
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
      }
      event.preventDefault();
      current.samples.push({ x: touch.clientX, y: touch.clientY, t: performance.now() });
      if (current.samples.length > 8) current.samples.shift();
    };

    const onTouchEnd = (event: TouchEvent) => {
      const current = gesture;
      if (!current) return;
      const touch = findTouch(event.changedTouches, current.touchId);
      gesture = null;
      if (!touch || !current.direction) return;
      suppressUntil = performance.now() + 300;
      const dx = touch.clientX - current.startX;
      const velocity = velocityOf(current.samples);
      const threshold = Math.min(80, window.innerWidth * 0.22);
      const shouldSwitch =
        Math.abs(dx) >= threshold ||
        (Math.abs(dx) >= 32 && Math.abs(velocity) >= VELOCITY);
      if (!shouldSwitch) return;
      if (current.direction === 'left') callbackRef.current.onSwipeLeft?.();
      else callbackRef.current.onSwipeRight?.();
    };

    const onTouchCancel = () => {
      gesture = null;
    };

    const onClickCapture = (event: MouseEvent) => {
      if (performance.now() > suppressUntil) return;
      event.preventDefault();
      event.stopPropagation();
      suppressUntil = 0;
    };

    root.addEventListener('touchstart', onTouchStart, { passive: true });
    root.addEventListener('touchmove', onTouchMove, { passive: false });
    root.addEventListener('touchend', onTouchEnd, { passive: false });
    root.addEventListener('touchcancel', onTouchCancel, { passive: true });
    root.addEventListener('click', onClickCapture, true);
    return () => {
      root.removeEventListener('touchstart', onTouchStart);
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('touchend', onTouchEnd);
      root.removeEventListener('touchcancel', onTouchCancel);
      root.removeEventListener('click', onClickCapture, true);
    };
  }, [ref]);
}
