import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { Link } from 'react-router-dom';
import type {
  Dish,
  Order,
  ServeAfterMinutes,
  ServerConnectionState
} from '../types';
import { api, ApiError } from '../lib/api';
import { useServerEvents } from '../hooks/useServerEvents';
import '../styles/order.css';
import DishCard from './order/DishCard';
import DishDetail from './order/DishDetail';
import CartSheet from './order/CartSheet';
import { ActiveOrderCard, HistoryCard, MemoryCard } from './order/OrderRail';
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
import { BrandMark, Icon } from './order/Icons';
import {
  BASE_TITLE,
  buildCartLines,
  cartCount,
  dateLabel,
  estimateCartMinutes,
  getActiveOrder,
  getEmptyStateInfo,
  getHistoryOrders,
  getLastDoneOrder,
  menuSignature,
  missingPreview,
  normalizeMenuPayload,
  orderSignature,
  prefersReducedMotion,
  readCart,
  readFavorites,
  sortOrders,
  timeWord,
  writeCart,
  writeFavorites
} from './order/utils';
import type { NormalizedMenu, OrderFilter } from './order/utils';

type BootStatus = 'loading' | 'ready' | 'error';

type OrderTransitionEffect =
  | { type: 'toast'; message: string; tone: ToastTone; duration?: number }
  | { type: 'celebrate'; order: Order };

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
export default function OrderPage() {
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
  const [sheetError, setSheetError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [selectedDishId, setSelectedDishId] = useState<string | null>(null);
  const [confirmRequest, setConfirmRequest] =
    useState<ConfirmRequest | null>(null);
  const [celebration, setCelebration] = useState<Order | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [highlight, setHighlight] = useState<{
    id: string;
    key: number;
  } | null>(null);
  const [orderFocusSignal, setOrderFocusSignal] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [sseUnsupported, setSseUnsupported] = useState(false);
  const [now, setNow] = useState(() => new Date());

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
  const searchInputRef = useRef<HTMLInputElement>(null);
  const syncAllRef = useRef<() => Promise<void>>(async () => undefined);

  const booted = bootStatus === 'ready' && menu !== null;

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
      const room = Math.max(0, 9 - current);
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
      const next = normalizeMenuPayload(raw);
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
      options: { skipIfSame?: boolean } = {}
    ) => {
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

  const syncOrdersSilently = useCallback(async (): Promise<boolean> => {
    try {
      const data = await api.getState();
      if (data && Array.isArray(data.orders)) {
        applyOrdersData(data.orders, { skipIfSame: true });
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

  const syncAll = useCallback(async (): Promise<void> => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    lastSyncAtRef.current = Date.now();
    try {
      const [menuData, stateData] = await Promise.all([
        api.getMenu(),
        api.getState()
      ]);
      applyMenuData(menuData);
      if (stateData && Array.isArray(stateData.orders)) {
        applyOrdersData(stateData.orders, { skipIfSame: true });
      }
    } catch {
      // 连接状态由 SSE Hook 与离线轮询继续管理。
    } finally {
      syncingRef.current = false;
    }
  }, [applyMenuData, applyOrdersData]);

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
      applyOrdersData(payload.orders, { skipIfSame: true });
    },
    onMenu: (payload) => {
      const result = applyMenuData(payload);
      if (!result.changed) return;
      if (result.removedFromCart > 0) {
        pushToast(
          `菜单更新了，购物车里有 ${result.removedFromCart} 道菜被拿掉了。`,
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
  const lastDoneOrder = useMemo(() => getLastDoneOrder(orders), [orders]);
  const historyOrders = useMemo(() => getHistoryOrders(orders), [orders]);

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

  const randomDisabled = !booted || filteredDishes.length === 0;
  const hasRail = Boolean(
    booted && (activeOrder || lastDoneOrder || historyOrders.length > 0)
  );
  const hasCart = booted && cartItemsCount > 0;
  const showCartSheet =
    sheetOpen && (cartItemsCount > 0 || submitting);
  const anyModal = Boolean(
    selectedDish || showCartSheet || confirmRequest || celebration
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
    ? '正在翻开菜单…'
    : menu.dishes.length > 0
      ? `${menu.dishes.length} 道菜 · ${menu.categories.length} 个分类，今天想吃什么？`
      : `${menu.categories.length} 个分类，菜单还在准备中。`;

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
      setSheetError('');
    }
  }, [cartLines.length, sheetOpen, submitting]);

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
      if (active.status === 'pending') title = '等待接单 · 小两口食堂';
      else if (active.status === 'accepted') title = '大厨已接单 · 小两口食堂';
      else if (active.status === 'cooking') title = '正在烹饪 · 小两口食堂';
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
        `已加入购物车，确认后会并进订单 #${active.number}。`,
        'heart'
      );
    } else {
      pushToast(
        `已加入购物车：${selectedDish.name} ×${result.added}。`,
        'success'
      );
    }
  };

  const handleOpenSheet = () => {
    if (!booted || submittingRef.current) return;
    if (Object.keys(cartRef.current).length === 0) return;
    setSheetError('');
    setSheetOpen(true);
  };

  const handleCloseSheet = () => {
    if (submittingRef.current) return;
    setSheetOpen(false);
    setSheetError('');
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
    pushToast('购物车已经清空。', 'info');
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
  };

  const handleRandomPick = () => {
    if (filteredDishes.length === 0) {
      pushToast('当前条件下没有可选的菜。', 'info');
      return;
    }
    const dish =
      filteredDishes[Math.floor(Math.random() * filteredDishes.length)];
    const result = addDishToCart(dish.id, 1);
    if (result.added > 0) {
      pushToast(`就它了：${dish.name}`, 'heart');
      setHighlight({ id: dish.id, key: Date.now() });
      return;
    }
    if (result.limitReached && result.dish) {
      pushToast(`${result.dish.name} 每道最多点 9 份哦。`, 'info');
    }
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

    submittingRef.current = true;
    setSubmitting(true);
    setSheetError('');

    try {
      const payload = active
        ? await api.addOrderItems(active.id, { items })
        : await api.createOrder({
            items,
            note: note.trim(),
            serveAfterMinutes
          });

      if (payload && Array.isArray(payload.orders)) {
        applyOrdersData(payload.orders);
      } else {
        await syncOrdersSilently();
      }

      commitCart({});
      setNote('');
      setServeAfterMinutes(0);
      setSheetError('');
      setSheetOpen(false);
      submittingRef.current = false;
      setSubmitting(false);
      pushToast(
        active
          ? '加菜成功，大厨已经看到啦。'
          : '订单已送到厨房，等大厨接单吧。',
        'success'
      );
      if (!active) {
        setOrderFocusSignal((value) => value + 1);
      }
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined;

      if (code === 'ACTIVE_ORDER_EXISTS') {
        await syncOrdersSilently();
        setSheetError('已经有一单在进行中，可以加到那一单里。');
      } else if (
        code === 'ORDER_NOT_ACTIVE' ||
        code === 'ORDER_NOT_FOUND'
      ) {
        await syncOrdersSilently();
        setSheetError('这一单刚刚结束了，要重新下一单吗？');
      } else if (code === 'UNKNOWN_DISH') {
        await Promise.all([syncOrdersSilently(), syncMenuSilently()]);
        setSheetError('有菜品刚刚从菜单里移除了，请重新确认这一单。');
      } else {
        setSheetError(
          error instanceof Error
            ? error.message
            : '下单没有成功，再试一次吧。'
        );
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
        applyOrdersData(payload.orders);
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

  const requestReorder = (order: Order) => {
    if (submittingRef.current) return;

    const currentMenu = menuRef.current;
    const nextCart: Record<string, number> = {};
    const missing: string[] = [];
    const items = Array.isArray(order.items) ? order.items : [];

    for (const item of items) {
      const dish =
        currentMenu?.dishes.find((entry) => entry.id === item.id) || null;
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
      pushToast('上次点的菜现在菜单里都没有了，换几道新的吧。', 'info');
      return;
    }

    const applyReorder = () => {
      commitCart(nextCart);
      setSheetError('');
      setSheetOpen(true);
      const active = getActiveOrder(ordersRef.current);

      if (missing.length > 0) {
        pushToast(
          `有 ${missing.length} 道菜已经不在菜单里了（${missingPreview(missing)}），已跳过。${
            active
              ? '其余已放进购物车，确认后会并进现在这一单。'
              : '其余已经放进购物车。'
          }`,
          'heart',
          5200
        );
      } else {
        pushToast(
          active
            ? '已把上次的菜放进购物车，确认后会并进现在这一单。'
            : '上次的菜已经放进购物车了。',
          'heart'
        );
      }
    };

    if (Object.keys(cartRef.current).length > 0) {
      setConfirmRequest((previous) =>
        previous || {
          title: '替换购物车里的菜？',
          text: `「照旧来一份」会把购物车换成上次那桌的菜${
            missing.length > 0 ? '，已经不在菜单里的菜会跳过' : ''
          }。`,
          okText: '替换并打开',
          cancelText: '再想想',
          onOk: applyReorder,
          fallbackFocusSelector: '#menuTitle'
        }
      );
      return;
    }

    applyReorder();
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
    <div className="page-shell theme-order order-page">
      <div className={appClassName}>
        {bootStatus !== 'error' ? (
          <a className="skip-link" href="#menu">
            跳到今日菜单
          </a>
        ) : null}

        <header className="masthead">
          <div className="masthead-inner">
            <a
              className="brand"
              href="/"
              aria-label="小两口食堂 点餐首页"
              data-testid="brand-home-link"
            >
              <span className="brand-mark" aria-hidden="true">
                <BrandMark />
              </span>
              <span className="brand-copy">
                <strong>小两口食堂</strong>
                <small>一屋两人 · 三餐四季</small>
              </span>
            </a>

            <div className="masthead-side">
              <span
                className="connection"
                data-state={displayConnection}
                role="status"
                aria-live="polite"
                title={connectionTitle}
                data-testid="connection-status"
              >
                <i className="connection-dot" aria-hidden="true" />
                <span>{connectionText}</span>
              </span>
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

              <section
                className="greeting"
                aria-labelledby="greetingTitle"
                data-testid="greeting"
              >
                <div className="greeting-copy">
                  <p className="eyebrow eyebrow-light">TODAY&apos;S TABLE</p>
                  <h1 id="greetingTitle">
                    <span id="greetingWhen">{timeWord(now)}</span>，
                    <br />
                    想吃点什么？
                  </h1>
                  <p className="greeting-text">
                    不用端着，挑你馋的那几道。选好了，厨房就开火。
                  </p>
                  <ul className="greeting-notes" aria-label="小食堂的规矩">
                    <li>两个人的分量</li>
                    <li>现点现做</li>
                    <li>慢慢吃</li>
                  </ul>
                </div>
                <div className="greeting-art" aria-hidden="true">
                  <div className="plate">
                    <span className="plate-emoji">🍲</span>
                  </div>
                  <span className="art-tag art-tag-one">好好吃饭</span>
                  <span className="art-tag art-tag-two">♡</span>
                </div>
              </section>

              <div className={`layout${hasRail ? ' has-rail' : ''}`}>
                {hasRail ? (
                  <aside className="table-rail" aria-label="这一桌">
                    {activeOrder ? (
                      <ActiveOrderCard
                        order={activeOrder}
                        actionBusy={actionBusy}
                        onCancel={askCancelOrder}
                        onBrowse={handleBrowseMenu}
                      />
                    ) : null}
                    {lastDoneOrder ? (
                      <MemoryCard
                        order={lastDoneOrder}
                        activeOrder={activeOrder}
                        onReorder={requestReorder}
                      />
                    ) : null}
                    <HistoryCard
                      orders={historyOrders}
                      onReorder={requestReorder}
                    />
                  </aside>
                ) : null}

                <section
                  className="menu-board"
                  id="menu"
                  aria-labelledby="menuTitle"
                >
                  <header className="menu-head">
                    <div>
                      <p className="eyebrow">TODAY&apos;S MENU</p>
                      <h2 id="menuTitle" tabIndex={-1} data-testid="menu-title">
                        今日菜单
                      </h2>
                      <p className="menu-summary" data-testid="menu-summary">
                        {menuSummary}
                      </p>
                    </div>
                    <button
                      className="btn btn-soft random-btn"
                      type="button"
                      disabled={randomDisabled}
                      title={
                        randomDisabled
                          ? '当前没有可选的菜'
                          : '从当前筛选结果里随机选一道'
                      }
                      onClick={handleRandomPick}
                      data-testid="random-dish-button"
                    >
                      <Icon name="dice" /> 帮我选一道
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
                          <span className="cat-emoji" aria-hidden="true">
                            ✨
                          </span>
                          <span>全部</span>
                          <span className="cat-count">
                            {menu.dishes.length}
                          </span>
                        </button>
                        {menu.categories.map((category) => {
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
                      </>
                    ) : null}
                  </div>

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
                      <p>{emptyInfo.text}</p>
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

        <footer className="site-footer">
          <div className="footer-inner">
            <span className="footer-brand">
              <span aria-hidden="true">♡</span> 小两口食堂 · 好好吃饭，慢慢生活
            </span>
            <Link
              className="chef-link"
              to="/kitchen"
              data-testid="kitchen-link"
            >
              大厨入口 <span aria-hidden="true">→</span>
            </Link>
          </div>
        </footer>

        {hasCart ? (
          <div className="cart-bar" data-testid="cart-bar">
            <div className="cart-bar-inner">
              <div className="cart-bar-copy">
                <span className="cart-bar-kicker">
                  {activeOrder ? `加菜 · #${activeOrder.number}` : '购物车'}
                </span>
                <strong>共 {cartItemsCount} 份</strong>
                <span className="cart-bar-sub">
                  {cartLines.length} 道菜 · 预计约 {cartMinutes} 分钟
                </span>
              </div>
              <button
                className="cart-bar-btn"
                type="button"
                onClick={handleOpenSheet}
                aria-label={
                  activeOrder
                    ? `把这 ${cartItemsCount} 份菜加到订单 #${activeOrder.number}`
                    : `确认这一单，共 ${cartItemsCount} 份`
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
            note={note}
            serveAfterMinutes={serveAfterMinutes}
            submitting={submitting}
            error={sheetError}
            onNoteChange={handleNoteChange}
            onServeChange={handleServeChange}
            onIncrement={handleSheetIncrement}
            onDecrement={handleSheetDecrement}
            onRemove={handleSheetRemove}
            onClear={handleSheetClear}
            onClose={handleCloseSheet}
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

        {celebration ? (
          <Celebration
            key={celebration.id}
            order={celebration}
            onDismiss={() => setCelebration(null)}
          />
        ) : null}

        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </div>
    </div>
  );
}
