import { useRef, useState } from 'react';
import { api } from '../../lib/api';
import { hasMealRecord } from '../../lib/orderRecord';
import type { Order } from '../../types';
import { HISTORY_LIMIT, isActiveStatus } from './constants';
import {
  describeError,
  formatDateTime,
  isMissingOrConflictError,
  sortOrders
} from './format';
import { Icon } from './icons';
import type { ConfirmOptions, OrdersSource, ToastType } from './types';

export interface HistoryPanelProps {
  orders: Order[];
  hidden?: boolean;
  onOrdersApplied: (
    orders: Order[],
    source: OrdersSource,
    serverTime?: string
  ) => void;
  onSyncOrders: () => Promise<boolean>;
  onSyncAll: () => Promise<boolean>;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  pushToast: (message: string, type?: ToastType) => void;
  onOpenRecord: (order: Order) => void;
  /** 只有主理人能清空历史；普通后厨只读历史。 */
  canClearHistory?: boolean;
}

/** 历史订单：从接单主屏挪到独立标签页，接单时只看见现在的这一单 / 几单。 */
export function HistoryPanel({
  orders,
  hidden = false,
  onOrdersApplied,
  onSyncOrders,
  onSyncAll,
  askConfirm,
  pushToast,
  onOpenRecord,
  canClearHistory = true
}: HistoryPanelProps) {
  const ordersRef = useRef(orders);
  ordersRef.current = orders;

  const historyBusyRef = useRef(false);
  const refreshingRef = useRef(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const anyBusy = historyBusy || refreshing;
  const historyOrders = sortOrders(
    orders.filter((order) => !isActiveStatus(order.status))
  );
  const shownHistory = historyOrders.slice(0, HISTORY_LIMIT);

  let historySummary: string;
  if (historyOrders.length === 0) {
    historySummary = '还没有历史订单。';
  } else if (historyOrders.length > HISTORY_LIMIT) {
    historySummary = `共 ${historyOrders.length} 单，显示最近 ${HISTORY_LIMIT} 单。`;
  } else {
    historySummary = `共 ${historyOrders.length} 单。`;
  }

  const askClearHistory = async () => {
    if (historyBusyRef.current || refreshingRef.current) return;

    const historyOrdersNow = ordersRef.current.filter(
      (order) => !isActiveStatus(order.status)
    );
    const historyCount = historyOrdersNow.length;
    if (historyCount === 0) {
      pushToast('还没有历史订单可以清空。', 'info');
      return;
    }
    const historyPhotoCount = historyOrdersNow.reduce(
      (total, order) =>
        total + (Array.isArray(order.photos) ? order.photos.length : 0),
      0
    );

    const confirmed = await askConfirm({
      title: '清空历史订单？',
      text: `会删除 ${historyCount} 单历史订单，以及其中的用餐记录、评分、文字${
        historyPhotoCount > 0 ? `和 ${historyPhotoCount} 张照片` : ''
      }；点餐端也会看不到，且无法恢复。`,
      okText: '清空历史订单',
      cancelText: '再想想',
      danger: true
    });
    if (!confirmed) return;
    if (historyBusyRef.current) return;

    historyBusyRef.current = true;
    setHistoryBusy(true);
    try {
      const result = await api.clearOrderHistory();
      if (Array.isArray(result?.orders)) {
        onOrdersApplied(result.orders, 'local', result.serverTime);
      }
      pushToast('历史订单和用餐记录已清空。', 'success');
    } catch (error) {
      pushToast(describeError(error, '清空失败，请再试一次。'), 'error');
      if (isMissingOrConflictError(error)) {
        void onSyncOrders();
      }
    } finally {
      historyBusyRef.current = false;
      setHistoryBusy(false);
    }
  };

  const handleRefresh = async () => {
    if (historyBusyRef.current || refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    const ok = await onSyncAll();
    refreshingRef.current = false;
    setRefreshing(false);
    pushToast(
      ok ? '已刷新到最新状态。' : '刷新失败，请检查后厨服务。',
      ok ? 'success' : 'error'
    );
  };

  return (
    <section
      id="panelHistory"
      className="k-panel"
      role="tabpanel"
      aria-labelledby="tabHistory"
      hidden={hidden}
      data-testid="history-panel"
    >
      <div className="k-panel-inner">
        <section className="k-block" aria-labelledby="historyTitle">
          <div className="k-block-head">
            <div>
              <h2 id="historyTitle">历史订单</h2>
              <p>{historySummary}</p>
            </div>
            <div className="k-history-head-actions">
              <button
                className="k-btn k-btn-quiet k-btn-sm"
                type="button"
                onClick={() => void handleRefresh()}
                disabled={anyBusy}
              >
                {refreshing ? '刷新中…' : '刷新'}
              </button>
              {canClearHistory ? (
                <button
                  className="k-text-btn k-text-btn-danger"
                  type="button"
                  onClick={() => void askClearHistory()}
                  data-action="clear-history"
                  data-testid="clear-history"
                  disabled={anyBusy || historyOrders.length === 0}
                >
                  {historyBusy ? '清空中…' : '清空历史'}
                </button>
              ) : null}
            </div>
          </div>

          <div className="k-history" data-testid="order-history-list">
            {shownHistory.length > 0 ? (
              shownHistory.map((order) => {
                const isDone = order.status === 'done';
                const when =
                  order.doneAt ||
                  order.cancelledAt ||
                  order.updatedAt ||
                  order.createdAt;
                const itemsSummary = (Array.isArray(order.items)
                  ? order.items
                  : []
                )
                  .map(
                    (item) =>
                      `${item.name}${Number(item.qty) > 1 ? `×${Number(item.qty)}` : ''}`
                  )
                  .join('、');

                const extraParts: string[] = [];
                if (order.tableName) extraParts.push(order.tableName);
                if (order.orderedByName) {
                  extraParts.push(`${order.orderedByName} 点的`);
                }
                if (order.status === 'cancelled') {
                  if (order.cancelledBy === 'chef') extraParts.push('后厨取消');
                  else if (order.cancelledBy === 'customer') {
                    extraParts.push('点餐方取消');
                  }
                  if (order.cancelReason) extraParts.push(order.cancelReason);
                }

                return (
                  <div
                    className="k-history-row"
                    key={order.id}
                    data-testid={`history-row-${order.id}`}
                  >
                    <span
                      className={`k-status k-status--${isDone ? 'done' : 'cancelled'}`}
                    >
                      {isDone ? '已开饭' : '已取消'}
                    </span>
                    <div className="k-history-main">
                      <div className="k-history-title">
                        {order.title ? (
                          <span className="k-history-order-title">{order.title}</span>
                        ) : null}
                        <span>{itemsSummary || '（没有菜品）'}</span>
                      </div>
                      <div className="k-history-meta">
                        {formatDateTime(when)}
                        {extraParts.length > 0
                          ? ` · ${extraParts.join(' · ')}`
                          : ''}
                      </div>
                      {hasMealRecord(order) ? (
                        <button
                          className="k-history-record-btn"
                          type="button"
                          onClick={() => onOpenRecord(order)}
                          data-testid={`history-record-${order.id}`}
                        >
                          <Icon name="camera" /> 用餐记录
                        </button>
                      ) : null}
                    </div>
                    <span className="k-history-number">#{order.number}</span>
                  </div>
                );
              })
            ) : null}
          </div>
        </section>
      </div>
    </section>
  );
}
