import { useEffect, useRef, useState } from 'react';
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent
} from 'react';
import type { Order, ServeAfterMinutes } from '../../types';
import type { CartLine } from './utils';
import {
  SERVE_CHOICES,
  cartCount,
  estimateCartMinutes
} from './utils';
import { AiMark, Icon } from './Icons';
import { useModalLayer } from './useModalLayer';

export interface CartAiPick {
  summary: string;
  items: ReadonlyArray<{
    dishId: string;
    name: string;
    reason: string;
  }>;
}

export interface CartSheetProps {
  lines: ReadonlyArray<CartLine>;
  activeOrder: Order | null;
  /** AI 帮我选带入的推荐说明；普通手动加菜时为 null。 */
  aiPick?: CartAiPick | null;
  note: string;
  serveAfterMinutes: ServeAfterMinutes;
  submitting: boolean;
  error: string;
  onNoteChange: (value: string) => void;
  onServeChange: (minutes: ServeAfterMinutes) => void;
  onIncrement: (dishId: string) => void;
  onDecrement: (dishId: string) => void;
  onRemove: (dishId: string) => void;
  onOpenDish: (dishId: string) => void;
  onClear: () => void;
  onClose: () => void;
  /** 关闭动画开始，先让背后的页面浮上来。 */
  onDismissStart?: () => void;
  onSubmit: () => void;
}

/**
 * 购物车/下单抽屉。
 * 没有活动订单时填写备注与开饭时间，有新订单；有活动订单时只把菜加进那一单。
 */
export default function CartSheet({
  lines,
  activeOrder,
  aiPick = null,
  note,
  serveAfterMinutes,
  submitting,
  error,
  onNoteChange,
  onServeChange,
  onIncrement,
  onDecrement,
  onRemove,
  onOpenDish,
  onClear,
  onClose,
  onDismissStart,
  onSubmit
}: CartSheetProps) {
  const panelRef = useRef<HTMLElement>(null);
  const swipeStartRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    direction: 'right' | 'down' | null;
    canDragDown: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const clickResetTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [dragX, setDragX] = useState(0);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const mode = activeOrder ? 'add' : 'new';
  const count = cartCount(lines);
  const estimate = estimateCartMinutes(lines);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
      if (clickResetTimerRef.current !== null) {
        window.clearTimeout(clickResetTimerRef.current);
      }
    };
  }, []);

  const scheduleClickReset = () => {
    if (clickResetTimerRef.current !== null) {
      window.clearTimeout(clickResetTimerRef.current);
    }
    clickResetTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
      clickResetTimerRef.current = null;
    }, 120);
  };

  const requestClose = () => {
    if (dismissing || submitting) return;
    const panelHeight = panelRef.current?.offsetHeight ?? window.innerHeight;
    onDismissStart?.();
    setDragging(false);
    setDismissing(true);
    setDragY(panelHeight + 32);
    closeTimerRef.current = window.setTimeout(() => {
      onClose();
    }, 320);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (dismissing || submitting) return;
    if (event.pointerType === 'mouse') return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target.closest('input, textarea, select, [contenteditable="true"]')
    ) {
      return;
    }
    const canDragDown =
      target instanceof Element &&
      Boolean(target.closest('.sheet-grip, .sheet-head'));
    if (clickResetTimerRef.current !== null) {
      window.clearTimeout(clickResetTimerRef.current);
      clickResetTimerRef.current = null;
    }
    suppressClickRef.current = false;
    swipeStartRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      direction: null,
      canDragDown
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const start = swipeStartRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;

    if (!start.direction) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) >= Math.abs(dx)) {
        if (dy <= 0 || !start.canDragDown) {
          swipeStartRef.current = null;
          return;
        }
        start.direction = 'down';
      } else {
        if (dx < 0) {
          suppressClickRef.current = true;
          return;
        }
        start.direction = 'right';
      }
      suppressClickRef.current = true;
      setDragging(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // 触摸脱离后由 pointerup/pointercancel 处理。
      }
    }

    if (start.direction === 'down') {
      const panelHeight = panelRef.current?.offsetHeight ?? window.innerHeight;
      setDragX(0);
      setDragY(dy > 0 ? Math.min(dy, panelHeight + 24) : 0);
      return;
    }

    if (start.direction === 'right') {
      const panelWidth = panelRef.current?.offsetWidth ?? window.innerWidth;
      setDragY(0);
      setDragX(dx > 0 ? Math.min(dx, panelWidth + 24) : 0);
    }
  };

  const finishSwipe = (event: ReactPointerEvent<HTMLElement>) => {
    const start = swipeStartRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    swipeStartRef.current = null;
    scheduleClickReset();
    if (!start.direction) return;
    setDragging(false);
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;

    if (start.direction === 'right') {
      const panelWidth = panelRef.current?.offsetWidth ?? window.innerWidth;
      const threshold = Math.min(96, panelWidth * 0.28);
      if (dx >= threshold) {
        requestClose();
      } else {
        setDragX(0);
        setDragY(0);
      }
      return;
    }

    const panelHeight = panelRef.current?.offsetHeight ?? window.innerHeight;
    const downThreshold = Math.min(80, panelHeight * 0.2);
    if (dy >= downThreshold) {
      requestClose();
    } else {
      setDragX(0);
      setDragY(0);
    }
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
    const start = swipeStartRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    swipeStartRef.current = null;
    scheduleClickReset();
    if (start.direction) {
      setDragging(false);
      setDragX(0);
      setDragY(0);
    }
  };

  const handleClickCapture = (event: ReactMouseEvent<HTMLElement>) => {
    if (!suppressClickRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClickRef.current = false;
    if (clickResetTimerRef.current !== null) {
      window.clearTimeout(clickResetTimerRef.current);
      clickResetTimerRef.current = null;
    }
  };

  useModalLayer({
    active: true,
    panelRef,
    onEscape: requestClose,
    fallbackFocusSelector: '#menuTitle'
  });

  return (
    <div className={`sheet-layer${dismissing ? ' is-dismissing' : ''}`}>
      <div
        className="layer-backdrop"
        aria-hidden="true"
        onClick={requestClose}
      />
      <div
        className="order-sheet-drag"
        style={{
          transform: `translate3d(${dragX}px, ${dragY}px, 0px)`,
          transition: dragging
            ? 'none'
            : 'transform 0.3s cubic-bezier(0.22, 0.61, 0.36, 1)'
        }}
      >
        <section
          className="order-sheet cart-sheet"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sheetTitle"
          aria-busy={submitting || dismissing}
          tabIndex={-1}
          ref={panelRef}
          data-testid="cart-sheet"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishSwipe}
          onPointerCancel={handlePointerCancel}
          onClickCapture={handleClickCapture}
        >
        <div className="sheet-grip" aria-hidden="true" />
        <header className="sheet-head">
          <div>
            <h2 id="sheetTitle">
              {mode === 'add'
                ? activeOrder
                  ? `再加几道 · #${activeOrder.number}`
                  : '再加几道'
                : '确认这一单'}
            </h2>
          </div>
          <button
            className="icon-btn"
            type="button"
            aria-label="关闭确认抽屉"
            disabled={submitting}
            onClick={requestClose}
            data-testid="cart-close-button"
          >
            <Icon name="close" />
          </button>
        </header>

        <div className="sheet-body">
          {aiPick ? (
            <div className="sheet-ai-pick" data-testid="cart-ai-pick">
              <div className="sheet-ai-pick-head">
                <AiMark className="sheet-ai-pick-mark" />
                <div>
                  <strong>AI 帮我选</strong>
                  <span>{aiPick.summary}</span>
                </div>
              </div>
              {aiPick.items.length > 0 ? (
                <ul aria-label="AI 推荐理由">
                  {aiPick.items.map((item) => (
                    <li key={item.dishId}>
                      <strong>{item.name}</strong>
                      <span>{item.reason}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          <div className="sheet-lines-head">
            <span>已选菜品</span>
            {lines.length > 0 ? (
              <button
                className="text-btn"
                type="button"
                disabled={submitting}
                onClick={onClear}
                data-testid="cart-clear-button"
              >
                清空已选
              </button>
            ) : null}
          </div>

          <ul className="sheet-lines" aria-label="已选菜品">
            {lines.map(({ dish, qty }) => (
              <li
                className="sheet-line"
                key={dish.id}
                data-testid={`cart-line-${dish.id}`}
                onClick={() => {
                  if (!submitting) onOpenDish(dish.id);
                }}
              >
                <button
                  className="sheet-line-open"
                  type="button"
                  disabled={submitting}
                  aria-label={`查看${dish.name}的菜品详情`}
                  data-testid={`cart-open-dish-${dish.id}`}
                >
                  <span className="sheet-line-emoji" aria-hidden="true">
                    {dish.emoji || '🍽️'}
                  </span>
                  <span className="sheet-line-info">
                    <strong>{dish.name}</strong>
                    <span>约 {Number(dish.minutes) || 10} 分钟</span>
                  </span>
                  <Icon name="arrowRight" className="sheet-line-arrow" />
                </button>
                <div
                  className="sheet-line-actions"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    className="sheet-line-remove"
                    type="button"
                    aria-label={`删除${dish.name}`}
                    disabled={submitting}
                    onClick={() => onRemove(dish.id)}
                    data-testid={`cart-remove-${dish.id}`}
                  >
                    <Icon name="trash" />
                  </button>
                  <div
                    className="stepper"
                    role="group"
                    aria-label={`${dish.name} 数量`}
                  >
                    <button
                      className="stepper-btn"
                      type="button"
                      aria-label={`减少一份${dish.name}`}
                      disabled={submitting}
                      onClick={() => onDecrement(dish.id)}
                      data-testid={`cart-dec-${dish.id}`}
                    >
                      <Icon name="minus" />
                    </button>
                    <span
                      className="stepper-qty"
                      aria-live="polite"
                      data-testid={`cart-qty-${dish.id}`}
                    >
                      {qty}
                    </span>
                    <button
                      className="stepper-btn"
                      type="button"
                      aria-label={`再加一份${dish.name}`}
                      disabled={submitting}
                      onClick={() => onIncrement(dish.id)}
                      data-testid={`cart-inc-${dish.id}`}
                    >
                      <Icon name="plus" />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>

          {mode === 'new' ? (
            <>
              <fieldset className="sheet-field">
                <legend className="field-label">想什么时候开饭</legend>
                <div className="choice-row">
                  {SERVE_CHOICES.map((choice) => {
                    const active = choice.minutes === serveAfterMinutes;
                    return (
                      <button
                        className={`choice-chip${active ? ' is-active' : ''}`}
                        type="button"
                        key={choice.minutes}
                        aria-pressed={active}
                        disabled={submitting}
                        onClick={() => onServeChange(choice.minutes)}
                        data-testid={`serve-choice-${choice.minutes}`}
                      >
                        {choice.label}
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              <div className="sheet-field">
                <label className="field-label" htmlFor="sheetNote">
                  给大厨的话
                </label>
                <textarea
                  className="note-input"
                  id="sheetNote"
                  maxLength={200}
                  rows={3}
                  placeholder="少辣、多放肉、今天想喝点热汤……"
                  value={note}
                  disabled={submitting}
                  onChange={(event) => onNoteChange(event.target.value)}
                  data-testid="cart-note-input"
                />
                <div className="char-count">
                  <span data-testid="cart-note-count">{note.length}</span>/200
                </div>
              </div>
            </>
          ) : null}

          {error ? (
            <div className="form-error" role="alert" data-testid="cart-error">
              <Icon name="info" />
              <span>{error}</span>
            </div>
          ) : null}
        </div>

        <footer className="sheet-foot">
          <div className="sheet-total">
            <span>
              共 {count} 份 · {lines.length} 道菜
            </span>
            <strong>备餐约 {estimate} 分钟</strong>
          </div>
          <button
            className="btn btn-primary sheet-submit"
            type="button"
            disabled={submitting || lines.length === 0}
            onClick={onSubmit}
            data-testid="cart-submit-button"
          >
            {submitting
              ? '正在发送…'
              : mode === 'add'
                ? '加入这一单'
                : '发送给大厨'}
            {submitting ? null : <Icon name="arrowRight" />}
          </button>
        </footer>
        </section>
      </div>
    </div>
  );
}
