import type { Order } from '../../types';
import {
  PROGRESS_LABELS,
  STATUS_LABEL,
  TRACKER_COPY,
  fmtTime,
  formatDateTime,
  orderEndedAt,
  serveLabel
} from './utils';
import { Icon } from './Icons';

function safeItems(order: Order) {
  return Array.isArray(order.items) ? order.items : [];
}

function itemNames(order: Order): string {
  return safeItems(order)
    .map((item) => {
      const qty = Number(item.qty) || 1;
      return `${item.name || '一道菜'}${qty > 1 ? ` ×${qty}` : ''}`;
    })
    .join('、');
}

/* -------------------------------------------------------------------------- */
/* 当前活动订单                                                                */
/* -------------------------------------------------------------------------- */

export interface ActiveOrderCardProps {
  order: Order;
  actionBusy: boolean;
  onCancel: (orderId: string) => void;
  onBrowse: () => void;
}

export function ActiveOrderCard({
  order,
  actionBusy,
  onCancel,
  onBrowse
}: ActiveOrderCardProps) {
  const items = safeItems(order);
  const tracker =
    order.status === 'pending' ||
    order.status === 'accepted' ||
    order.status === 'cooking'
      ? TRACKER_COPY[order.status]
      : TRACKER_COPY.pending;
  const statusIndex = Math.max(
    0,
    ['pending', 'accepted', 'cooking', 'done'].indexOf(order.status)
  );
  const progress = (statusIndex / (PROGRESS_LABELS.length - 1)) * 100;

  return (
    <section
      className="order-card"
      id="active-order-card"
      tabIndex={-1}
      aria-label={`正在进行的订单 ${order.number}`}
      data-testid="order-card"
    >
      <div className="order-head">
        <div>
          <p className="eyebrow">正在这一桌</p>
          <div className="order-number">
            订单 <strong>#{order.number}</strong>
          </div>
        </div>
        <span
          className={`status-badge status-${order.status}`}
          data-testid="order-status"
        >
          <i className="status-dot" aria-hidden="true" />
          {STATUS_LABEL[order.status] || order.status}
        </span>
      </div>

      <h2 className="order-headline">{tracker.title}</h2>
      <p className="order-sub">{tracker.sub}</p>

      <div
        className="order-progress"
        role="img"
        aria-label={`订单进度：${PROGRESS_LABELS[statusIndex] || ''}`}
        data-testid="order-progress"
      >
        <div className="order-progress-track" aria-hidden="true">
          <span style={{ width: `${progress}%` }} />
        </div>
        <div className="order-progress-steps">
          {PROGRESS_LABELS.map((label, index) => {
            const className =
              index < statusIndex
                ? 'is-done'
                : index === statusIndex
                  ? 'is-current'
                  : '';
            return (
              <div className={`p-step ${className}`} key={label}>
                <span className="p-dot" aria-hidden="true" />
                <span>{label}</span>
              </div>
            );
          })}
        </div>
      </div>

      <ul className="order-items" aria-label="这一单的菜">
        {items.map((item, index) => (
          <li className="order-item" key={`${item.id}-${index}`}>
            <span className="order-item-emoji" aria-hidden="true">
              {item.emoji || '🍽️'}
            </span>
            <span className="order-item-name">{item.name}</span>
            <span className="order-item-qty">× {Number(item.qty) || 1}</span>
          </li>
        ))}
      </ul>

      {order.note ? (
        <div className="order-note">
          <Icon name="message" />
          <div>
            <strong>给大厨的话</strong>
            <span className="order-note-body">{order.note}</span>
          </div>
        </div>
      ) : null}

      <div className="order-meta">
        <span>
          <Icon name="clock" /> {fmtTime(order.createdAt)} 下单
        </span>
        <span>
          <Icon name="bell" /> {serveLabel(order)}
        </span>
      </div>

      <div className="order-actions">
        <button
          className="btn btn-soft btn-sm"
          type="button"
          onClick={onBrowse}
          data-testid="browse-menu-button"
        >
          <Icon name="plus" /> 继续加菜
        </button>
        {order.status === 'pending' ? (
          <button
            className="btn btn-quiet btn-sm danger-text"
            type="button"
            onClick={() => onCancel(order.id)}
            disabled={actionBusy}
            data-testid="cancel-order-button"
          >
            取消这一单
          </button>
        ) : null}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 上次吃得不错                                                                */
/* -------------------------------------------------------------------------- */

export interface MemoryCardProps {
  order: Order;
  activeOrder: Order | null;
  onReorder: (order: Order) => void;
}

export function MemoryCard({
  order,
  activeOrder,
  onReorder
}: MemoryCardProps) {
  const items = safeItems(order);
  const doneAt = order.doneAt || order.updatedAt || order.createdAt;
  const emojis = items.slice(0, 3);
  const extra = items.length > 3 ? items.length - 3 : 0;

  return (
    <section
      className="memory-card"
      aria-label="上次吃得不错"
      data-testid="memory-card"
    >
      <p className="eyebrow">LAST TIME</p>
      <h2>上次吃得不错</h2>
      <p className="memory-sub">
        {formatDateTime(doneAt)} 开饭 · {items.length} 道菜
      </p>
      <div className="memory-emojis" aria-hidden="true">
        {emojis.map((item, index) => (
          <span className="memory-emoji" key={`${item.id}-${index}`}>
            {item.emoji || '🍽️'}
          </span>
        ))}
        {extra > 0 ? (
          <span className="memory-emoji memory-more">+{extra}</span>
        ) : null}
      </div>
      <p className="memory-names">{itemNames(order)}</p>
      {activeOrder ? (
        <p className="memory-hint">
          照旧来一份会先放进购物车，再并进现在这一单。
        </p>
      ) : null}
      <button
        className="btn btn-soft memory-btn"
        type="button"
        onClick={() => onReorder(order)}
        data-testid="reorder-last-button"
      >
        <Icon name="refresh" /> 照旧来一份
      </button>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 历史订单                                                                    */
/* -------------------------------------------------------------------------- */

export interface HistoryCardProps {
  orders: ReadonlyArray<Order>;
  onReorder: (order: Order) => void;
}

const HISTORY_LIMIT = 5;

export function HistoryCard({ orders, onReorder }: HistoryCardProps) {
  const shown = orders.slice(0, HISTORY_LIMIT);
  if (shown.length === 0) return null;

  return (
    <section
      className="history-card"
      aria-label="历史订单"
      data-testid="history-card"
    >
      <div className="history-head">
        <div>
          <p className="eyebrow">ORDER HISTORY</p>
          <h2>历史订单</h2>
        </div>
        <span className="history-count">最近 {shown.length} 单</span>
      </div>
      <ul className="history-list">
        {shown.map((order) => {
          const items = safeItems(order);
          return (
            <li
              className="history-order"
              key={order.id}
              data-testid={`history-order-${order.id}`}
            >
              <div className="history-order-head">
                <span className="history-order-number">#{order.number}</span>
                <span
                  className={`status-badge status-${order.status}`}
                >
                  <i className="status-dot" aria-hidden="true" />
                  {STATUS_LABEL[order.status] || order.status}
                </span>
              </div>
              <p className="history-order-meta">
                {formatDateTime(orderEndedAt(order)) || '时间未记录'} ·{' '}
                {items.length} 道菜
              </p>
              <p className="history-order-names">{itemNames(order)}</p>
              <button
                className="btn btn-soft btn-sm history-reorder"
                type="button"
                onClick={() => onReorder(order)}
                data-testid={`history-reorder-${order.id}`}
              >
                <Icon name="refresh" /> 照旧来一份
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
