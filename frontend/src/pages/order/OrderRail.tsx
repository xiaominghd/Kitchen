import type { Order } from '../../types';
import { hasMealRecord } from '../../lib/orderRecord';
import {
  PROGRESS_LABELS,
  STATUS_LABEL,
  TRACKER_COPY,
  fmtTime,
  serveLabel
} from './utils';
import { Icon } from './Icons';

function safeItems(order: Order) {
  return Array.isArray(order.items) ? order.items : [];
}

/* -------------------------------------------------------------------------- */
/* 当前活动订单                                                                */
/* -------------------------------------------------------------------------- */

export interface ActiveOrderCardProps {
  order: Order;
  actionBusy: boolean;
  onCancel: (orderId: string) => void;
  onBrowse: () => void;
  onOpenRecord: (order: Order) => void;
}

export function ActiveOrderCard({
  order,
  actionBusy,
  onCancel,
  onBrowse,
  onOpenRecord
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
          {order.title ? (
            <p className="order-title" data-testid="order-title">
              {order.title}
            </p>
          ) : null}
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
        <button
          className="btn btn-soft btn-sm"
          type="button"
          onClick={() => onOpenRecord(order)}
          data-testid="open-meal-record"
        >
          <Icon name="camera" /> {hasMealRecord(order) ? '用餐记录' : '记录这一顿'}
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


