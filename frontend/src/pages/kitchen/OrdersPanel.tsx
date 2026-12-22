import { useRef, useState } from 'react';
import { api } from '../../lib/api';
import { hasMealRecord } from '../../lib/orderRecord';
import type { Order, UpdateOrderInput } from '../../types';
import {
  PRIMARY_ACTIONS,
  STATUS_LABEL
} from './constants';
import {
  describeError,
  fmtTime,
  isMissingOrConflictError,
  serveLabel,
  sortActiveOrders,
  sumQty
} from './format';
import { Icon } from './icons';
import type { ConfirmOptions, OrdersSource, ToastType } from './types';

type PrimaryActionKind = 'accept' | 'start' | 'finish';

export interface OrdersPanelProps {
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
  onGoMenu?: () => void;
  onOpenDish: (dishId: string, name: string) => void;
  onOpenRecord: (order: Order) => void;
}

interface OrderTicketProps {
  order: Order;
  isBusy: boolean;
  anyBusy: boolean;
  onPrimary: (orderId: string, action: PrimaryActionKind) => void;
  onCancel: (orderId: string) => void;
  onOpenDish: (dishId: string, name: string) => void;
  onOpenRecord: (order: Order) => void;
}

function OrderTicket({
  order,
  isBusy,
  anyBusy,
  onPrimary,
  onCancel,
  onOpenDish,
  onOpenRecord
}: OrderTicketProps) {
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
        <div className="k-ticket-head-side">
          {order.tableName ? (
            <span className="k-ticket-table">{order.tableName}</span>
          ) : null}
          <span className={`k-status k-status--${order.status}`}>
            {STATUS_LABEL[order.status] || order.status}
          </span>
          {hasMealRecord(order) ? (
            <button
              className="k-ticket-record-btn"
              type="button"
              onClick={() => onOpenRecord(order)}
              data-testid={`open-record-${order.id}`}
            >
              <Icon name="camera" /> 用餐记录
            </button>
          ) : null}
        </div>
      </header>

      {order.title ? (
        <p className="k-ticket-title" data-testid={`order-title-${order.id}`}>
          {order.title}
        </p>
      ) : null}

      <div className="k-ticket-info">
        <span className="k-ticket-meta">
          <Icon name="clock" /> {fmtTime(order.createdAt)} 下单
        </span>
        {order.orderedByName ? (
          <span className="k-ticket-meta" data-testid={`order-by-${order.id}`}>
            <Icon name="users" /> {order.orderedByName} 点的
          </span>
        ) : null}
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
              <button
                className="k-ticket-name k-ticket-name-btn"
                type="button"
                onClick={() => onOpenDish(item.id, item.name || '菜品详情')}
                disabled={!item.id}
                aria-label={`查看${item.name || '菜品'}的做法`}
                data-action="open-dish"
                data-id={item.id}
                data-testid={`open-dish-${order.id}-${item.id}`}
              >
                <span>{item.name || ''}</span>
                <span className="k-ticket-name-hint">
                  <Icon name="book" /> 做法
                </span>
              </button>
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
          <span className="k-ticket-note-label">点餐备注</span>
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
  onGoMenu,
  onOpenDish,
  onOpenRecord
}: OrdersPanelProps) {
  const ordersRef = useRef(orders);
  ordersRef.current = orders;

  const orderBusyRef = useRef<string | null>(null);
  const refreshingRef = useRef(false);
  const [orderBusyId, setOrderBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const anyBusy = orderBusyId !== null || refreshing;
  const activeOrders = sortActiveOrders(orders);

  const activeSummary =
    activeOrders.length > 0
      ? `共 ${activeOrders.length} 单在手，按先来后到排列。`
      : '暂时没有待处理的订单。';

  const performOrderAction = async (
    orderId: string,
    action: PrimaryActionKind | 'cancel'
  ) => {
    if (orderBusyRef.current || refreshingRef.current) return;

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
      const result = await api.updateAdminOrder(orderId, input);
      if (Array.isArray(result?.orders)) {
        onOrdersApplied(result.orders, 'local', result.serverTime);
      }

      if (action === 'accept') {
        pushToast('已接单，准备开火。', 'success');
      } else if (action === 'start') {
        pushToast('开始做饭，火候交给你。', 'success');
      } else if (action === 'finish') {
        pushToast('开饭啦，辛苦啦。', 'success');
      } else {
        pushToast('已取消这一单，记得知会点餐的人。', 'info');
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
    if (orderBusyRef.current || refreshingRef.current) return;

    const order = ordersRef.current.find((item) => item.id === orderId);
    if (!order) {
      pushToast('这一单已经不存在了。', 'info');
      void onSyncOrders();
      return;
    }

    const confirmed = await askConfirm({
      title: '今天做不了这一单？',
      text: `订单 #${order.number} 会取消，取消后没法恢复。点餐方会收到提醒，记得知会一声。`,
      okText: '取消这一单',
      cancelText: '再想想',
      danger: true
    });
    if (!confirmed) return;
    await performOrderAction(orderId, 'cancel');
  };

  const handleRefresh = async () => {
    if (orderBusyRef.current || refreshingRef.current) return;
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
                  onOpenDish={onOpenDish}
                  onOpenRecord={onOpenRecord}
                />
              ))
            ) : (
              <div className="k-idle">
                <span className="k-idle-art" aria-hidden="true">
                  🍳
                </span>
                {onGoMenu ? (
                  <button
                    className="k-btn k-btn-ghost k-btn-sm"
                    type="button"
                    onClick={onGoMenu}
                    data-action="go-menu"
                    data-testid="go-menu"
                  >
                    菜单管理
                  </button>
                ) : null}
              </div>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}
