import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { Order, OrderIdentity, ServerConnectionState } from '../types';
import { api } from '../lib/api';
import {
  isStaleServerTime,
  payloadServerTime,
  serverTimeMs
} from '../lib/freshness';
import { useServerEvents } from '../hooks/useServerEvents';
import { hasMealRecord, orderPhotos } from '../lib/orderRecord';
import { PhotoWithRetry } from '../components/PhotoWithRetry';
import MealRecordSheet from './order/MealRecordSheet';
import { usePageSwipeNavigation } from '../hooks/usePageSwipeNavigation';
import { ConfirmDialog } from './order/Overlays';
import type { ConfirmRequest } from './order/Overlays';
import { BrandMark, Icon } from './order/Icons';
import {
  dateLabel,
  formatDateTime,
  getHistoryOrders,
  getLastDoneOrder,
  normalizeMenuPayload,
  orderEndedAt,
  readCart,
  sortOrders,
  STATUS_LABEL,
  writeCart
} from './order/utils';
import type { NormalizedMenu } from './order/utils';
import '../styles/order.css';

type BootStatus = 'loading' | 'ready' | 'error';

export interface HistoryPageProps {
  identity: OrderIdentity;
}

function itemNames(order: Order): string {
  return (Array.isArray(order.items) ? order.items : [])
    .map((item) => {
      const qty = Number(item.qty) || 1;
      return `${item.name || '一道菜'}${qty > 1 ? ` ×${qty}` : ''}`;
    })
    .join('、');
}

function statusLabel(order: Order): string {
  if (order.status === 'cancelled' && order.cancelledBy === 'chef') {
    return '后厨取消';
  }
  return STATUS_LABEL[order.status] || order.status;
}

/**
 * 点过的菜：历史订单从点餐主屏挪到这里，主屏只保留正在进行的这一单。
 * “照旧来一份”会把菜放进购物车并回到点餐页打开确认弹层。
 */
export default function HistoryPage({ identity }: HistoryPageProps) {
  const navigate = useNavigate();
  const [menu, setMenu] = useState<NormalizedMenu | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [status, setStatus] = useState<BootStatus>('loading');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [notice, setNotice] = useState('');
  const [recordOrderId, setRecordOrderId] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const location = useLocation();
  const pageRef = useRef<HTMLDivElement>(null);
  const [enterClass] = useState(() => {
    const state = location.state as { enterFrom?: 'left' | 'right' } | null;
    return state?.enterFrom ? `page-enter-from-${state.enterFrom}` : '';
  });

  usePageSwipeNavigation({
    ref: pageRef,
    onSwipeRight: () => navigate('/', { state: { enterFrom: 'left' } })
  });

  useEffect(() => {
    if (!confirm && !recordOrderId) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [confirm, recordOrderId]);

  const menuRef = useRef<NormalizedMenu | null>(null);
  const latestOrdersTimeRef = useRef(0);
  const latestMenuTimeRef = useRef(0);
  const bootRef = useRef(0);

  useEffect(() => {
    document.title = '点过的菜 · HelloKitchen';
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const boot = useCallback(async () => {
    const requestId = bootRef.current + 1;
    bootRef.current = requestId;
    setStatus('loading');
    setError('');
    try {
      const [menuPayload, statePayload] = await Promise.all([
        api.getMenu(),
        api.getState()
      ]);
      if (requestId !== bootRef.current) return;
      const nextMenu = normalizeMenuPayload(menuPayload);
      const nextOrders = sortOrders(statePayload.orders);
      menuRef.current = nextMenu;
      latestMenuTimeRef.current = payloadServerTime(menuPayload);
      latestOrdersTimeRef.current = serverTimeMs(statePayload.serverTime);
      setMenu(nextMenu);
      setOrders(nextOrders);
      setStatus('ready');
    } catch (requestError) {
      if (requestId !== bootRef.current) return;
      setStatus('error');
      setError(
        requestError instanceof Error
          ? requestError.message
          : '没有读到点过的菜。'
      );
    }
  }, []);

  useEffect(() => {
    void boot();
    return () => {
      bootRef.current += 1;
    };
  }, [boot]);

  const connection: ServerConnectionState = useServerEvents({
    enabled: status === 'ready',
    onOrders: (payload) => {
      const stamp = serverTimeMs(payload.serverTime);
      if (isStaleServerTime(latestOrdersTimeRef.current, stamp)) return;
      if (Number.isFinite(stamp)) latestOrdersTimeRef.current = stamp;
      setOrders(sortOrders(payload.orders));
    },
    onMenu: (payload) => {
      const stamp = serverTimeMs(payload.serverTime);
      if (isStaleServerTime(latestMenuTimeRef.current, stamp)) return;
      if (Number.isFinite(stamp)) latestMenuTimeRef.current = stamp;
      const next = normalizeMenuPayload(payload);
      menuRef.current = next;
      setMenu(next);
    }
  });

  const historyOrders = useMemo(() => getHistoryOrders(orders), [orders]);
  const recordOrder = useMemo(
    () =>
      recordOrderId
        ? orders.find((order) => order.id === recordOrderId) ?? null
        : null,
    [orders, recordOrderId]
  );
  const lastDone = useMemo(() => getLastDoneOrder(orders), [orders]);
  const dishIds = useMemo(
    () => new Set((menu?.dishes ?? []).map((dish) => dish.id)),
    [menu]
  );

  const reorder = (order: Order) => {
    const currentMenu = menuRef.current;
    if (!currentMenu) {
      setNotice('菜单还没读出来，稍等一下再试。');
      return;
    }
    const nextCart: Record<string, number> = {};
    const missing: string[] = [];
    for (const item of Array.isArray(order.items) ? order.items : []) {
      const dish = currentMenu.dishes.find((entry) => entry.id === item.id);
      if (!dish) {
        missing.push(item.name || '一道菜');
        continue;
      }
      nextCart[dish.id] = Math.min(
        9,
        Math.max(1, Math.floor(Number(item.qty) || 1))
      );
    }
    if (Object.keys(nextCart).length === 0) {
      setNotice('这一单的菜现在菜单里都没有了，去点几道新的吧。');
      return;
    }

    const existingCart = readCart();
    const existingCount = Object.keys(existingCart).length;
    const apply = () => {
      writeCart(nextCart);
      navigate('/?cart=1');
    };

    if (missing.length > 0 || existingCount > 0) {
      const parts: string[] = [];
      if (existingCount > 0) parts.push('已选的菜会被换成这一单的菜');
      if (missing.length > 0) {
        parts.push(`有 ${missing.length} 道菜已经不在菜单里了（${missing
          .slice(0, 3)
          .join('、')}${missing.length > 3 ? '…' : ''}），会跳过`);
      }
      setConfirm({
        title: '照旧来一份？',
        text: `${parts.join('；')}。`,
        okText: '就用这一单',
        cancelText: '再想想',
        fallbackFocusSelector: '#historyTitle',
        onOk: apply
      });
      return;
    }
    apply();
  };

  const handleOrderRecordUpdated = useCallback((updated: Order) => {
    setOrders((current) =>
      current.map((order) => (order.id === updated.id ? updated : order))
    );
  }, []);

  const renderOrder = (order: Order, highlight = false) => {
    const when = orderEndedAt(order);
    const missingCount = (Array.isArray(order.items) ? order.items : []).filter(
      (item) => menu && !dishIds.has(item.id)
    ).length;
    const photos = orderPhotos(order);
    return (
      <li
        className={`history-item${highlight ? ' is-last' : ''}`}
        key={order.id}
      >
        <div className="history-item-head">
          <div className="history-item-title">
            <strong className="history-order-title">
              {order.title || `#${order.number}`}
            </strong>
            {order.title ? (
              <span className="history-order-ref">#{order.number}</span>
            ) : null}
            <span className={`history-status is-${order.status}`}>
              {statusLabel(order)}
            </span>
          </div>
          <span className="history-item-time">
            {formatDateTime(when) || '时间未记录'}
          </span>
        </div>
        <p className="history-item-dishes">{itemNames(order)}</p>
        {order.rating != null || order.review || photos.length > 0 ? (
          <div className="history-record" data-testid={`history-record-${order.id}`}>
            {order.rating != null ? (
              <span
                className="history-rating"
                aria-label={`评分 ${order.rating} 星`}
              >
                {[1, 2, 3, 4, 5].map((value) => (
                  <Icon
                    key={value}
                    name="star"
                    className={value <= (order.rating ?? 0) ? 'is-on' : ''}
                  />
                ))}
              </span>
            ) : null}
            {order.review ? (
              <p className="history-item-review">{order.review}</p>
            ) : null}
            {photos.length > 0 ? (
              <div className="history-photo-strip" aria-label="用餐照片">
                {photos.map((photo) => (
                  <PhotoWithRetry
                    key={photo.id}
                    src={photo.url}
                    alt="用餐照片"
                    fallbackClassName="history-photo-fallback"
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {order.note ? (
          <p className="history-item-note">备注：{order.note}</p>
        ) : null}
        <div className="history-item-foot">
          <span className="history-item-count">
            {Array.isArray(order.items) ? order.items.length : 0} 道菜
            {missingCount > 0 ? ` · ${missingCount} 道已下架` : ''}
            {order.cancelReason ? ` · ${order.cancelReason}` : ''}
          </span>
          <div className="history-item-actions">
            {order.status === 'done' ? (
              <button
                className="history-record-btn"
                type="button"
                onClick={() => setRecordOrderId(order.id)}
                data-testid={`edit-record-${order.id}`}
              >
                <Icon name="camera" />{' '}
                {hasMealRecord(order) ? '编辑记录' : '写用餐记录'}
              </button>
            ) : null}
            <button
              className="history-reorder-btn"
              type="button"
              onClick={() => reorder(order)}
            >
              <Icon name="refresh" /> 照旧来一份
            </button>
          </div>
        </div>
      </li>
    );
  };

  return (
    <div
      className={`page-shell theme-order order-page history-page${enterClass ? ` ${enterClass}` : ''}`}
      ref={pageRef}
    >
      <div className="history-shell">
        <header className="history-topbar">
          <Link
            className="history-brand"
            to="/"
            state={{ enterFrom: 'left' }}
          >
            <span className="history-brand-mark" aria-hidden="true">
              <BrandMark />
            </span>
            <span>
              <strong>HelloKitchen</strong>
            </span>
          </Link>
          <Link
            className="history-back"
            to="/"
            state={{ enterFrom: 'left' }}
            data-testid="history-back-button"
          >
            <Icon name="arrowLeft" /> 回到点餐
          </Link>
        </header>

        <main className="history-main">
          <div className="history-heading">
            <div>
              <p className="history-kicker">
                {identity.tableName} · {dateLabel(now)}
              </p>
              <h1 id="historyTitle" tabIndex={-1}>
                点过的菜
              </h1>
              {connection === 'offline' ? (
                <p className="history-lead">连接断开了，正在自动重连</p>
              ) : null}
            </div>
          </div>

          {notice ? (
            <p className="history-notice" role="alert">
              {notice}
              <button
                type="button"
                className="history-notice-close"
                onClick={() => setNotice('')}
                aria-label="关闭提示"
              >
                <Icon name="close" />
              </button>
            </p>
          ) : null}

          {status === 'loading' ? (
            <p className="history-empty" role="status">
              正在加载…
            </p>
          ) : status === 'error' ? (
            <div className="history-error" role="alert">
              <p>{error}</p>
              <button
                className="history-reorder-btn"
                type="button"
                onClick={() => void boot()}
              >
                再试一次
              </button>
            </div>
          ) : historyOrders.length === 0 ? (
            <div className="history-empty">
              <p>还没有记录。</p>
              <Link
                className="history-home-btn"
                to="/"
                state={{ enterFrom: 'left' }}
              >
                去点第一单
              </Link>
            </div>
          ) : (
            <>
              <section
                className="history-list-section"
                aria-labelledby="allHistoryTitle"
              >
                <div className="history-section-head">
                  <h2 id="allHistoryTitle">全部记录</h2>
                  <span>共 {historyOrders.length} 单</span>
                </div>
                <ul className="history-list">
                  {historyOrders.map((order) =>
                    renderOrder(order, order.id === lastDone?.id)
                  )}
                </ul>
              </section>
            </>
          )}
        </main>
      </div>

      {recordOrder ? (
        <MealRecordSheet
          key={recordOrder.id}
          order={recordOrder}
          onClose={() => setRecordOrderId(null)}
          onOrderUpdated={handleOrderRecordUpdated}
          onSaved={() => setNotice('用餐记录已保存。')}
          fallbackFocusSelector="#historyTitle"
        />
      ) : null}

      {confirm ? (
        <ConfirmDialog
          request={confirm}
          onClose={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}
