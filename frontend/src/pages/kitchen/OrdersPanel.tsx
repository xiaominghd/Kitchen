import { useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { Order, UpdateOrderInput } from '../../types';
import {
  HISTORY_LIMIT,
  isActiveStatus,
  PRIMARY_ACTIONS,
  STATUS_LABEL
} from './constants';
import {
  describeError,
  fmtTime,
  formatDateTime,
  isMissingOrConflictError,
  serveLabel,
  sortActiveOrders,
  sortOrders,
  sumQty
} from './format';
import { Icon } from './icons';
import type { ConfirmOptions, OrdersSource, ToastType } from './types';

type PrimaryActionKind = 'accept' | 'start' | 'finish';

export interface OrdersPanelProps {
  orders: Order[];
  hidden?: boolean;
  onOrdersApplied: (orders: Order[], source: OrdersSource) => void;
  onSyncOrders: () => Promise<boolean>;
  onSyncAll: () => Promise<boolean>;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  pushToast: (message: string, type?: ToastType) => void;
  onGoMenu: () => void;
}

interface OrderTicketProps {
  order: Order;
  isBusy: boolean;
  anyBusy: boolean;
  onPrimary: (orderId: string, action: PrimaryActionKind) => void;
  onCancel: (orderId: string) => void;
}

function OrderTicket({ order, isBusy, anyBusy, onPrimary, onCancel }: OrderTicketProps) {
  const primary = PRIMARY_ACTIONS[order.status];
  if (!primary) return null;

  const items = Array.isArray(order.items) ? order.items : [];

  return (
    <article
      className={`k-ticket k-ticket--${order.status}`}
      aria-label={`订单 ${order.number}`}
      aria-busy={isBusy || undefined}
      data-testid={`order-ticket-${order.id}`}
      data-order-id={order.id}
    >
      <span className="k-ticket-tape" aria-hidden="true" />
      <header className="k-ticket-head">
        <div className="k-ticket-id">
          <span className="k-ticket-hash">#</span>
          {order.number}
        </div>
        <span className={`k-status k-status--${order.status}`}>
          {STATUS_LABEL[order.status] || order.status}
        </span>
      </header>

      <div className="k-ticket-info">
        <span className="k-ticket-meta">
          <Icon name="clock" /> {fmtTime(order.createdAt)} 下单
        </span>
        <span className="k-ticket-meta">
          <Icon name="cart" /> 共 {sumQty(order.items)} 份
        </span>
        <span className="k-ticket-meta">
          <Icon name="bell" /> {serveLabel(order)}
        </span>
      </div>

      <div className="k-ticket-rule" aria-hidden="true" />

      <ul className="k-ticket-items">
        {items.length > 0 ? (
          items.map((item, index) => (
            <li className="k-ticket-item" key={`${item.id || 'item'}-${index}`}>
              <span className="k-ticket-emoji" aria-hidden="true">
                {item.emoji || '🍽️'}
              </span>
              <span className="k-ticket-name">{item.name || ''}</span>
              <span className="k-ticket-min">约 {Number(item.minutes) || 10} 分钟</span>
              <span className="k-ticket-qty">× {Number(item.qty) || 1}</span>
            </li>
          ))
        ) : (
          <li className="k-ticket-item">
            <span className="k-ticket-name">菜品信息为空</span>
          </li>
        )}
      </ul>

      {order.note ? (
        <div className="k-ticket-note">
          <span className="k-ticket-note-label">她的备注</span>
          <p>{order.note}</p>
        </div>
      ) : null}

      <div className="k-ticket-rule" aria-hidden="true" />

      <div className="k-ticket-actions">
        <button
          className="k-btn k-btn-primary k-btn-lg"
          type="button"
          data-action={primary.dataAction}
          data-id={order.id}
          data-testid={primary.dataAction}
          disabled={anyBusy}
          onClick={() => onPrimary(order.id, primary.action)}
        >
          <Icon name={primary.iconName} /> {isBusy ? '处理中…' : primary.label}
        </button>
        {order.status === 'pending' || order.status === 'accepted' ? (
          <button
            className="k-btn k-btn-paper-danger k-btn-lg"
            type="button"
            data-action="cancel-order"
            data-id={order.id}
            data-testid="cancel-order"
            disabled={anyBusy}
            onClick={() => onCancel(order.id)}
          >
            <Icon name="close" /> 今天做不了
          </button>
        ) : null}
      </div>
    </article>
  );
}

export function OrdersPanel({
  orders,
  hidden = false,
  onOrdersApplied,
  onSyncOrders,
  onSyncAll,
  askConfirm,
  pushToast,
  onGoMenu
}: OrdersPanelProps) {
  const ordersRef = useRef(orders);
  ordersRef.current = orders;

  const orderBusyRef = useRef<string | null>(null);
  const historyBusyRef = useRef(false);
  const refreshingRef = useRef(false);
  const [orderBusyId, setOrderBusyId] = useState<string | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const anyBusy = orderBusyId !== null || historyBusy || refreshing;
  const activeOrders = sortActiveOrders(orders);
  const historyOrders = sortOrders(
    orders.filter((order) => !isActiveStatus(order.status))
  );
  const shownHistory = historyOrders.slice(0, HISTORY_LIMIT);

  const activeSummary =
    activeOrders.length > 0
      ? `共 ${activeOrders.length} 单在手，按先来后到排列。`
      : '暂时没有待处理的订单。';

  let historySummary: string;
  if (historyOrders.length === 0) {
    historySummary = '还没有历史记录。';
  } else if (historyOrders.length > HISTORY_LIMIT) {
    historySummary = `共 ${historyOrders.length} 单，显示最近 ${HISTORY_LIMIT} 单。`;
  } else {
    historySummary = `共 ${historyOrders.length} 单。`;
  }

  const performOrderAction = async (
    orderId: string,
    action: PrimaryActionKind | 'cancel'
  ) => {
    if (orderBusyRef.current || historyBusyRef.current || refreshingRef.current) return;

    const order = ordersRef.current.find((item) => item.id === orderId);
    if (!order) {
      pushToast('这一单已经不存在了。', 'info');
      void onSyncOrders();
      return;
    }

    orderBusyRef.current = orderId;
    setOrderBusyId(orderId);

    try {
      const input: UpdateOrderInput =
        action === 'cancel'
          ? { action: 'cancel', by: 'chef' }
          : { action };
      const result = await api.updateOrder(orderId, input);
      if (Array.isArray(result?.orders)) {
        onOrdersApplied(result.orders, 'local');
      }

      if (action === 'accept') {
        pushToast('已接单，准备开火。', 'success');
      } else if (action === 'start') {
        pushToast('开始做饭，火候交给你。', 'success');
      } else if (action === 'finish') {
        pushToast('开饭啦，辛苦啦。', 'success');
      } else {
        pushToast('已取消这一单，记得跟她说一声。', 'info');
      }
    } catch (error) {
      pushToast(describeError(error, '操作没有成功，请再试一次。'), 'error');
      if (isMissingOrConflictError(error)) {
        void onSyncOrders();
      }
    } finally {
      orderBusyRef.current = null;
      setOrderBusyId(null);
    }
  };

  const askCancelOrder = async (orderId: string) => {
    if (orderBusyRef.current || historyBusyRef.current || refreshingRef.current) return;

    const order = ordersRef.current.find((item) => item.id === orderId);
    if (!order) {
      pushToast('这一单已经不存在了。', 'info');
      void onSyncOrders();
      return;
    }

    const confirmed = await askConfirm({
      title: '今天做不了这一单？',
      text: `订单 #${order.number} 会取消，取消后没法恢复。她那边会收到提醒，记得再跟她说一声。`,
      okText: '取消这一单',
      cancelText: '再想想',
      danger: true
    });
    if (!confirmed) return;
    await performOrderAction(orderId, 'cancel');
  };

  const askClearHistory = async () => {
    if (orderBusyRef.current || historyBusyRef.current || refreshingRef.current) return;

    const historyCount = ordersRef.current.filter(
      (order) => !isActiveStatus(order.status)
    ).length;
    if (historyCount === 0) {
      pushToast('还没有历史记录可以清空。', 'info');
      return;
    }

    const confirmed = await askConfirm({
      title: '清空厨房记录？',
      text: '只会清掉已经开饭和已取消的历史订单，正在进行的这一单不受影响。',
      okText: '清空记录',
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
        onOrdersApplied(result.orders, 'local');
      }
      pushToast('历史记录已经清空。', 'success');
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
    if (orderBusyRef.current || historyBusyRef.current || refreshingRef.current) return;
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
      id="panelOrders"
      className="k-panel"
      role="tabpanel"
      aria-labelledby="tabOrders"
      hidden={hidden}
      data-testid="orders-panel"
    >
      <div className="k-panel-inner">
        <section className="k-block" aria-labelledby="activeTitle">
          <div className="k-block-head">
            <div>
              <h2 id="activeTitle">待处理小票</h2>
              <p>{activeSummary}</p>
            </div>
            <button
              className="k-btn k-btn-quiet k-btn-sm"
              type="button"
              onClick={() => void handleRefresh()}
              data-action="refresh"
              data-testid="refresh-orders"
              disabled={anyBusy}
            >
              {refreshing ? '刷新中…' : '刷新'}
            </button>
          </div>

          <div className="k-tickets">
            {activeOrders.length > 0 ? (
              activeOrders.map((order) => (
                <OrderTicket
                  key={order.id}
                  order={order}
                  isBusy={orderBusyId === order.id}
                  anyBusy={anyBusy}
                  onPrimary={(orderId, action) => void performOrderAction(orderId, action)}
                  onCancel={(orderId) => void askCancelOrder(orderId)}
                />
              ))
            ) : (
              <div className="k-idle">
                <span className="k-idle-art" aria-hidden="true">
                  🍳
                </span>
                <div className="k-idle-copy">
                  <h3 className="k-idle-title">厨房暂时待命</h3>
                  <p className="k-idle-text">
                    她一提交订单，小票就会出现在这里。趁现在去整理一下菜单。
                  </p>
                </div>
                <button
                  className="k-btn k-btn-ghost k-btn-sm"
                  type="button"
                  onClick={onGoMenu}
                  data-action="go-menu"
                  data-testid="go-menu"
                >
                  菜单管理
                </button>
              </div>
            )}
          </div>
        </section>

        <section className="k-block" aria-labelledby="historyTitle">
          <div className="k-block-head">
            <div>
              <h2 id="historyTitle">厨房记录</h2>
              <p>{historySummary}</p>
            </div>
            <button
              className="k-text-btn k-text-btn-danger"
              type="button"
              onClick={() => void askClearHistory()}
              data-action="clear-history"
              data-testid="clear-history"
              disabled={anyBusy || historyOrders.length === 0}
            >
              {historyBusy ? '清空中…' : '清空记录'}
            </button>
          </div>

          <div className="k-history" data-testid="order-history-list">
            {shownHistory.length > 0 ? (
              shownHistory.map((order) => {
                const isDone = order.status === 'done';
                const when =
                  order.doneAt || order.cancelledAt || order.updatedAt || order.createdAt;
                const itemsSummary = (Array.isArray(order.items) ? order.items : [])
                  .map(
                    (item) =>
                      `${item.name}${Number(item.qty) > 1 ? `×${Number(item.qty)}` : ''}`
                  )
                  .join('、');

                const extraParts: string[] = [];
                if (order.status === 'cancelled') {
                  if (order.cancelledBy === 'chef') extraParts.push('大厨取消');
                  else if (order.cancelledBy === 'customer') extraParts.push('顾客取消');
                  if (order.cancelReason) extraParts.push(order.cancelReason);
                }

                return (
                  <div
                    className="k-history-row"
                    key={order.id}
                    data-testid={`history-row-${order.id}`}
                  >
                    <span className={`k-status k-status--${isDone ? 'done' : 'cancelled'}`}>
                      {isDone ? '已开饭' : '已取消'}
                    </span>
                    <div className="k-history-main">
                      <div className="k-history-title">
                        {itemsSummary || '（没有菜品记录）'}
                      </div>
                      <div className="k-history-meta">
                        {formatDateTime(when)}
                        {extraParts.length > 0
                          ? ` · ${extraParts.join(' · ')}`
                          : ''}
                      </div>
                    </div>
                    <span className="k-history-number">#{order.number}</span>
                  </div>
                );
              })
            ) : (
              <div className="k-history-empty">已经开饭或取消的订单会记在这里。</div>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}
