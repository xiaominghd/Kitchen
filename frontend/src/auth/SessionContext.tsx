import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import type { ReactNode } from 'react';
import { api } from '../lib/api';
import type { AdminAuthState, KitchenSession, OrderIdentity } from '../types';

export interface SessionValue {
  admin: AdminAuthState;
  order: OrderIdentity | null;
  kitchen: KitchenSession;
  loaded: boolean;
  error: string;
  refreshing: boolean;
  refresh: () => Promise<void>;
}

const EMPTY_ADMIN: AdminAuthState = { configured: false, authenticated: false };
const EMPTY_KITCHEN: KitchenSession = {
  allowed: false,
  isAdmin: false,
  places: []
};

const SessionContext = createContext<SessionValue | null>(null);

/**
 * 入口层维护当前浏览器的点餐会话和管理端会话。
 * 两者相互独立：点餐页按餐桌隔离订单，后厨管理端可以看全部。
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [admin, setAdmin] = useState<AdminAuthState>(EMPTY_ADMIN);
  const [order, setOrder] = useState<OrderIdentity | null>(null);
  const [kitchen, setKitchen] = useState<KitchenSession>(EMPTY_KITCHEN);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setRefreshing(true);
    try {
      const payload = await api.getSession();
      if (requestId !== requestRef.current) return;
      setAdmin(payload.admin ?? EMPTY_ADMIN);
      setOrder(payload.order ?? null);
      setKitchen(payload.kitchen ?? EMPTY_KITCHEN);
      setError('');
    } catch (requestError) {
      if (requestId !== requestRef.current) return;
      setError(
        requestError instanceof Error
          ? requestError.message
          : '没有连上小食堂服务。'
      );
    } finally {
      if (requestId === requestRef.current) {
        setLoaded(true);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onUnauthorized = () => {
      void refresh();
    };
    window.addEventListener('xlc:unauthorized', onUnauthorized);
    return () => {
      requestRef.current += 1;
      window.removeEventListener('xlc:unauthorized', onUnauthorized);
    };
  }, [refresh]);

  const value = useMemo<SessionValue>(
    () => ({ admin, order, kitchen, loaded, error, refreshing, refresh }),
    [admin, order, kitchen, loaded, error, refreshing, refresh]
  );

  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) {
    throw new Error('useSession 必须在 SessionProvider 内使用。');
  }
  return value;
}
