import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { Link } from 'react-router-dom';
import '../styles/kitchen.css';
import { useServerEvents } from '../hooks/useServerEvents';
import { useHorizontalSwipe } from '../hooks/useHorizontalSwipe';
import { ADMIN_API_EVENTS_URL, api } from '../lib/api';
import { isStaleServerTime, serverTimeMs } from '../lib/freshness';
import type {
  Category,
  Dish,
  KitchenDish,
  MenuSnapshot,
  Order,
  RecipeSubmission
} from '../types';
import { AccessPanel } from './kitchen/AccessPanel';
import { CategorySheet } from './kitchen/CategorySheet';
import { ConfirmDialog } from './kitchen/ConfirmDialog';
import { isActiveStatus } from './kitchen/constants';
import { DishSheet } from './kitchen/DishSheet';
import {
  describeError,
  isMissingOrConflictError,
  normalizeMenu,
  sameLocalDay,
  sortOrders,
  sumQty
} from './kitchen/format';
import { useToasts } from './kitchen/hooks';
import { BrandMark, Icon } from './kitchen/icons';
import { MemberPanel } from './kitchen/MemberPanel';
import { MenuPanel } from './kitchen/MenuPanel';
import { OrdersPanel } from './kitchen/OrdersPanel';
import { ReviewPanel } from './kitchen/ReviewPanel';
import { ReviewSubmissionSheet } from './kitchen/ReviewSubmissionSheet';
import { KitchenDishDetailSheet } from './kitchen/KitchenDishDetailSheet';
import { KitchenOrderRecordSheet } from './kitchen/KitchenOrderRecordSheet';
import { HistoryPanel } from './kitchen/HistoryPanel';
import { ToastStack } from './kitchen/ToastStack';
import type {
  AiStatusState,
  ConfirmOptions,
  KitchenDishDetailTarget,
  KitchenTab,
  OrdersSource,
  SheetState
} from './kitchen/types';

type BootState = 'loading' | 'ready' | 'error';

function useDocumentTitle(pendingCount: number, activeCount: number): void {
  useEffect(() => {
    const previous = document.title;
    return () => {
      document.title = previous;
    };
  }, []);

  useEffect(() => {
    if (pendingCount > 0) {
      document.title = `厨房 · ${pendingCount} 单待接单 · HelloKitchen`;
    } else if (activeCount > 0) {
      document.title = `厨房 · ${activeCount} 单进行中 · HelloKitchen`;
    } else {
      document.title = '后厨操作台 · HelloKitchen';
    }
  }, [activeCount, pendingCount]);
}

export interface KitchenPageProps {
  onLogout: () => Promise<void> | void;
  /** 主理人或旧管理密码：能管理菜单、成员、访问码和菜谱审核。 */
  canManage: boolean;
  /** 当前账号的名字；旧管理密码登录时为 null。 */
  viewerName: string | null;
  /** 当前是否保留着点餐身份。旧管理密码登录时为 false。 */
  hasOrderSession: boolean;
}

const ALL_KITCHEN_TABS: KitchenTab[] = [
  'orders',
  'members',
  'review',
  'history',
  'menu',
  'access'
];
const CHEF_KITCHEN_TABS: KitchenTab[] = ['orders', 'history'];

export default function KitchenPage({
  onLogout,
  canManage,
  viewerName,
  hasOrderSession
}: KitchenPageProps) {
  const { toasts, pushToast } = useToasts();

  const [orders, setOrders] = useState<Order[]>([]);
  const [menu, setMenu] = useState<MenuSnapshot>({ categories: [], dishes: [] });
  const [recipeSubmissions, setRecipeSubmissions] = useState<RecipeSubmission[]>([]);
  const [submissionsLoading, setSubmissionsLoading] = useState(true);
  const [submissionsError, setSubmissionsError] = useState('');
  const [reviewSubmission, setReviewSubmission] =
    useState<RecipeSubmission | null>(null);
  const [dishSubmission, setDishSubmission] =
    useState<RecipeSubmission | null>(null);
  const [tab, setTab] = useState<KitchenTab>('orders');
  const [tabMotion, setTabMotion] = useState<'next' | 'prev' | null>(null);
  const [bootState, setBootState] = useState<BootState>('loading');
  const [bootError, setBootError] = useState('');
  const [booted, setBooted] = useState(false);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [dishDetail, setDishDetail] =
    useState<KitchenDishDetailTarget | null>(null);
  const [returnDishDetail, setReturnDishDetail] =
    useState<KitchenDishDetailTarget | null>(null);
  const [recordOrderId, setRecordOrderId] = useState<string | null>(null);
  const recordOrder = recordOrderId
    ? orders.find((order) => order.id === recordOrderId) ?? null
    : null;
  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [hadOnline, setHadOnline] = useState(false);
  const [bannerRefreshing, setBannerRefreshing] = useState(false);
  const [aiStatus, setAiStatus] = useState<AiStatusState>({
    loading: true,
    data: null,
    error: null
  });

  const ordersRef = useRef<Order[]>([]);
  const ordersLoadedRef = useRef(false);
  const bootTokenRef = useRef(0);
  const aiTokenRef = useRef(0);
  const submissionsTokenRef = useRef(0);
  const bannerRefreshingRef = useRef(false);
  const latestOrdersServerTimeRef = useRef(0);
  const latestMenuServerTimeRef = useRef(0);
  const confirmResolverRef = useRef<((ok: boolean) => void) | null>(null);
  const tabOrdersRef = useRef<HTMLButtonElement>(null);
  const tabReviewRef = useRef<HTMLButtonElement>(null);
  const tabHistoryRef = useRef<HTMLButtonElement>(null);
  const tabMenuRef = useRef<HTMLButtonElement>(null);
  const tabMembersRef = useRef<HTMLButtonElement>(null);
  const tabAccessRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const availableTabs = canManage ? ALL_KITCHEN_TABS : CHEF_KITCHEN_TABS;
  const orderEntryLabel = hasOrderSession ? '切到点餐' : '去点餐入口';

  useEffect(() => {
    if (!availableTabs.includes(tab)) setTab('orders');
  }, [availableTabs, tab]);

  const applyOrders = useCallback(
    (nextOrders: Order[], source: OrdersSource, serverTime?: string) => {
      const stamp = serverTimeMs(serverTime);
      if (isStaleServerTime(latestOrdersServerTimeRef.current, stamp)) {
        return;
      }
      if (Number.isFinite(stamp)) latestOrdersServerTimeRef.current = stamp;

      const next = sortOrders(nextOrders);
      const previous = ordersRef.current;

      if (source !== 'local' && ordersLoadedRef.current) {
        const previousActive = previous.filter((order) => isActiveStatus(order.status));
        const previousIds = new Set(previousActive.map((order) => order.id));
        const nextActive = next.filter((order) => isActiveStatus(order.status));

        const fresh = nextActive.filter((order) => !previousIds.has(order.id));
        if (fresh.length > 0) {
          pushToast('有新订单啦，快看看小票。', 'success');
        } else {
          for (const order of nextActive) {
            const old = previousActive.find((item) => item.id === order.id);
            if (old && sumQty(order.items) > sumQty(old.items)) {
              pushToast(`订单 #${order.number} 又加菜啦，小票已更新。`, 'info');
              break;
            }
          }
        }
      }

      ordersRef.current = next;
      ordersLoadedRef.current = true;
      setOrders(next);
    },
    [pushToast]
  );

  const applyMenu = useCallback((nextMenu: MenuSnapshot, serverTime?: string) => {
    const stamp = serverTimeMs(serverTime);
    if (isStaleServerTime(latestMenuServerTimeRef.current, stamp)) {
      return;
    }
    if (Number.isFinite(stamp)) latestMenuServerTimeRef.current = stamp;
    setMenu(normalizeMenu(nextMenu));
  }, []);

  const syncOrders = useCallback(async (): Promise<boolean> => {
    try {
      const payload = await api.getAdminState();
      if (Array.isArray(payload?.orders)) {
        applyOrders(payload.orders, 'sync', payload.serverTime);
      }
      return true;
    } catch {
      return false;
    }
  }, [applyOrders]);

  const syncMenu = useCallback(async (): Promise<boolean> => {
    try {
      const payload = await api.getMenu();
      if (
        Array.isArray(payload?.categories) &&
        Array.isArray(payload?.dishes)
      ) {
        applyMenu(payload, payload.serverTime);
      }
      return true;
    } catch {
      return false;
    }
  }, [applyMenu]);

  const syncAll = useCallback(async (): Promise<boolean> => {
    try {
      const [statePayload, menuPayload] = await Promise.all([
        api.getAdminState(),
        api.getMenu()
      ]);
      if (Array.isArray(statePayload?.orders)) {
        applyOrders(statePayload.orders, 'sync', statePayload.serverTime);
      }
      if (
        Array.isArray(menuPayload?.categories) &&
        Array.isArray(menuPayload?.dishes)
      ) {
        applyMenu(menuPayload, menuPayload.serverTime);
      }
      return true;
    } catch {
      return false;
    }
  }, [applyMenu, applyOrders]);

  const loadRecipeSubmissions = useCallback(
    async (options: { silent?: boolean } = {}) => {
      const token = submissionsTokenRef.current + 1;
      submissionsTokenRef.current = token;
      if (!options.silent) {
        setSubmissionsLoading(true);
        setSubmissionsError('');
      }
      try {
        const payload = await api.getAdminRecipeSubmissions();
        if (token !== submissionsTokenRef.current) return;
        setRecipeSubmissions(
          Array.isArray(payload.submissions) ? payload.submissions : []
        );
        setSubmissionsError('');
      } catch (error) {
        if (token !== submissionsTokenRef.current) return;
        setSubmissionsError(
          describeError(error, '读取菜谱分享失败，请稍后再试。')
        );
      } finally {
        if (token === submissionsTokenRef.current) {
          setSubmissionsLoading(false);
        }
      }
    },
    []
  );

  const boot = useCallback(async () => {
    const token = bootTokenRef.current + 1;
    bootTokenRef.current = token;
    setBootState('loading');
    setBootError('');
    setBooted(false);

    try {
      const [statePayload, menuPayload] = await Promise.all([
        api.getAdminState(),
        api.getMenu()
      ]);
      if (token !== bootTokenRef.current) return;

      if (!statePayload || !Array.isArray(statePayload.orders)) {
        throw new Error('订单数据格式不正确。');
      }
      if (
        !menuPayload ||
        !Array.isArray(menuPayload.categories) ||
        !Array.isArray(menuPayload.dishes)
      ) {
        throw new Error('菜单数据格式不正确。');
      }

      const nextOrders = sortOrders(statePayload.orders);
      const ordersStamp = serverTimeMs(statePayload.serverTime);
      if (Number.isFinite(ordersStamp)) {
        latestOrdersServerTimeRef.current = ordersStamp;
      }
      const menuStamp = serverTimeMs(menuPayload.serverTime);
      if (Number.isFinite(menuStamp)) {
        latestMenuServerTimeRef.current = menuStamp;
      }
      ordersRef.current = nextOrders;
      ordersLoadedRef.current = true;
      setOrders(nextOrders);
      setMenu(normalizeMenu(menuPayload));
      setBooted(true);
      setBootState('ready');
    } catch (error) {
      if (token !== bootTokenRef.current) return;
      setBooted(false);
      setBootState('error');
      setBootError(
        describeError(error, '请确认电脑上的食堂服务已经启动，然后再试一次。')
      );
    }
  }, []);

  useEffect(() => {
    void boot();
    return () => {
      bootTokenRef.current += 1;
      submissionsTokenRef.current += 1;
    };
  }, [boot]);

  useEffect(() => {
    if (!booted || !canManage) return undefined;
    void loadRecipeSubmissions();
    return undefined;
  }, [booted, canManage, loadRecipeSubmissions]);

  useEffect(() => {
    if (!booted || !canManage) return undefined;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadRecipeSubmissions({ silent: true });
    }, 15000);
    return () => window.clearInterval(timer);
  }, [booted, canManage, loadRecipeSubmissions]);

  const connection = useServerEvents({
    enabled: booted,
    url: ADMIN_API_EVENTS_URL,
    onOrders: (payload) => applyOrders(payload.orders, 'sse', payload.serverTime),
    onMenu: (payload) =>
      applyMenu(
        { categories: payload.categories, dishes: payload.dishes },
        payload.serverTime
      ),
    // 连接建立 / 重连成功后服务端会立即推送当前 orders 与 menu，无需额外全量请求。
    onUnsupported: () => setUnsupported(true)
  });

  useEffect(() => {
    if (connection === 'online') setHadOnline(true);
  }, [connection]);

  useEffect(() => {
    if (!booted) return undefined;
    const offline = connection === 'offline';
    if (!unsupported && !offline) return undefined;

    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void syncAll();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [booted, connection, syncAll, unsupported]);

  useEffect(() => {
    if (!booted) return undefined;
    let lastSyncAt = 0;
    const refresh = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastSyncAt < 1500) return;
      lastSyncAt = now;
      void syncAll();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [booted, syncAll]);

  const loadAiStatus = useCallback(async () => {
    const token = aiTokenRef.current + 1;
    aiTokenRef.current = token;
    setAiStatus((current) => ({ ...current, loading: true, error: null }));
    try {
      const data = await api.getAiStatus();
      if (token !== aiTokenRef.current) return;
      setAiStatus({ loading: false, data, error: null });
    } catch (error) {
      if (token !== aiTokenRef.current) return;
      setAiStatus({
        loading: false,
        data: null,
        error: describeError(error, '读取 AI 状态失败。')
      });
    }
  }, []);

  useEffect(() => {
    if (!canManage) return undefined;
    void loadAiStatus();
    return () => {
      aiTokenRef.current += 1;
    };
  }, [canManage, loadAiStatus]);

  const handleRefreshAiStatus = useCallback(() => {
    void loadAiStatus();
  }, [loadAiStatus]);

  const stats = useMemo(() => {
    const now = new Date();
    let pending = 0;
    let cooking = 0;
    let doneToday = 0;
    let active = 0;
    for (const order of orders) {
      if (order.status === 'pending') pending += 1;
      if (order.status === 'accepted' || order.status === 'cooking') cooking += 1;
      if (isActiveStatus(order.status)) active += 1;
      if (
        order.status === 'done' &&
        order.doneAt &&
        sameLocalDay(new Date(order.doneAt), now)
      ) {
        doneToday += 1;
      }
    }
    return { pending, cooking, doneToday, active };
  }, [orders]);

  useDocumentTitle(stats.pending, stats.active);

  const pendingRecipeCount = useMemo(
    () =>
      recipeSubmissions.filter((item) => item.status === 'pending_review').length,
    [recipeSubmissions]
  );

  const modalOpen =
    sheet !== null ||
    confirm !== null ||
    dishDetail !== null ||
    recordOrder !== null ||
    reviewSubmission !== null;

  useEffect(() => {
    document.body.classList.toggle('k-body-lock', modalOpen);
    return () => {
      document.body.classList.remove('k-body-lock');
    };
  }, [modalOpen]);

  useEffect(
    () => () => {
      const resolver = confirmResolverRef.current;
      confirmResolverRef.current = null;
      resolver?.(false);
    },
    []
  );

  const askConfirm = useCallback((options: ConfirmOptions) => {
    if (confirmResolverRef.current) {
      const previous = confirmResolverRef.current;
      confirmResolverRef.current = null;
      previous(false);
    }
    setConfirm(options);
    return new Promise<boolean>((resolve) => {
      confirmResolverRef.current = resolve;
    });
  }, []);

  const handleConfirmResult = useCallback((ok: boolean) => {
    const resolver = confirmResolverRef.current;
    confirmResolverRef.current = null;
    setConfirm(null);
    resolver?.(ok);
  }, []);

  const selectTab = (next: KitchenTab) => {
    if (tab === next) return;
    const currentIndex = availableTabs.indexOf(tab);
    const nextIndex = availableTabs.indexOf(next);
    if (nextIndex === -1) return;
    setTab(next);
    setTabMotion(nextIndex > currentIndex ? 'next' : 'prev');
    if (next === 'review') {
      void loadRecipeSubmissions({ silent: recipeSubmissions.length > 0 });
    }
    try {
      window.scrollTo({ top: 0, behavior: 'auto' });
    } catch {
      // 忽略个别环境不支持带参数 scrollTo 的情况。
    }
    window.requestAnimationFrame(() => {
      const button = document.querySelector<HTMLButtonElement>(
        `.k-tab[data-tab="${next}"]`
      );
      if (!button) return;
      const reduceMotion = window.matchMedia(
        '(prefers-reduced-motion: reduce)'
      ).matches;
      button.scrollIntoView({
        inline: 'center',
        block: 'nearest',
        behavior: reduceMotion ? 'auto' : 'smooth'
      });
    });
  };

  const swipeTab = (delta: 1 | -1) => {
    const currentIndex = availableTabs.indexOf(tab);
    const nextIndex = Math.min(
      availableTabs.length - 1,
      Math.max(0, currentIndex + delta)
    );
    if (nextIndex === currentIndex) return;
    selectTab(availableTabs[nextIndex]);
  };

  useHorizontalSwipe({
    ref: mainRef,
    enabled: booted,
    onSwipeLeft: () => swipeTab(1),
    onSwipeRight: () => swipeTab(-1)
  });

  useEffect(() => {
    if (!tabMotion) return undefined;
    const timer = window.setTimeout(() => setTabMotion(null), 280);
    return () => window.clearTimeout(timer);
  }, [tabMotion]);

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = availableTabs.indexOf(tab);
    let next: KitchenTab;
    if (event.key === 'Home') next = availableTabs[0];
    else if (event.key === 'End') next = availableTabs[availableTabs.length - 1];
    else {
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      next =
        availableTabs[
          (currentIndex + delta + availableTabs.length) % availableTabs.length
        ];
    }
    selectTab(next);
    const refs: Record<KitchenTab, RefObject<HTMLButtonElement | null>> = {
      orders: tabOrdersRef,
      review: tabReviewRef,
      history: tabHistoryRef,
      menu: tabMenuRef,
      members: tabMembersRef,
      access: tabAccessRef
    };
    refs[next].current?.focus();
  };

  const handleSyncMenu = useCallback(() => {
    void syncMenu();
  }, [syncMenu]);

  const openDishSheet = async (
    dish: Dish | null,
    preloaded: KitchenDish | null = null
  ) => {
    setDishSubmission(null);
    if (menu.categories.length === 0) {
      pushToast('还没有分类，请先新增一个分类。', 'error');
      return;
    }
    if (aiStatus.error) void loadAiStatus();
    if (preloaded) {
      setSheet({ type: 'dish', dish: preloaded });
      return;
    }
    if (!dish) {
      setSheet({ type: 'dish', dish: null });
      return;
    }
    try {
      const result = await api.getKitchenDish(dish.id);
      setSheet({ type: 'dish', dish: result.dish });
    } catch (error) {
      pushToast(describeError(error, '读取菜品失败，请再试一次。'), 'error');
    }
  };

  const openCategorySheet = (category: Category | null) => {
    setSheet({ type: 'category', category });
  };

  const closeDishSheet = () => {
    setSheet(null);
    setDishSubmission(null);
    if (returnDishDetail) {
      setDishDetail(returnDishDetail);
      setReturnDishDetail(null);
    }
  };

  const handleDishSaved = (
    nextMenu: MenuSnapshot,
    name: string,
    wasEdit: boolean,
    serverTime?: string
  ) => {
    const publishedSubmission = dishSubmission;
    applyMenu(nextMenu, serverTime);
    setDishSubmission(null);
    closeDishSheet();
    if (publishedSubmission) {
      void loadRecipeSubmissions({ silent: true });
      pushToast(`已审核上架：${name}`, 'success');
      return;
    }
    pushToast(wasEdit ? `已保存：${name}` : `已添加：${name}`, 'success');
  };

  const openReviewSubmission = (submission: RecipeSubmission) => {
    setReviewSubmission(submission);
  };

  const handleReviewEdit = () => {
    const submission = reviewSubmission;
    if (!submission) return;
    if (menu.categories.length === 0) {
      pushToast('还没有分类，请先在菜单管理里新增一个分类。', 'error');
      return;
    }
    setReviewSubmission(null);
    setReturnDishDetail(null);
    setDishSubmission(submission);
    setSheet({ type: 'dish', dish: null });
  };

  const handleReviewReject = async (note: string): Promise<boolean> => {
    const submission = reviewSubmission;
    if (!submission) return false;
    const confirmed = await askConfirm({
      title: '退回这次菜谱分享？',
      text: `《${submission.name}》不会上架，点餐方会看到“未通过”。之后可以重新分享。`,
      okText: '退回',
      cancelText: '再看看',
      danger: true
    });
    if (!confirmed) return false;
    try {
      const payload = await api.rejectRecipeSubmission(submission.id, note);
      setRecipeSubmissions((previous) =>
        previous.map((item) =>
          item.id === payload.submission.id ? payload.submission : item
        )
      );
      setReviewSubmission(null);
      pushToast('已退回这次菜谱分享。', 'success');
      return true;
    } catch (error) {
      if (isMissingOrConflictError(error)) {
        void loadRecipeSubmissions({ silent: true });
      }
      throw error;
    }
  };

  const handleCategorySaved = (
    nextMenu: MenuSnapshot,
    name: string,
    wasEdit: boolean,
    serverTime?: string
  ) => {
    applyMenu(nextMenu, serverTime);
    setSheet(null);
    pushToast(wasEdit ? `已保存分类：${name}` : `已添加分类：${name}`, 'success');
  };

  const handleManualRefresh = async () => {
    if (bannerRefreshingRef.current) return;
    bannerRefreshingRef.current = true;
    setBannerRefreshing(true);
    const ok = await syncAll();
    bannerRefreshingRef.current = false;
    setBannerRefreshing(false);
    pushToast(
      ok ? '已刷新到最新状态。' : '刷新失败，请检查后厨服务。',
      ok ? 'success' : 'error'
    );
  };

  let connectionState: 'online' | 'offline' | 'connecting' | 'failed';
  let connectionText: string;
  let connectionTitle: string;
  if (bootState === 'error') {
    connectionState = 'failed';
    connectionText = '未连接';
    connectionTitle = '没有连接到后厨服务';
  } else if (!booted) {
    connectionState = 'connecting';
    connectionText = '连接中';
    connectionTitle = '正在连接后厨服务';
  } else if (connection === 'online') {
    connectionState = 'online';
    connectionText = '实时同步';
    connectionTitle = '已连接，订单和菜单会实时同步';
  } else if (connection === 'offline') {
    connectionState = 'offline';
    connectionText = unsupported ? '未连接' : '重连中…';
    connectionTitle = unsupported
      ? '当前浏览器不支持实时推送，已改为定时刷新'
      : '连接断开了，正在自动重连';
  } else {
    connectionState = 'connecting';
    connectionText = '连接中';
    connectionTitle = '正在连接后厨服务';
  }

  const showReconnectBanner =
    booted &&
    (unsupported ||
      connection === 'offline' ||
      (hadOnline && connection === 'connecting'));

  return (
    <div className="page-shell theme-kitchen" data-testid="kitchen-page">
      <a className="k-skip" href="#main">
        跳到主要内容
      </a>

      <header className="k-topbar">
        <div className="k-topbar-inner">
          <Link
            className="k-brand"
            to="/kitchen"
            aria-label="HelloKitchen 后厨操作台"
            data-testid="brand-home"
          >
            <span className="k-brand-mark" aria-hidden="true">
              <BrandMark />
            </span>
            <span className="k-brand-copy">
              <strong>HelloKitchen</strong>
              {viewerName ? (
                <small>
                  {`${viewerName} · ${canManage ? '主理人' : '后厨'}`}
                </small>
              ) : null}
            </span>
          </Link>

          <div className="k-topbar-side">
            <span
              className="k-connection"
              data-state={connectionState}
              role="status"
              aria-live="polite"
              title={connectionTitle}
              data-testid="connection-status"
            >
              <i className="k-connection-dot" aria-hidden="true" />
              <span>{connectionText}</span>
            </span>
            <Link
              className="k-order-link"
              to="/"
              state={{ enterFrom: 'left' }}
              data-testid="go-order-page"
            >
              {orderEntryLabel}
              <Icon name="arrowRight" />
            </Link>
            <button
              className="k-btn k-btn-ghost k-btn-sm k-logout"
              type="button"
              onClick={() => void onLogout()}
              data-testid="admin-logout"
            >
              退出登录
            </button>
          </div>
        </div>

        <div className="k-stats" aria-label="厨房统计">
          <div
            className={`k-stat${stats.pending > 0 ? ' is-hot' : ''}`}
            data-testid="stat-pending"
          >
            <span className="k-stat-label">待接单</span>
            <strong className="k-stat-value">{stats.pending}</strong>
          </div>
          <div
            className={`k-stat${stats.cooking > 0 ? ' is-hot' : ''}`}
            data-testid="stat-cooking"
          >
            <span className="k-stat-label">正在做</span>
            <strong className="k-stat-value">{stats.cooking}</strong>
          </div>
          <div className="k-stat" data-testid="stat-done-today">
            <span className="k-stat-label">今日开饭</span>
            <strong className="k-stat-value">{stats.doneToday}</strong>
          </div>
        </div>
      </header>

      <nav className="k-tabbar" aria-label="后厨功能">
        <div className="k-tabbar-inner" role="tablist" aria-label="后厨功能">
          <button
            className={`k-tab${tab === 'orders' ? ' is-active' : ''}`}
            type="button"
            id="tabOrders"
            role="tab"
            aria-selected={tab === 'orders'}
            aria-controls="panelOrders"
            tabIndex={tab === 'orders' ? 0 : -1}
            data-tab="orders"
            data-testid="tab-orders"
            ref={tabOrdersRef}
            onClick={() => selectTab('orders')}
            onKeyDown={handleTabKeyDown}
          >
            <Icon name="receipt" />
            <span>接单</span>
            {stats.active > 0 ? (
              <span className="k-tab-badge" data-testid="active-badge">
                {stats.active}
              </span>
            ) : null}
          </button>
          {canManage ? (
            <button
              className={`k-tab${tab === 'members' ? ' is-active' : ''}`}
              type="button"
              id="tabMembers"
              role="tab"
              aria-selected={tab === 'members'}
              aria-controls="panelMembers"
              tabIndex={tab === 'members' ? 0 : -1}
              data-tab="members"
              data-testid="tab-members"
              ref={tabMembersRef}
              onClick={() => selectTab('members')}
              onKeyDown={handleTabKeyDown}
            >
              <Icon name="users" />
              <span>成员</span>
            </button>
          ) : null}
          {canManage ? (
            <button
              className={`k-tab${tab === 'review' ? ' is-active' : ''}`}
              type="button"
              id="tabReview"
              role="tab"
              aria-selected={tab === 'review'}
              aria-controls="panelReview"
              tabIndex={tab === 'review' ? 0 : -1}
              data-tab="review"
              data-testid="tab-review"
              ref={tabReviewRef}
              onClick={() => selectTab('review')}
              onKeyDown={handleTabKeyDown}
            >
              <Icon name="inbox" />
              <span>菜谱审核</span>
              {pendingRecipeCount > 0 ? (
                <span className="k-tab-badge" data-testid="review-badge">
                  {pendingRecipeCount}
                </span>
              ) : null}
            </button>
          ) : null}
          <button
            className={`k-tab${tab === 'history' ? ' is-active' : ''}`}
            type="button"
            id="tabHistory"
            role="tab"
            aria-selected={tab === 'history'}
            aria-controls="panelHistory"
            tabIndex={tab === 'history' ? 0 : -1}
            data-tab="history"
            data-testid="tab-history"
            ref={tabHistoryRef}
            onClick={() => selectTab('history')}
            onKeyDown={handleTabKeyDown}
          >
            <Icon name="clock" />
            <span>历史</span>
          </button>
          {canManage ? (
            <>
              <button
                className={`k-tab${tab === 'menu' ? ' is-active' : ''}`}
                type="button"
                id="tabMenu"
                role="tab"
                aria-selected={tab === 'menu'}
                aria-controls="panelMenu"
                tabIndex={tab === 'menu' ? 0 : -1}
                data-tab="menu"
                data-testid="tab-menu"
                ref={tabMenuRef}
                onClick={() => selectTab('menu')}
                onKeyDown={handleTabKeyDown}
              >
                <Icon name="book" />
                <span>菜单管理</span>
              </button>
              <button
                className={`k-tab${tab === 'access' ? ' is-active' : ''}`}
                type="button"
                id="tabAccess"
                role="tab"
                aria-selected={tab === 'access'}
                aria-controls="panelAccess"
                tabIndex={tab === 'access' ? 0 : -1}
                data-tab="access"
                data-testid="tab-access"
                ref={tabAccessRef}
                onClick={() => selectTab('access')}
                onKeyDown={handleTabKeyDown}
              >
                <Icon name="key" />
                <span>访问码</span>
              </button>
            </>
          ) : null}
        </div>
      </nav>

      <main
        id="main"
        className={`k-main${tabMotion ? ` k-tab-enter-${tabMotion}` : ''}`}
        ref={mainRef}
      >
        <h1 className="k-sr-only">HelloKitchen后厨操作台</h1>

        {showReconnectBanner ? (
          <div
            className="k-notice k-reconnect-banner"
            role="status"
            data-testid="connection-banner"
          >
            <Icon name="info" />
            <span>
              {unsupported
                ? '当前浏览器不支持实时推送，已改为定时刷新。'
                : connection === 'connecting'
                  ? '实时连接正在重新连接…'
                  : '实时连接已断开，正在自动重连…订单和菜单可能不是最新的。'}
            </span>
            <button
              className="k-btn k-btn-ghost k-btn-sm"
              type="button"
              onClick={() => void handleManualRefresh()}
              disabled={bannerRefreshing}
              data-testid="connection-refresh"
            >
              {bannerRefreshing ? '刷新中…' : '立即刷新'}
            </button>
          </div>
        ) : null}

        {bootState === 'loading' ? (
          <section
            id="bootScreen"
            className="k-boot"
            role="status"
            aria-live="polite"
            data-testid="boot-screen"
          >
            <span className="k-spinner" aria-hidden="true" />
            <p>正在打开后厨操作台…</p>
          </section>
        ) : bootState === 'error' ? (
          <section
            id="bootScreen"
            className="k-boot is-error"
            role="alert"
            data-testid="boot-error"
          >
            <span className="k-boot-art" aria-hidden="true">
              🍳
            </span>
            <p>后厨暂时连不上</p>
            <p className="k-boot-detail">{bootError}</p>
            <button
              className="k-btn k-btn-primary"
              type="button"
              onClick={() => void boot()}
              data-action="boot-retry"
              data-testid="boot-retry"
            >
              重新连接
            </button>
          </section>
        ) : (
          <>
            <OrdersPanel
              orders={orders}
              hidden={tab !== 'orders'}
              onOrdersApplied={applyOrders}
              onSyncOrders={syncOrders}
              onSyncAll={syncAll}
              askConfirm={askConfirm}
              pushToast={pushToast}
              onGoMenu={canManage ? () => selectTab('menu') : undefined}
              onOpenDish={(dishId, name) => setDishDetail({ dishId, name })}
              onOpenRecord={(order) => setRecordOrderId(order.id)}
            />
            {canManage ? (
              <ReviewPanel
                submissions={recipeSubmissions}
                hidden={tab !== 'review'}
                loading={submissionsLoading}
                error={submissionsError}
                onRefresh={() =>
                  void loadRecipeSubmissions({ silent: recipeSubmissions.length > 0 })
                }
                onReview={openReviewSubmission}
              />
            ) : null}
            <HistoryPanel
              orders={orders}
              hidden={tab !== 'history'}
              onOrdersApplied={applyOrders}
              onSyncOrders={syncOrders}
              onSyncAll={syncAll}
              askConfirm={askConfirm}
              pushToast={pushToast}
              onOpenRecord={(order) => setRecordOrderId(order.id)}
              canClearHistory={canManage}
            />
            {canManage ? (
              <>
                <MenuPanel
                  menu={menu}
                  hidden={tab !== 'menu'}
                  onMenuApplied={applyMenu}
                  onSyncMenu={handleSyncMenu}
                  askConfirm={askConfirm}
                  pushToast={pushToast}
                  onAddDish={() => {
                    setReturnDishDetail(null);
                    void openDishSheet(null);
                  }}
                  onEditDish={(dish) => {
                    setReturnDishDetail(null);
                    void openDishSheet(dish);
                  }}
                  onAddCategory={() => openCategorySheet(null)}
                  onEditCategory={(category) => openCategorySheet(category)}
                />
                <MemberPanel
                  hidden={tab !== 'members'}
                  askConfirm={askConfirm}
                  pushToast={pushToast}
                />
                <AccessPanel
                  hidden={tab !== 'access'}
                  askConfirm={askConfirm}
                  pushToast={pushToast}
                />
              </>
            ) : null}
          </>
        )}
      </main>

      <footer className="k-footer">
        <Link
          to="/"
          state={{ enterFrom: 'left' }}
          data-testid="footer-order-link"
        >
          {orderEntryLabel}
        </Link>
      </footer>

      {sheet?.type === 'dish' ? (
        <DishSheet
          key={
            sheet.dish
              ? `dish-${sheet.dish.id}`
              : dishSubmission
                ? `review-${dishSubmission.id}`
                : 'dish-new'
          }
          dish={sheet.dish}
          submission={dishSubmission}
          categories={menu.categories}
          aiStatus={aiStatus}
          onRefreshAiStatus={handleRefreshAiStatus}
          askConfirm={askConfirm}
          onClose={closeDishSheet}
          onSaved={handleDishSaved}
          onSyncMenu={handleSyncMenu}
          suspended={confirm !== null}
        />
      ) : null}

      {sheet?.type === 'category' ? (
        <CategorySheet
          key={sheet.category ? `category-${sheet.category.id}` : 'category-new'}
          category={sheet.category}
          onClose={() => setSheet(null)}
          onSaved={handleCategorySaved}
          onSyncMenu={handleSyncMenu}
        />
      ) : null}

      {dishDetail ? (
        <KitchenDishDetailSheet
          dishId={dishDetail.dishId}
          fallbackName={dishDetail.name}
          canEdit={canManage}
          categories={menu.categories}
          onClose={() => setDishDetail(null)}
          onEdit={(dish) => {
            setReturnDishDetail(dishDetail);
            setDishDetail(null);
            void openDishSheet(null, dish);
          }}
        />
      ) : null}

      {recordOrder ? (
        <KitchenOrderRecordSheet
          key={recordOrder.id}
          order={recordOrder}
          onClose={() => setRecordOrderId(null)}
        />
      ) : null}

      {reviewSubmission ? (
        <ReviewSubmissionSheet
          key={reviewSubmission.id}
          submission={reviewSubmission}
          categories={menu.categories}
          onClose={() => setReviewSubmission(null)}
          onEdit={handleReviewEdit}
          onReject={handleReviewReject}
        />
      ) : null}

      {confirm ? <ConfirmDialog {...confirm} onResult={handleConfirmResult} /> : null}

      <ToastStack toasts={toasts} />
    </div>
  );
}
