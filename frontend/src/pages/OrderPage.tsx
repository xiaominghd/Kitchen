import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type {
  AiRecommendResponse,
  Dish,
  Order,
  OrderIdentity,
  OrderItemInput,
  ServeAfterMinutes,
  ServerConnectionState
} from '../types';
import { api, ApiError } from '../lib/api';
import {
  isStaleServerTime,
  payloadServerTime,
  serverTimeMs
} from '../lib/freshness';
import { useServerEvents } from '../hooks/useServerEvents';
import { usePageSwipeNavigation } from '../hooks/usePageSwipeNavigation';
import '../styles/order.css';
import DishCard from './order/DishCard';
import DishDetail from './order/DishDetail';
import CartSheet from './order/CartSheet';
import type { CartAiPick } from './order/CartSheet';
import AiPickSheet from './order/AiPickSheet';
import MealRecordSheet from './order/MealRecordSheet';
import { ActiveOrderCard } from './order/OrderRail';
import InviteSheet from './order/InviteSheet';
import ShareRecipeSheet from './order/ShareRecipeSheet';
import {
  Celebration,
  ConfirmDialog,
  ToastStack
} from './order/Overlays';
import type {
  ConfirmRequest,
  ToastItem,
  ToastTone
} from './order/Overlays';
import { AiMark, BrandMark, Icon } from './order/Icons';
import {
  BASE_TITLE,
  buildCartLines,
  cartCount,
  dateLabel,
  estimateCartMinutes,
  getActiveOrder,
  getEmptyStateInfo,
  menuSignature,
  normalizeMenuPayload,
  orderSignature,
  prefersReducedMotion,
  readCart,
  readFavorites,
  sortOrders,
  writeCart,
  writeFavorites
} from './order/utils';
import type { NormalizedMenu, OrderFilter } from './order/utils';

type BootStatus = 'loading' | 'ready' | 'error';

type OrderTransitionEffect =
  | { type: 'toast'; message: string; tone: ToastTone; duration?: number }
  | { type: 'celebrate'; order: Order };

type SubmissionMode = 'new' | 'add';

/** 一次“新下单”或“给活动订单加菜”的提交意图，用于响应丢失后的安全对账。 */
interface SubmissionAttempt {
  mode: SubmissionMode;
  activeOrderId: string | null;
  previousOrderIds: string[];
  previousActiveQty: Record<string, number> | null;
  items: OrderItemInput[];
  note: string;
  serveAfterMinutes: ServeAfterMinutes;
}

function itemQtyMap(
  items: ReadonlyArray<{ id: string; qty: number }>
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const item of items) {
    result[item.id] = (result[item.id] ?? 0) + item.qty;
  }
  return result;
}

function sameQtyMaps(
  left: Record<string, number>,
  right: Record<string, number>
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

function buildSubmissionAttempt(
  active: Order | null,
  items: OrderItemInput[],
  note: string,
  serveAfterMinutes: ServeAfterMinutes,
  orders: ReadonlyArray<Order>
): SubmissionAttempt {
  return {
    mode: active ? 'add' : 'new',
    activeOrderId: active?.id ?? null,
    previousOrderIds: orders.map((order) => order.id),
    previousActiveQty: active ? itemQtyMap(active.items) : null,
    items,
    note,
    serveAfterMinutes
  };
}

function resolveSubmissionAttempt(
  attempt: SubmissionAttempt,
  orders: ReadonlyArray<Order>
): Order | null {
  // 对账不能只看活动订单：响应丢失期间，正厨可能已经把这一单做完并放进历史。
  // 新单按“之前不存在的订单 + 内容一致”认领；加菜按订单 id + 份数增量认领。
  const candidates =
    attempt.mode === 'new'
      ? orders.filter((order) => !attempt.previousOrderIds.includes(order.id))
      : orders.filter((order) => order.id === attempt.activeOrderId);

  for (const order of candidates) {
    const orderQty = itemQtyMap(order.items);
    if (attempt.mode === 'new') {
      if (
        sameQtyMaps(orderQty, itemQtyMap(attempt.items)) &&
        order.note === attempt.note &&
        order.serveAfterMinutes === attempt.serveAfterMinutes
      ) {
        return order;
      }
      continue;
    }

    if (!attempt.previousActiveQty) continue;
    const expected = { ...attempt.previousActiveQty };
    for (const item of attempt.items) {
      expected[item.id] = (expected[item.id] ?? 0) + item.qty;
    }
    if (sameQtyMaps(orderQty, expected)) return order;
  }
  return null;
}

function pendingMatchesCurrentCart(
  pending: SubmissionAttempt,
  current: SubmissionAttempt
): boolean {
  // 刷新后备注/开饭时间草稿会重置，而购物车会保留；因此只要求菜品份数一致。
  // note/serve 仍保存在 pending 里，用于和服务端订单内容比对。
  return sameQtyMaps(itemQtyMap(pending.items), itemQtyMap(current.items));
}

function isAmbiguousSubmissionError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return (
    error.status === 0 ||
    error.status >= 500 ||
    error.code === 'BAD_RESPONSE'
  );
}

const PENDING_SUBMISSION_STORAGE_KEY = 'xld-order-pending-submission-v1';
// 对账保护只覆盖弱网下的短暂不确定期；过期记录不能吞掉之后正常提交的新订单。
const PENDING_SUBMISSION_TTL_MS = 15 * 60 * 1000;

function isSubmissionAttempt(value: unknown): value is SubmissionAttempt {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.mode !== 'new' && candidate.mode !== 'add') return false;
  if (
    candidate.activeOrderId !== null &&
    typeof candidate.activeOrderId !== 'string'
  ) {
    return false;
  }
  if (
    !Array.isArray(candidate.previousOrderIds) ||
    !candidate.previousOrderIds.every((id) => typeof id === 'string')
  ) {
    return false;
  }
  if (!Array.isArray(candidate.items)) return false;
  for (const item of candidate.items) {
    if (typeof item !== 'object' || item === null) return false;
    const typed = item as Record<string, unknown>;
    if (typeof typed.id !== 'string') return false;
    if (
      typeof typed.qty !== 'number' ||
      !Number.isInteger(typed.qty) ||
      typed.qty < 1
    ) {
      return false;
    }
  }
  if (typeof candidate.note !== 'string') return false;
  if (
    typeof candidate.serveAfterMinutes !== 'number' ||
    ![0, 30, 60, 90, 120].includes(candidate.serveAfterMinutes)
  ) {
    return false;
  }
  if (candidate.previousActiveQty !== null) {
    if (
      typeof candidate.previousActiveQty !== 'object' ||
      candidate.previousActiveQty === null ||
      Array.isArray(candidate.previousActiveQty)
    ) {
      return false;
    }
    for (const [key, qty] of Object.entries(
      candidate.previousActiveQty as Record<string, unknown>
    )) {
      if (
        !key ||
        typeof qty !== 'number' ||
        !Number.isInteger(qty) ||
        qty < 0
      ) {
        return false;
      }
    }
  }
  return true;
}

function loadPendingSubmission(): SubmissionAttempt | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PENDING_SUBMISSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      window.localStorage.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
      return null;
    }
    const wrapper = parsed as {
      version?: unknown;
      savedAt?: unknown;
      attempt?: unknown;
    };
    const now = Date.now();
    const savedAt =
      typeof wrapper.savedAt === 'number' ? wrapper.savedAt : Number.NaN;
    const expired =
      !Number.isFinite(savedAt) ||
      savedAt > now + 5 * 60 * 1000 ||
      now - savedAt > PENDING_SUBMISSION_TTL_MS;
    if (
      wrapper.version !== 1 ||
      expired ||
      !isSubmissionAttempt(wrapper.attempt)
    ) {
      window.localStorage.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
      return null;
    }
    return wrapper.attempt;
  } catch {
    try {
      window.localStorage.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
    } catch {
      // localStorage 不可用时退化为纯内存对账。
    }
    return null;
  }
}

function persistPendingSubmission(attempt: SubmissionAttempt): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PENDING_SUBMISSION_STORAGE_KEY,
      JSON.stringify({ version: 1, savedAt: Date.now(), attempt })
    );
  } catch {
    // 存储失败时仍会保留内存态，下一次点击仍可阻止重复提交。
  }
}

function clearPendingSubmissionStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PENDING_SUBMISSION_STORAGE_KEY);
  } catch {
    // 忽略无法清理本地存储的情况。
  }
}

const EMPTY_FILTER: OrderFilter = {
  category: 'all',
  query: '',
  favOnly: false
};

/**
 * 点餐首页。
 *
 * 旧 public/order.js 的全部点餐流（分类/搜索/收藏、购物车、备注、开饭时间、
 * 下单/加菜、活动订单、上次订单、取消、随机选菜、开饭庆祝）都在这里以 React
 * 状态和事件流重新实现；新增菜品详情弹层、历史订单、图片/默认封面。
 *
 * 本地存储 key 保持旧值：xld-order-favorites、xld-order-cart。
 */
export interface OrderPageProps {
  identity: OrderIdentity;
  onLogout: () => Promise<void> | void;
  /** 当前账号在某个地方有后厨身份（或本身是主理人）时，显示“切到后厨”。 */
  canSwitchKitchen?: boolean;
}

export default function OrderPage({
  identity,
  onLogout,
  canSwitchKitchen = false
}: OrderPageProps) {
  /* ---------------------------------------------------------------------- */
  /* State                                                                   */
  /* ---------------------------------------------------------------------- */

  const [bootStatus, setBootStatus] = useState<BootStatus>('loading');
  const [bootError, setBootError] = useState('');
  const [menu, setMenu] = useState<NormalizedMenu | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [favorites, setFavorites] = useState<Set<string>>(() => new Set());
  const [cart, setCart] = useState<Record<string, number>>({});
  const [filter, setFilter] = useState<OrderFilter>(EMPTY_FILTER);
  const [note, setNote] = useState('');
  const [serveAfterMinutes, setServeAfterMinutes] =
    useState<ServeAfterMinutes>(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [cartSheetClosing, setCartSheetClosing] = useState(false);
  const [sheetError, setSheetError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [selectedDishId, setSelectedDishId] = useState<string | null>(null);
  const [confirmRequest, setConfirmRequest] =
    useState<ConfirmRequest | null>(null);
  const [celebration, setCelebration] = useState<Order | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [shareRecipeOpen, setShareRecipeOpen] = useState(false);
  const [aiPickOpen, setAiPickOpen] = useState(false);
  const [aiPick, setAiPick] = useState<CartAiPick | null>(null);
  const [recordOrderId, setRecordOrderId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [highlight, setHighlight] = useState<{
    id: string;
    key: number;
  } | null>(null);
  const [orderFocusSignal, setOrderFocusSignal] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [sseUnsupported, setSseUnsupported] = useState(false);
  const [manualSyncing, setManualSyncing] = useState(false);
  const [showMoreCategories, setShowMoreCategories] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const navigate = useNavigate();
  const location = useLocation();
  const pageRef = useRef<HTMLDivElement>(null);
  const [enterClass] = useState(() => {
    const state = location.state as { enterFrom?: 'left' | 'right' } | null;
    return state?.enterFrom ? `page-enter-from-${state.enterFrom}` : '';
  });

  /* ---------------------------------------------------------------------- */
  /* Refs（异步流程里读取最新值，避免闭包过期）                               */
  /* ---------------------------------------------------------------------- */

  const menuRef = useRef<NormalizedMenu | null>(null);
  const menuSignatureRef = useRef('');
  const ordersRef = useRef<Order[]>([]);
  const cartRef = useRef<Record<string, number>>({});
  const favoritesRef = useRef<Set<string>>(new Set());
  const toastIdRef = useRef(0);

  const bootRequestRef = useRef(0);
  const lastSyncAtRef = useRef(0);
  const syncingRef = useRef(false);
  const submittingRef = useRef(false);
  const actionBusyRef = useRef(false);
  const sheetIdentityRef = useRef<string | null>(null);
  const latestOrdersServerTimeRef = useRef(0);
  const latestMenuServerTimeRef = useRef(0);
  const pendingSubmissionRef = useRef<SubmissionAttempt | null>(null);
  const pendingLoadedRef = useRef(false);
  const openCartOnBootRef = useRef(
    typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('cart') === '1'
  );
  const searchInputRef = useRef<HTMLInputElement>(null);
  const syncAllRef = useRef<() => Promise<boolean>>(async () => false);

  if (!pendingLoadedRef.current) {
    pendingLoadedRef.current = true;
    pendingSubmissionRef.current = loadPendingSubmission();
  }

  const booted = bootStatus === 'ready' && menu !== null;

  usePageSwipeNavigation({
    ref: pageRef,
    enabled: booted,
    onSwipeLeft: () =>
      navigate('/history', { state: { enterFrom: 'right' } })
  });

  /* ---------------------------------------------------------------------- */
  /* Toast + 本地状态提交                                                    */
  /* ---------------------------------------------------------------------- */

  const pushToast = useCallback(
    (message: string, tone: ToastTone = 'info', duration = 3200) => {
      if (!message) return;
      toastIdRef.current += 1;
      const toast: ToastItem = {
        id: toastIdRef.current,
        message,
        tone,
        duration
      };
      setToasts((previous) => [...previous.slice(-2), toast]);
    },
    []
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const clearToasts = useCallback(() => {
    setToasts([]);
  }, []);

  const commitCart = useCallback((next: Record<string, number>) => {
    const currentMenu = menuRef.current;
    const validDishIds = currentMenu
      ? new Set(currentMenu.dishes.map((dish) => dish.id))
      : null;
    const cleaned: Record<string, number> = {};
    for (const [id, value] of Object.entries(next)) {
      const qty = Math.min(9, Math.max(0, Math.floor(Number(value) || 0)));
      if (qty > 0 && (!validDishIds || validDishIds.has(id))) {
        cleaned[id] = qty;
      }
    }
    cartRef.current = cleaned;
    setCart(cleaned);
    writeCart(cleaned);
  }, []);

  const commitFavorites = useCallback((next: Iterable<string>) => {
    const currentMenu = menuRef.current;
    const validDishIds = currentMenu
      ? new Set(currentMenu.dishes.map((dish) => dish.id))
      : null;
    const cleaned = new Set<string>();
    for (const id of next) {
      if (id && (!validDishIds || validDishIds.has(id))) cleaned.add(id);
    }
    favoritesRef.current = cleaned;
    setFavorites(cleaned);
    writeFavorites(cleaned);
  }, []);

  const addDishToCart = useCallback(
    (
      dishId: string,
      requested: number
    ): {
      added: number;
      total: number;
      limitReached: boolean;
      dish: Dish | null;
    } => {
      const dish =
        menuRef.current?.dishes.find((item) => item.id === dishId) || null;
      if (!dish) {
        return { added: 0, total: 0, limitReached: false, dish: null };
      }
      const qty = Math.max(1, Math.floor(Number(requested) || 1));
      const current = cartRef.current[dishId] || 0;
      const active = getActiveOrder(ordersRef.current);
      const activeQty = active
        ? active.items.reduce(
            (total, item) => total + (item.id === dishId ? item.qty : 0),
            0
          )
        : 0;
      const room = Math.max(0, 9 - current - activeQty);
      const added = Math.min(qty, room);
      const total = current + added;
      if (added > 0) {
        commitCart({ ...cartRef.current, [dishId]: total });
      }
      return { added, total, limitReached: added < qty, dish };
    },
    [commitCart]
  );

  /* ---------------------------------------------------------------------- */
  /* 菜单 / 订单同步                                                         */
  /* ---------------------------------------------------------------------- */

  const applyMenuData = useCallback(
    (raw: unknown): { changed: boolean; removedFromCart: number } => {
      const stamp = payloadServerTime(raw);
      if (isStaleServerTime(latestMenuServerTimeRef.current, stamp)) {
        return { changed: false, removedFromCart: 0 };
      }
      const next = normalizeMenuPayload(raw);
      if (Number.isFinite(stamp)) latestMenuServerTimeRef.current = stamp;
      const signature = menuSignature(next);
      if (menuRef.current && signature === menuSignatureRef.current) {
        return { changed: false, removedFromCart: 0 };
      }

      menuRef.current = next;
      menuSignatureRef.current = signature;
      setMenu(next);

      const dishIds = new Set(next.dishes.map((dish) => dish.id));

      let removedFromCart = 0;
      for (const id of Object.keys(cartRef.current)) {
        if (!dishIds.has(id)) removedFromCart += 1;
      }
      if (removedFromCart > 0) {
        const nextCart: Record<string, number> = {};
        for (const [id, qty] of Object.entries(cartRef.current)) {
          if (dishIds.has(id)) nextCart[id] = qty;
        }
        commitCart(nextCart);
      }

      let favoritesChanged = false;
      const nextFavorites = new Set<string>();
      for (const id of favoritesRef.current) {
        if (dishIds.has(id)) nextFavorites.add(id);
        else favoritesChanged = true;
      }
      if (favoritesChanged) commitFavorites(nextFavorites);

      return { changed: true, removedFromCart };
    },
    [commitCart, commitFavorites]
  );

  const applyOrdersData = useCallback(
    (
      nextOrders: ReadonlyArray<Order>,
      options: { skipIfSame?: boolean; serverTime?: string } = {}
    ) => {
      const stamp = serverTimeMs(options.serverTime);
      if (isStaleServerTime(latestOrdersServerTimeRef.current, stamp)) {
        return;
      }
      if (Number.isFinite(stamp)) latestOrdersServerTimeRef.current = stamp;

      const next = sortOrders(nextOrders);
      const previous = ordersRef.current;

      if (
        options.skipIfSame &&
        orderSignature(previous) === orderSignature(next)
      ) {
        return;
      }

      const effects: OrderTransitionEffect[] = [];
      const previousActive = getActiveOrder(previous);
      const previousAfter = previousActive
        ? next.find((order) => order.id === previousActive.id) || null
        : null;

      if (
        previousActive &&
        previousAfter &&
        previousAfter.status !== previousActive.status
      ) {
        if (previousAfter.status === 'accepted') {
          effects.push({
            type: 'toast',
            message: '大厨接单啦，马上就开火。',
            tone: 'heart'
          });
        } else if (previousAfter.status === 'cooking') {
          effects.push({
            type: 'toast',
            message: '厨房里已经香起来啦。',
            tone: 'heart'
          });
        } else if (previousAfter.status === 'done') {
          effects.push({ type: 'celebrate', order: previousAfter });
        } else if (previousAfter.status === 'cancelled') {
          if (previousAfter.cancelledBy === 'chef') {
            const reason = previousAfter.cancelReason
              ? `：${previousAfter.cancelReason}`
              : '，要不要重新点一份？';
            effects.push({
              type: 'toast',
              message: `大厨取消了这一单${reason}`,
              tone: 'heart',
              duration: 5000
            });
          } else {
            effects.push({
              type: 'toast',
              message: '这一单已经取消啦。',
              tone: 'info'
            });
          }
        }
      }

      ordersRef.current = next;
      setOrders(next);

      for (const effect of effects) {
        if (effect.type === 'toast') {
          pushToast(effect.message, effect.tone, effect.duration);
        } else {
          clearToasts();
          setCelebration(effect.order);
        }
      }
    },
    [clearToasts, pushToast]
  );

  const handleOrderRecordUpdated = useCallback(
    (updated: Order) => {
      const next = ordersRef.current.map((order) =>
        order.id === updated.id ? updated : order
      );
      applyOrdersData(next);
    },
    [applyOrdersData]
  );

  const syncOrdersSilently = useCallback(async (): Promise<boolean> => {
    try {
      const data = await api.getState();
      if (data && Array.isArray(data.orders)) {
        applyOrdersData(data.orders, {
          skipIfSame: true,
          serverTime: data.serverTime
        });
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [applyOrdersData]);

  const syncMenuSilently = useCallback(async (): Promise<boolean> => {
    try {
      const data = await api.getMenu();
      applyMenuData(data);
      return true;
    } catch {
      return false;
    }
  }, [applyMenuData]);

  const syncAll = useCallback(async (): Promise<boolean> => {
    if (syncingRef.current) return false;
    syncingRef.current = true;
    lastSyncAtRef.current = Date.now();
    let ok = false;
    try {
      const [menuData, stateData] = await Promise.all([
        api.getMenu(),
        api.getState()
      ]);
      applyMenuData(menuData);
      if (stateData && Array.isArray(stateData.orders)) {
        applyOrdersData(stateData.orders, {
          skipIfSame: true,
          serverTime: stateData.serverTime
        });
      }
      ok = true;
    } catch {
      // 连接状态由 SSE Hook 与离线轮询继续管理。
    } finally {
      syncingRef.current = false;
    }
    return ok;
  }, [applyMenuData, applyOrdersData]);

  const handleManualSync = useCallback(async () => {
    if (manualSyncing || syncingRef.current) return;
    setManualSyncing(true);
    const ok = await syncAll();
    setManualSyncing(false);
    pushToast(
      ok ? '订单和菜单已刷新。' : '刷新失败，请检查网络后再试。',
      ok ? 'success' : 'info'
    );
  }, [manualSyncing, pushToast, syncAll]);

  /* ---------------------------------------------------------------------- */
  /* 首次加载                                                                */
  /* ---------------------------------------------------------------------- */

  const boot = useCallback(async (): Promise<void> => {
    bootRequestRef.current += 1;
    const requestId = bootRequestRef.current;
    setBootStatus('loading');
    setBootError('');

    try {
      const [menuData, stateData] = await Promise.all([
        api.getMenu(),
        api.getState()
      ]);
      if (requestId !== bootRequestRef.current) return;

      if (
        !menuData ||
        !Array.isArray(menuData.categories) ||
        !Array.isArray(menuData.dishes)
      ) {
        throw new Error('菜单数据格式不正确。');
      }
      if (!stateData || !Array.isArray(stateData.orders)) {
        throw new Error('订单数据格式不正确。');
      }

      const nextMenu = normalizeMenuPayload(menuData);
      const nextOrders = sortOrders(stateData.orders);
      const menuStamp = serverTimeMs(menuData.serverTime);
      if (Number.isFinite(menuStamp)) {
        latestMenuServerTimeRef.current = menuStamp;
      }
      const ordersStamp = serverTimeMs(stateData.serverTime);
      if (Number.isFinite(ordersStamp)) {
        latestOrdersServerTimeRef.current = ordersStamp;
      }
      menuRef.current = nextMenu;
      menuSignatureRef.current = menuSignature(nextMenu);
      ordersRef.current = nextOrders;
      setMenu(nextMenu);
      setOrders(nextOrders);
      commitFavorites(readFavorites());
      commitCart(readCart());
      setSseUnsupported(false);
      lastSyncAtRef.current = Date.now();
      setNow(new Date());
      setBootStatus('ready');
      setBootError('');
    } catch (error) {
      if (requestId !== bootRequestRef.current) return;
      setBootStatus('error');
      setBootError(
        error instanceof Error ? error.message : '没有连上小食堂服务。'
      );
    }
  }, [commitCart, commitFavorites]);

  syncAllRef.current = syncAll;

  /* ---------------------------------------------------------------------- */
  /* SSE 实时订阅                                                            */
  /* ---------------------------------------------------------------------- */

  const connection = useServerEvents({
    enabled: booted,
    onOrders: (payload) => {
      applyOrdersData(payload.orders, {
        skipIfSame: true,
        serverTime: payload.serverTime
      });
    },
    onMenu: (payload) => {
      const result = applyMenuData(payload);
      if (!result.changed) return;
      if (result.removedFromCart > 0) {
        pushToast(
          `菜单更新了，已选里有 ${result.removedFromCart} 道菜被拿掉了。`,
          'info',
          4500
        );
      } else {
        pushToast('菜单更新了，看看有没有新菜。', 'info');
      }
    },
    onOpen: () => {
      if (Date.now() - lastSyncAtRef.current < 1500) return;
      void syncAllRef.current();
    },
    onUnsupported: () => {
      setSseUnsupported(true);
    }
  });

  /* ---------------------------------------------------------------------- */
  /* 派生数据                                                                */
  /* ---------------------------------------------------------------------- */

  const dishMap = useMemo(
    () => new Map((menu?.dishes ?? []).map((dish) => [dish.id, dish])),
    [menu]
  );

  const categoryNameMap = useMemo(
    () =>
      new Map(
        (menu?.categories ?? []).map((category) => [category.id, category.name])
      ),
    [menu]
  );

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const dish of menu?.dishes ?? []) {
      counts.set(dish.category, (counts.get(dish.category) || 0) + 1);
    }
    return counts;
  }, [menu]);

  const categoryGroups = useMemo(() => {
    const available = (menu?.categories ?? [])
      .map((category, index) => ({
        category,
        index,
        count: categoryCounts.get(category.id) || 0
      }))
      .filter((item) => item.count > 0)
      .sort((a, b) => b.count - a.count || a.index - b.index);
    return {
      primary: available.slice(0, 2).map((item) => item.category),
      hidden: available.slice(2).map((item) => item.category)
    };
  }, [categoryCounts, menu]);

  const cartLines = useMemo(
    () => buildCartLines(cart, dishMap),
    [cart, dishMap]
  );
  const cartItemsCount = cartCount(cartLines);
  const cartMinutes = estimateCartMinutes(cartLines);

  const selectedDish = selectedDishId
    ? dishMap.get(selectedDishId) || null
    : null;

  const activeOrder = useMemo(() => getActiveOrder(orders), [orders]);
  const recordOrder = useMemo(
    () =>
      recordOrderId
        ? orders.find((order) => order.id === recordOrderId) ?? null
        : null,
    [orders, recordOrderId]
  );

  useEffect(() => {
    if (recordOrder?.status === 'cancelled') {
      setRecordOrderId(null);
    }
  }, [recordOrder]);

  const filteredDishes = useMemo(() => {
    if (!menu) return [];
    const terms = filter.query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    return menu.dishes.filter((dish) => {
      if (filter.category !== 'all' && dish.category !== filter.category) {
        return false;
      }
      if (filter.favOnly && !favorites.has(dish.id)) return false;
      if (terms.length > 0) {
        const haystack = [
          dish.name,
          dish.tag,
          dish.description,
          dish.difficulty,
          categoryNameMap.get(dish.category) || '',
          dish.emoji
        ]
          .join(' ')
          .toLowerCase();
        if (!terms.every((term) => haystack.includes(term))) return false;
      }
      return true;
    });
  }, [categoryNameMap, favorites, filter, menu]);

  const favoriteCount = useMemo(() => {
    let count = 0;
    for (const id of favorites) {
      if (dishMap.has(id)) count += 1;
    }
    return count;
  }, [dishMap, favorites]);

  const selectedDishCategoryName = selectedDish
    ? categoryNameMap.get(selectedDish.category) || selectedDish.category
    : '';

  const aiPickDisabled = !booted || (menu?.dishes.length ?? 0) === 0;
  const hasRail = Boolean(booted && activeOrder);
  const hasCart = booted && cartItemsCount > 0;
  const showCartSheet =
    sheetOpen && (cartItemsCount > 0 || submitting);
  const anyModal = Boolean(
    selectedDish ||
      showCartSheet ||
      confirmRequest ||
      celebration ||
      inviteOpen ||
      aiPickOpen ||
      recordOrder ||
      shareRecipeOpen
  );

  let displayConnection: ServerConnectionState = 'connecting';
  if (bootStatus === 'error') displayConnection = 'offline';
  else if (booted) {
    displayConnection = connection === 'idle' ? 'connecting' : connection;
  }

  const connectionText =
    displayConnection === 'online'
      ? '实时同步'
      : displayConnection === 'offline'
        ? sseUnsupported
          ? '定时同步'
          : '重连中…'
        : '连接中';

  const connectionTitle =
    displayConnection === 'online'
      ? '已连接，订单和菜单会实时同步'
      : displayConnection === 'offline'
        ? sseUnsupported
          ? '实时推送不可用，正在定时同步订单和菜单'
          : '连接暂时断开了，正在自动重连'
        : '正在连接小食堂服务';

  const menuSummary = !menu
    ? '正在打开菜单…'
    : menu.dishes.length > 0
      ? `${menu.dishes.length} 道菜`
      : '菜单还在准备中。';

  const primaryCategories = categoryGroups.primary;
  const hiddenCategories = categoryGroups.hidden;
  const activeHiddenCategory =
    hiddenCategories.find((category) => category.id === filter.category) ?? null;

  const resultParts: string[] = [];
  const trimmedQuery = filter.query.trim();
  const activeCategory =
    menu && filter.category !== 'all'
      ? menu.categories.find((category) => category.id === filter.category) ||
        null
      : null;
  if (trimmedQuery) resultParts.push(`搜索「${trimmedQuery}」`);
  if (activeCategory) resultParts.push(activeCategory.name);
  if (filter.favOnly) resultParts.push('只看收藏');

  const emptyInfo = getEmptyStateInfo({
    menu,
    filter,
    favoriteCount
  });

  const appClassName = [
    'order-app',
    hasCart ? 'has-cart' : '',
    showCartSheet && !cartSheetClosing ? 'cart-sheet-open' : '',
    anyModal ? 'is-locked' : ''
  ]
    .filter(Boolean)
    .join(' ');

  /* ---------------------------------------------------------------------- */
  /* Effects                                                                 */
  /* ---------------------------------------------------------------------- */

  useEffect(() => {
    void boot();
    return () => {
      bootRequestRef.current += 1;
    };
  }, [boot]);

  useEffect(() => {
    if (!menu) return;
    setFilter((previous) => {
      if (
        previous.category !== 'all' &&
        !menu.categories.some((category) => category.id === previous.category)
      ) {
        return { ...previous, category: 'all' };
      }
      return previous;
    });
  }, [menu]);

  useEffect(() => {
    if (!menu || !selectedDishId) return;
    if (!menu.dishes.some((dish) => dish.id === selectedDishId)) {
      setSelectedDishId(null);
      pushToast('这道菜刚刚从菜单里移除了。', 'info');
    }
  }, [menu, pushToast, selectedDishId]);

  useEffect(() => {
    if (!sheetOpen || submitting) return;
    if (cartLines.length === 0) {
      setSheetOpen(false);
      setCartSheetClosing(false);
      setSheetError('');
      setAiPick(null);
    }
  }, [cartLines.length, sheetOpen, submitting]);

  useEffect(() => {
    if (!showCartSheet) setCartSheetClosing(false);
  }, [showCartSheet]);

  useEffect(() => {
    if (!booted || !openCartOnBootRef.current) return;
    openCartOnBootRef.current = false;
    if (cartItemsCount > 0) {
      setCartSheetClosing(false);
      setSheetOpen(true);
      pushToast('上次点的菜已经放进来了，看看要不要调整。', 'info');
    }
    const url = new URL(window.location.href);
    url.searchParams.delete('cart');
    window.history.replaceState(
      null,
      '',
      `${url.pathname}${url.search}${url.hash}`
    );
  }, [booted, cartItemsCount, pushToast]);

  useEffect(() => {
    if (!showCartSheet) {
      sheetIdentityRef.current = null;
      return;
    }
    if (submitting) return;
    const identity = activeOrder ? `add:${activeOrder.id}` : 'new';
    const previousIdentity = sheetIdentityRef.current;
    if (previousIdentity !== null && previousIdentity !== identity) {
      setSheetError(
        identity === 'new'
          ? '刚刚这一单结束了，要重新下一单吗？'
          : '已经有一单在进行中，可以加到那一单里。'
      );
    }
    sheetIdentityRef.current = identity;
  }, [activeOrder, showCartSheet, submitting]);

  useEffect(() => {
    if (orderFocusSignal === 0) return undefined;
    // 等关闭购物车抽屉的焦点归还逻辑跑完，再把焦点交给新订单卡片。
    const frame = window.requestAnimationFrame(() => {
      const card = document.getElementById('active-order-card');
      if (!card) return;
      card.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start'
      });
      card.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [orderFocusSignal]);

  useEffect(() => {
    if (!booted || connection !== 'offline') return undefined;
    const timer = window.setInterval(() => {
      void syncAllRef.current();
    }, 7000);
    return () => window.clearInterval(timer);
  }, [booted, connection]);

  useEffect(() => {
    const handleFocus = () => {
      setNow(new Date());
      if (!booted) return;
      if (Date.now() - lastSyncAtRef.current < 1500) return;
      void syncAllRef.current();
    };
    const handleVisibility = () => {
      if (!document.hidden) handleFocus();
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [booted]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const active = getActiveOrder(orders);
    let title = BASE_TITLE;
    if (active) {
      if (active.status === 'pending') title = '等待接单 · HelloKitchen';
      else if (active.status === 'accepted') title = '大厨已接单 · HelloKitchen';
      else if (active.status === 'cooking') title = '正在烹饪 · HelloKitchen';
    }
    document.title = title;
  }, [orders]);

  useEffect(
    () => () => {
      document.title = BASE_TITLE;
    },
    []
  );

  useEffect(() => {
    if (!anyModal) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [anyModal]);

  useEffect(() => {
    if (!highlight) return undefined;
    const card = document.getElementById(`dish-card-${highlight.id}`);
    if (card) {
      card.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'center'
      });
    }
    const timer = window.setTimeout(() => setHighlight(null), 1800);
    return () => window.clearTimeout(timer);
  }, [highlight]);

  /* ---------------------------------------------------------------------- */
  /* 交互：菜品 / 购物车                                                     */
  /* ---------------------------------------------------------------------- */

  const handleAddDish = (dishId: string) => {
    const result = addDishToCart(dishId, 1);
    if (result.added === 0 && result.limitReached && result.dish) {
      pushToast(`${result.dish.name} 每道最多点 9 份哦。`, 'info');
    }
  };

  const handleDecrementDish = (dishId: string) => {
    const current = cartRef.current[dishId] || 0;
    if (current <= 0) return;
    const next = { ...cartRef.current };
    if (current <= 1) delete next[dishId];
    else next[dishId] = current - 1;
    commitCart(next);
  };

  const handleToggleFavorite = (dishId: string) => {
    const dish =
      menuRef.current?.dishes.find((item) => item.id === dishId) || null;
    if (!dish) return;
    const next = new Set(favoritesRef.current);
    if (next.has(dishId)) {
      next.delete(dishId);
      pushToast(`已取消收藏：${dish.name}`, 'info');
    } else {
      next.add(dishId);
      pushToast(`已收藏：${dish.name}`, 'heart');
    }
    commitFavorites(next);
  };

  const handleOpenDetail = (dishId: string) => {
    if (!menuRef.current?.dishes.some((dish) => dish.id === dishId)) return;
    setSelectedDishId(dishId);
  };

  const handleCloseDetail = () => setSelectedDishId(null);

  const handleDetailAdd = (quantity: number) => {
    if (!selectedDish) return;
    const result = addDishToCart(selectedDish.id, quantity);
    if (result.added === 0) {
      if (result.limitReached) {
        pushToast(`${selectedDish.name} 每道最多点 9 份哦。`, 'info');
      }
      return;
    }
    if (result.limitReached) {
      pushToast(
        `每道最多 9 份，${selectedDish.name} 已加到 ${result.total} 份。`,
        'info'
      );
      return;
    }
    const active = getActiveOrder(ordersRef.current);
    if (active) {
      pushToast(
        `已选好，确认后会并进订单 #${active.number}。`,
        'heart'
      );
    } else {
      pushToast(
        `已选好：${selectedDish.name} ×${result.added}。`,
        'success'
      );
    }
  };

  const handleOpenSheet = () => {
    if (!booted || submittingRef.current) return;
    if (Object.keys(cartRef.current).length === 0) return;
    setSheetError('');
    setCartSheetClosing(false);
    setSheetOpen(true);
  };

  const handleCloseSheet = () => {
    if (submittingRef.current) return;
    setSheetOpen(false);
    setCartSheetClosing(false);
    setSheetError('');
    setAiPick(null);
  };

  const handleSheetIncrement = (dishId: string) => {
    if (submittingRef.current) return;
    handleAddDish(dishId);
  };

  const handleSheetDecrement = (dishId: string) => {
    if (submittingRef.current) return;
    handleDecrementDish(dishId);
  };

  const handleSheetRemove = (dishId: string) => {
    if (submittingRef.current) return;
    const next = { ...cartRef.current };
    delete next[dishId];
    commitCart(next);
  };

  const handleSheetClear = () => {
    if (submittingRef.current) return;
    commitCart({});
    pushToast('已选的菜已经清空。', 'info');
  };

  const handleNoteChange = (value: string) => {
    if (submittingRef.current) return;
    setNote(value.slice(0, 200));
  };

  const handleServeChange = (minutes: ServeAfterMinutes) => {
    if (submittingRef.current) return;
    setServeAfterMinutes(minutes);
  };

  /* ---------------------------------------------------------------------- */
  /* 交互：筛选 / 搜索 / 随机                                                */
  /* ---------------------------------------------------------------------- */

  const handleSelectCategory = (categoryId: string) => {
    const currentMenu = menuRef.current;
    if (!currentMenu) return;
    if (
      categoryId !== 'all' &&
      !currentMenu.categories.some((category) => category.id === categoryId)
    ) {
      return;
    }
    setFilter((previous) =>
      previous.category === categoryId
        ? previous
        : { ...previous, category: categoryId }
    );
    setShowMoreCategories(false);
  };

  const handleToggleFavFilter = () => {
    setFilter((previous) => ({ ...previous, favOnly: !previous.favOnly }));
  };

  const handleSearchChange = (value: string) => {
    setFilter((previous) => ({ ...previous, query: value }));
  };

  const handleClearSearch = () => {
    setFilter((previous) =>
      previous.query === '' ? previous : { ...previous, query: '' }
    );
    searchInputRef.current?.focus();
  };

  const handleResetFilters = () => {
    setFilter(EMPTY_FILTER);
    setShowMoreCategories(false);
  };

  const handleOpenAiPick = () => {
    if (aiPickDisabled) return;
    setAiPickOpen(true);
  };

  const handleAiApply = (payload: AiRecommendResponse) => {
    const currentMenu = menuRef.current;
    setAiPickOpen(false);
    if (!currentMenu) {
      pushToast('菜单还没准备好，稍后再试一次。', 'info');
      return;
    }

    const active = getActiveOrder(ordersRef.current);
    const activeQty: Record<string, number> = {};
    if (active) {
      for (const item of active.items) {
        activeQty[item.id] = (activeQty[item.id] || 0) + (Number(item.qty) || 0);
      }
    }

    const nextCart: Record<string, number> = {};
    const picked: Array<{ dishId: string; name: string; reason: string }> = [];
    let skipped = 0;
    for (const recommendation of payload.recommendations) {
      const dish = currentMenu.dishes.find(
        (entry) => entry.id === recommendation.dishId
      );
      if (!dish || (activeQty[dish.id] || 0) >= 9) {
        skipped += 1;
        continue;
      }
      nextCart[dish.id] = 1;
      picked.push({
        dishId: dish.id,
        name: dish.name,
        reason: recommendation.reason
      });
    }

    if (picked.length === 0) {
      pushToast('AI 选的菜现在没有可下单的了，换一个要求再试试吧。', 'info');
      return;
    }

    const summary =
      payload.summary.trim() || `帮你从今天的菜单里选了 ${picked.length} 道菜。`;
    commitCart(nextCart);
    setAiPick({ summary, items: picked });
    setSheetError('');
    setCartSheetClosing(false);
    setSheetOpen(true);
    setHighlight(
      picked.length === 1
        ? { id: picked[0].dishId, key: Date.now() }
        : null
    );
    pushToast(
      skipped > 0
        ? `AI 选好了菜，有 ${skipped} 道菜这次没加进来。`
        : `AI 选好了 ${picked.length} 道菜，已经放进已选。`,
      'heart',
      4200
    );
  };

  const refreshMenuManual = async () => {
    try {
      const data = await api.getMenu();
      const result = applyMenuData(data);
      pushToast(
        result.changed ? '菜单已经刷新。' : '菜单还是最新的。',
        'success'
      );
    } catch (error) {
      pushToast(
        error instanceof Error
          ? error.message
          : '菜单没有刷新成功，再试一次吧。',
        'info'
      );
    }
  };

  const handleEmptyAction = (action: 'refresh-menu' | 'reset-filters') => {
    if (action === 'reset-filters') {
      handleResetFilters();
      return;
    }
    void refreshMenuManual();
  };

  const completeSubmission = (mode: SubmissionMode, resolvedOrder?: Order) => {
    pendingSubmissionRef.current = null;
    clearPendingSubmissionStorage();
    commitCart({});
    setNote('');
    setServeAfterMinutes(0);
    setSheetError('');
    setAiPick(null);
    setSheetOpen(false);
    setCartSheetClosing(false);
    submittingRef.current = false;
    setSubmitting(false);

    let message: string;
    if (resolvedOrder?.status === 'done') {
      message = '这一单已经开饭啦，已选的菜已经清空。';
    } else if (resolvedOrder?.status === 'cancelled') {
      message = '这一单已经取消啦，已选的菜已经清空。';
    } else {
      message =
        mode === 'add'
          ? '加菜成功，大厨已经看到啦。'
          : '订单已送到厨房，等大厨接单吧。';
    }
    pushToast(message, 'success');
    if (mode === 'new') {
      setOrderFocusSignal((value) => value + 1);
    }
  };

  /* ---------------------------------------------------------------------- */
  /* 交互：下单 / 加菜                                                       */
  /* ---------------------------------------------------------------------- */

  const handleSubmitOrder = async () => {
    if (submittingRef.current) return;

    const currentMenu = menuRef.current;
    const currentDishMap = new Map(
      (currentMenu?.dishes ?? []).map((dish) => [dish.id, dish])
    );
    const lines = buildCartLines(cartRef.current, currentDishMap);
    if (lines.length === 0) {
      setSheetOpen(false);
      return;
    }

    const active = getActiveOrder(ordersRef.current);
    const items = lines.map(({ dish, qty }) => ({ id: dish.id, qty }));
    const submittedNote = note.trim();
    const attempt = buildSubmissionAttempt(
      active,
      items,
      submittedNote,
      serveAfterMinutes,
      ordersRef.current
    );

    // 上一次请求可能已在服务端成功，只是响应没回来。先对账；无法确认时
    // 不让用户直接再点一次“加菜”，否则会把同一份菜重复加入活动订单。
    if (pendingSubmissionRef.current) {
      const pending = pendingSubmissionRef.current;
      if (!pendingMatchesCurrentCart(pending, attempt)) {
        pendingSubmissionRef.current = null;
        clearPendingSubmissionStorage();
      } else {
        const immediate = resolveSubmissionAttempt(pending, ordersRef.current);
        if (immediate) {
          completeSubmission(pending.mode, immediate);
          return;
        }
        submittingRef.current = true;
        setSubmitting(true);
        setSheetError('');
        const synced = await syncOrdersSilently();
        const resolved = resolveSubmissionAttempt(pending, ordersRef.current);
        if (resolved) {
          completeSubmission(pending.mode, resolved);
          return;
        }
        submittingRef.current = false;
        setSubmitting(false);
        if (!synced) {
          setSheetError('上一单的结果还没有确认，请检查网络后再试一次。');
          return;
        }
        pendingSubmissionRef.current = null;
        clearPendingSubmissionStorage();
        setSheetError('刚才的提交没有生效，请再点一次提交。');
        return;
      }
    }

    // 活动订单已有的份数也算进“每道最多 9 份”，避免发出必然 400 的加菜请求。
    if (active) {
      for (const item of items) {
        const activeQty = active.items.reduce(
          (total, orderItem) => total + (orderItem.id === item.id ? orderItem.qty : 0),
          0
        );
        if (activeQty + item.qty > 9) {
          const dish = currentDishMap.get(item.id);
          setSheetError(
            `${dish?.name ?? '这道菜'} 每道最多点 9 份，当前这一单里已经有 ${activeQty} 份了。`
          );
          return;
        }
      }
    }

    submittingRef.current = true;
    setSubmitting(true);
    setSheetError('');

    try {
      const payload = active
        ? await api.addOrderItems(active.id, { items })
        : await api.createOrder({
            items,
            note: submittedNote,
            serveAfterMinutes
          });

      applyOrdersData(payload.orders, { serverTime: payload.serverTime });
      completeSubmission(attempt.mode, payload.order);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined;
      const ambiguous = isAmbiguousSubmissionError(error);

      let resolved = resolveSubmissionAttempt(attempt, ordersRef.current);
      let synced = true;
      if (!resolved) {
        synced = await syncOrdersSilently();
        resolved = resolveSubmissionAttempt(attempt, ordersRef.current);
      }
      if (resolved) {
        completeSubmission(attempt.mode, resolved);
        return;
      }
      if (ambiguous && !synced) {
        pendingSubmissionRef.current = attempt;
        persistPendingSubmission(attempt);
      }

      if (code === 'ACTIVE_ORDER_EXISTS') {
        setSheetError('已经有一单在进行中，可以加到那一单里。');
      } else if (
        code === 'ORDER_NOT_ACTIVE' ||
        code === 'ORDER_NOT_FOUND'
      ) {
        setSheetError('这一单刚刚结束了，要重新下一单吗？');
      } else if (code === 'UNKNOWN_DISH') {
        await syncMenuSilently();
        setSheetError('有菜品刚刚从菜单里移除了，请重新确认这一单。');
      } else {
        setSheetError(
          error instanceof Error
            ? error.message
            : '下单没有成功，再试一次吧。'
        );
      }
      if (ambiguous && !synced) {
        // 提交结果无法确认时，立即给出“先确认、不要重复提交”的提示；
        // 下一次点击还会先对账，而不是直接再加菜/新下单。
        setSheetError('上一单的结果还没有确认，请检查网络后再试一次。');
      }
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  /* ---------------------------------------------------------------------- */
  /* 交互：取消 / 历史复用                                                   */
  /* ---------------------------------------------------------------------- */

  const performCancelOrder = async (orderId: string) => {
    if (actionBusyRef.current) return;
    actionBusyRef.current = true;
    setActionBusy(true);
    try {
      const payload = await api.updateOrder(orderId, {
        action: 'cancel',
        by: 'customer'
      });
      if (payload && Array.isArray(payload.orders)) {
        applyOrdersData(payload.orders, { serverTime: payload.serverTime });
      } else {
        await syncOrdersSilently();
      }
    } catch (error) {
      pushToast(
        error instanceof Error ? error.message : '取消失败，再试一次吧。',
        'info'
      );
      if (
        error instanceof ApiError &&
        (error.status === 409 || error.status === 404)
      ) {
        await syncOrdersSilently();
      }
    } finally {
      actionBusyRef.current = false;
      setActionBusy(false);
    }
  };

  const askCancelOrder = (orderId: string) => {
    if (actionBusyRef.current) return;
    const order =
      ordersRef.current.find((item) => item.id === orderId) ||
      getActiveOrder(ordersRef.current);
    if (!order) return;
    if (order.status !== 'pending') {
      pushToast('大厨已经接单，这一单取消不了啦。', 'info');
      return;
    }
    setConfirmRequest((previous) =>
      previous || {
        title: '取消这一单？',
        text: `订单 #${order.number} 还没被接单，取消后大厨就不会做了；之后可以重新点。`,
        okText: '取消这一单',
        cancelText: '再等等',
        danger: true,
        onOk: () => performCancelOrder(order.id),
        fallbackFocusSelector: '#menuTitle'
      }
    );
  };

  const handleBrowseMenu = () => {
    const menuElement = document.getElementById('menu');
    if (!menuElement) return;
    menuElement.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start'
    });
  };

  /* ---------------------------------------------------------------------- */
  /* 渲染                                                                    */
  /* ---------------------------------------------------------------------- */

  return (
    <div
      className={`page-shell theme-order order-page${enterClass ? ` ${enterClass}` : ''}`}
      ref={pageRef}
    >
      <div className={appClassName}>
        {bootStatus !== 'error' ? (
          <a className="skip-link" href="#menu">
            跳到今日菜单
          </a>
        ) : null}

        <div className="order-page-content">
        <header className="masthead">
          <div className="masthead-inner">
            <Link
              className="brand"
              to="/"
              data-testid="brand-home-link"
            >
              <span className="brand-mark" aria-hidden="true">
                <BrandMark />
              </span>
              <span className="brand-copy">
                <strong>HelloKitchen</strong>
                <small>
                  {identity.tableName} ·{' '}
                  {identity.userName
                    ? identity.userName
                    : identity.role === 'member'
                      ? '长期码'
                      : '临时码'}
                </small>
              </span>
            </Link>

            <nav className="order-nav" aria-label="点餐导航">
              <button
                className="order-nav-link"
                type="button"
                id="shareRecipeButton"
                onClick={() => setShareRecipeOpen(true)}
                data-testid="share-recipe-button"
              >
                分享菜谱
              </button>
              {identity.role === 'member' ? (
                <button
                  className="order-nav-link"
                  type="button"
                  onClick={() => setInviteOpen(true)}
                  data-testid="invite-button"
                >
                  邀请朋友
                </button>
              ) : null}
              <Link
                className="order-nav-link"
                to="/history"
                state={{ enterFrom: 'right' }}
                data-testid="history-link"
              >
                点过的菜
              </Link>
              {canSwitchKitchen ? (
                <Link
                  className="order-nav-link order-nav-switch"
                  to="/kitchen"
                  data-testid="switch-kitchen-link"
                >
                  切到后厨
                </Link>
              ) : null}
              <button
                className="order-nav-link"
                type="button"
                onClick={() => void onLogout()}
                data-testid="order-logout"
              >
                切换账号
              </button>
            </nav>

            <div className="masthead-side">
              <button
                className={`connection${manualSyncing ? ' is-syncing' : ''}`}
                type="button"
                data-state={displayConnection}
                onClick={() => void handleManualSync()}
                disabled={manualSyncing}
                aria-label={`${connectionTitle}。点击刷新订单和菜单`}
                data-testid="connection-status"
              >
                <i className="connection-dot" aria-hidden="true" />
                <span aria-live="polite">{connectionText}</span>
                <Icon name="refresh" className="connection-refresh" />
              </button>
              <span className="date-stamp" data-testid="date-stamp">
                {dateLabel(now)}
              </span>
            </div>
          </div>
        </header>

        <main id="main" className="stage">
          {bootStatus === 'error' ? (
            <div className="fatal-panel" data-testid="fatal-panel">
              <div className="fatal-card">
                <div className="fatal-art" aria-hidden="true">
                  🍳
                </div>
                <h1>食堂还没开张</h1>
                <p>
                  没有连上小食堂服务。请确认电脑上的食堂已经启动，然后再试一次。
                </p>
                {bootError ? <code>{bootError}</code> : null}
                <button
                  className="btn btn-primary"
                  type="button"
                  onClick={() => {
                    void boot();
                  }}
                  data-testid="retry-boot-button"
                >
                  <Icon name="refresh" /> 重新连接
                </button>
              </div>
            </div>
          ) : (
            <>
              {booted && connection === 'offline' ? (
                <div
                  className="offline-banner"
                  role="status"
                  data-testid="offline-banner"
                >
                  <Icon name="refresh" />
                  <span>
                    {sseUnsupported
                      ? '实时推送不可用，已改为定时同步订单和菜单。'
                      : '连接断开了，正在自动重连；订单和菜单可能稍有延迟。'}
                  </span>
                </div>
              ) : null}

              <div className={`layout${hasRail ? ' has-rail' : ''}`}>
                {hasRail ? (
                  <aside className="table-rail" aria-label="这一桌">
                    {activeOrder ? (
                      <ActiveOrderCard
                        order={activeOrder}
                        actionBusy={actionBusy}
                        onCancel={askCancelOrder}
                        onBrowse={handleBrowseMenu}
                        onOpenRecord={(order) => setRecordOrderId(order.id)}
                      />
                    ) : null}
                  </aside>
                ) : null}

                <section
                  className="menu-board"
                  id="menu"
                  aria-labelledby="menuTitle"
                >
                  <header className="menu-head">
                    <div>
                      <h2 id="menuTitle" tabIndex={-1} data-testid="menu-title">
                        今日菜单
                      </h2>
                      <p className="menu-summary" data-testid="menu-summary">
                        {menuSummary}
                      </p>
                    </div>
                    <button
                      className="btn btn-soft ai-pick-btn"
                      type="button"
                      disabled={aiPickDisabled}
                      onClick={handleOpenAiPick}
                      data-testid="ai-pick-button"
                    >
                      <AiMark className="ai-mark ai-pick-btn-mark" /> AI 帮我选
                    </button>
                  </header>

                  <div className="menu-tools">
                    <div className="search-box">
                      <label className="sr-only" htmlFor="searchInput">
                        搜索菜品
                      </label>
                      <span className="search-icon" aria-hidden="true">
                        <Icon name="search" />
                      </span>
                      <input
                        className="search-input"
                        id="searchInput"
                        type="search"
                        placeholder="搜菜名、味道、描述……"
                        autoComplete="off"
                        spellCheck={false}
                        enterKeyHint="search"
                        value={filter.query}
                        onChange={(event) =>
                          handleSearchChange(event.target.value)
                        }
                        onKeyDown={(event) => {
                          if (event.key === 'Escape' && filter.query) {
                            event.preventDefault();
                            event.stopPropagation();
                            handleClearSearch();
                          }
                        }}
                        ref={searchInputRef}
                        data-testid="search-input"
                      />
                      {filter.query ? (
                        <button
                          className="search-clear"
                          type="button"
                          aria-label="清空搜索"
                          onClick={handleClearSearch}
                          data-testid="search-clear-button"
                        >
                          <Icon name="close" />
                        </button>
                      ) : null}
                    </div>

                    <button
                      className={`fav-filter${
                        filter.favOnly ? ' is-active' : ''
                      }`}
                      type="button"
                      aria-pressed={filter.favOnly}
                      onClick={handleToggleFavFilter}
                      data-testid="fav-filter-button"
                    >
                      <Icon name="heart" />
                      <span>只看收藏</span>
                      <span className="fav-count" data-testid="fav-count">
                        {favoriteCount}
                      </span>
                    </button>
                  </div>

                  <div
                    className="category-row"
                    id="categoryRow"
                    role="group"
                    aria-label="按分类筛选菜品"
                  >
                    {menu ? (
                      <>
                        <button
                          className={`cat-chip${
                            filter.category === 'all' ? ' is-active' : ''
                          }`}
                          type="button"
                          aria-pressed={filter.category === 'all'}
                          onClick={() => handleSelectCategory('all')}
                          data-testid="category-chip-all"
                        >
                          <span>全部</span>
                          <span className="cat-count">
                            {menu.dishes.length}
                          </span>
                        </button>
                        {primaryCategories.map((category) => {
                          const active = filter.category === category.id;
                          return (
                            <button
                              className={`cat-chip${
                                active ? ' is-active' : ''
                              }`}
                              type="button"
                              key={category.id}
                              aria-pressed={active}
                              onClick={() =>
                                handleSelectCategory(category.id)
                              }
                              data-testid={`category-chip-${category.id}`}
                            >
                              <span className="cat-emoji" aria-hidden="true">
                                {category.emoji || '🍽️'}
                              </span>
                              <span>{category.name}</span>
                              <span className="cat-count">
                                {categoryCounts.get(category.id) || 0}
                              </span>
                            </button>
                          );
                        })}
                        {hiddenCategories.length > 0 ? (
                          <button
                            className={`cat-chip cat-more${
                              activeHiddenCategory ? ' is-active' : ''
                            }${showMoreCategories ? ' is-open' : ''}`}
                            type="button"
                            aria-expanded={showMoreCategories}
                            aria-controls="categoryExtra"
                            onClick={() =>
                              setShowMoreCategories((open) => !open)
                            }
                            data-testid="category-more-button"
                          >
                            {activeHiddenCategory ? (
                              <>
                                <span
                                  className="cat-emoji"
                                  aria-hidden="true"
                                >
                                  {activeHiddenCategory.emoji || '🍽️'}
                                </span>
                                <span>{activeHiddenCategory.name}</span>
                                <span className="cat-count">
                                  {categoryCounts.get(
                                    activeHiddenCategory.id
                                  ) || 0}
                                </span>
                              </>
                            ) : (
                              <span>更多分类</span>
                            )}
                            <Icon
                              name="chevronDown"
                              className="cat-more-icon"
                            />
                          </button>
                        ) : null}
                      </>
                    ) : null}
                  </div>

                  {showMoreCategories && hiddenCategories.length > 0 ? (
                    <div
                      className="category-extra"
                      id="categoryExtra"
                      role="group"
                      aria-label="更多分类"
                      data-testid="category-extra-panel"
                    >
                      {hiddenCategories.map((category) => {
                        const active = filter.category === category.id;
                        return (
                          <button
                            className={`cat-chip${
                              active ? ' is-active' : ''
                            }`}
                            type="button"
                            key={category.id}
                            aria-pressed={active}
                            onClick={() =>
                              handleSelectCategory(category.id)
                            }
                            data-testid={`category-chip-${category.id}`}
                          >
                            <span className="cat-emoji" aria-hidden="true">
                              {category.emoji || '🍽️'}
                            </span>
                            <span>{category.name}</span>
                            <span className="cat-count">
                              {categoryCounts.get(category.id) || 0}
                            </span>
                          </button>
                        );
                      })}
                      <button
                        className="category-extra-close"
                        type="button"
                        onClick={() => setShowMoreCategories(false)}
                        data-testid="category-extra-close"
                      >
                        收起
                      </button>
                    </div>
                  ) : null}

                  {resultParts.length > 0 ? (
                    <div className="result-bar" data-testid="result-bar">
                      <span>
                        {resultParts.join(' · ')} · 共{' '}
                        <strong>{filteredDishes.length}</strong> 道
                      </span>
                      <button
                        className="text-btn"
                        type="button"
                        onClick={handleResetFilters}
                        data-testid="reset-filters-button"
                      >
                        清空筛选
                      </button>
                    </div>
                  ) : null}

                  {filteredDishes.length > 0 ? (
                    <div className="dish-grid" data-testid="dish-grid">
                      {filteredDishes.map((dish) => (
                        <DishCard
                          key={dish.id}
                          dish={dish}
                          qty={cart[dish.id] || 0}
                          favorited={favorites.has(dish.id)}
                          picked={highlight?.id === dish.id}
                          onOpen={handleOpenDetail}
                          onAdd={handleAddDish}
                          onDecrement={handleDecrementDish}
                          onToggleFavorite={handleToggleFavorite}
                        />
                      ))}
                    </div>
                  ) : (
                    <div
                      className="empty-state"
                      id="dishEmpty"
                      data-testid="dish-empty-state"
                    >
                      <div className="empty-icon" aria-hidden="true">
                        {emptyInfo.spinner ? (
                          <span className="spinner" />
                        ) : (
                          emptyInfo.glyph
                        )}
                      </div>
                      <h3>{emptyInfo.title}</h3>
                      {emptyInfo.buttons.length > 0 ? (
                        <div className="empty-actions">
                          {emptyInfo.buttons.map((button) => (
                            <button
                              className={`btn btn-${button.style}`}
                              type="button"
                              key={button.action}
                              onClick={() => handleEmptyAction(button.action)}
                              data-testid={
                                button.action === 'reset-filters'
                                  ? 'empty-reset-filters'
                                  : 'empty-refresh-menu'
                              }
                            >
                              {button.label}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  )}
                </section>
              </div>
            </>
          )}
        </main>

        {canSwitchKitchen ? (
          <footer className="site-footer">
            <div className="footer-inner">
              <Link
                className="chef-link"
                to="/kitchen"
                data-testid="kitchen-link"
              >
                后厨管理 <span aria-hidden="true">→</span>
              </Link>
            </div>
          </footer>
        ) : null}
        </div>

        {hasCart ? (
          <div
            className="cart-bar"
            data-testid="cart-bar"
            onClick={handleOpenSheet}
          >
            <div className="cart-bar-inner">
              <div className="cart-bar-copy">
                <span className="cart-bar-kicker">
                  {activeOrder ? `加菜 · #${activeOrder.number}` : '已选'}
                </span>
                <strong>共 {cartItemsCount} 份</strong>
                <span className="cart-bar-sub">
                  {cartLines.length} 道菜 · 预计约 {cartMinutes} 分钟
                </span>
              </div>
              <button
                className="cart-bar-btn"
                type="button"
                aria-label={
                  activeOrder
                    ? `加到这一单，共 ${cartItemsCount} 份，并入订单 #${activeOrder.number}`
                    : `去确认，共 ${cartItemsCount} 份`
                }
                data-testid="cart-bar-open-button"
              >
                {activeOrder ? '加到这一单' : '去确认'}
              </button>
            </div>
          </div>
        ) : null}

        {booted && selectedDish ? (
          <DishDetail
            key={selectedDish.id}
            dish={selectedDish}
            categoryName={selectedDishCategoryName}
            cartQuantity={cart[selectedDish.id] || 0}
            activeOrderNumber={activeOrder ? activeOrder.number : null}
            onClose={handleCloseDetail}
            onAdd={handleDetailAdd}
          />
        ) : null}

        {showCartSheet ? (
          <CartSheet
            lines={cartLines}
            activeOrder={activeOrder}
            aiPick={aiPick}
            note={note}
            serveAfterMinutes={serveAfterMinutes}
            submitting={submitting}
            error={sheetError}
            onNoteChange={handleNoteChange}
            onServeChange={handleServeChange}
            onIncrement={handleSheetIncrement}
            onDecrement={handleSheetDecrement}
            onRemove={handleSheetRemove}
            onOpenDish={(dishId) => setSelectedDishId(dishId)}
            onClear={handleSheetClear}
            onClose={handleCloseSheet}
            onDismissStart={() => setCartSheetClosing(true)}
            onSubmit={() => {
              void handleSubmitOrder();
            }}
          />
        ) : null}

        {confirmRequest ? (
          <ConfirmDialog
            request={confirmRequest}
            onClose={() => setConfirmRequest(null)}
          />
        ) : null}

        {inviteOpen ? (
          <InviteSheet onClose={() => setInviteOpen(false)} />
        ) : null}

        {shareRecipeOpen ? (
          <ShareRecipeSheet onClose={() => setShareRecipeOpen(false)} />
        ) : null}

        {aiPickOpen ? (
          <AiPickSheet
            onClose={() => setAiPickOpen(false)}
            onApply={handleAiApply}
            dishes={menu?.dishes ?? []}
            cartItemsCount={cartItemsCount}
            cartDishNames={cartLines.map((line) => line.dish.name)}
            activeOrderNumber={activeOrder?.number ?? null}
          />
        ) : null}

        {celebration ? (
          <Celebration
            key={celebration.id}
            order={celebration}
            onDismiss={() => setCelebration(null)}
            onRecord={() => {
              const orderId = celebration.id;
              setCelebration(null);
              setRecordOrderId(orderId);
            }}
          />
        ) : null}

        {recordOrder ? (
          <MealRecordSheet
            key={recordOrder.id}
            order={recordOrder}
            onClose={() => setRecordOrderId(null)}
            onOrderUpdated={handleOrderRecordUpdated}
            onSaved={() => pushToast('用餐记录已保存。', 'success')}
            fallbackFocusSelector="#menuTitle"
          />
        ) : null}

        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </div>
    </div>
  );
}
