import { Navigate, Route, Routes } from 'react-router-dom';
import { SessionProvider, useSession } from './auth/SessionContext';
import { api } from './lib/api';
import AdminAuthPage from './pages/AdminAuthPage';
import EntryPage from './pages/EntryPage';
import HistoryPage from './pages/HistoryPage';
import KitchenPage from './pages/KitchenPage';
import OrderPage from './pages/OrderPage';
import { BrandMark } from './pages/order/Icons';
import { useOverlaySwipeDismiss } from './hooks/useOverlaySwipeDismiss';

function BootSplash({ message = '正在打开小食堂…' }: { message?: string }) {
  return (
    <div className="entry-page">
      <div className="entry-card entry-splash">
        <span className="entry-brand-mark" aria-hidden="true">
          <BrandMark />
        </span>
        <p role="status">{message}</p>
      </div>
    </div>
  );
}

function SessionError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="entry-page">
      <div className="entry-card entry-splash">
        <span className="entry-brand-mark" aria-hidden="true">
          <BrandMark />
        </span>
        <h1>没连上小食堂</h1>
        <p>检查一下网络，或者确认电脑上的食堂已经启动。</p>
        <button className="entry-btn entry-btn-primary" type="button" onClick={onRetry}>
          再试一次
        </button>
      </div>
    </div>
  );
}

function OrderRoute({ mode }: { mode: 'order' | 'history' }) {
  const session = useSession();
  if (!session.loaded) return <BootSplash />;
  if (!session.order) {
    if (session.error) {
      return <SessionError onRetry={() => void session.refresh()} />;
    }
    return <EntryPage onEntered={() => session.refresh()} />;
  }

  const logout = async () => {
    try {
      await api.logout('order');
    } finally {
      await session.refresh();
    }
  };

  return mode === 'order' ? (
    <OrderPage
      identity={session.order}
      onLogout={logout}
      canSwitchKitchen={Boolean(
        session.order && (session.order.isAdmin || session.order.isChef)
      )}
    />
  ) : (
    <HistoryPage identity={session.order} />
  );
}

function KitchenRoute() {
  const session = useSession();
  if (!session.loaded) return <BootSplash message="正在打开后厨…" />;

  if (session.kitchen.allowed) {
    const logout = async () => {
      try {
        await api.logout('all');
      } finally {
        await session.refresh();
      }
    };
    return (
      <KitchenPage
        onLogout={logout}
        canManage={session.admin.authenticated || session.kitchen.isAdmin}
        viewerName={session.order?.userName ?? null}
        hasOrderSession={Boolean(session.order)}
      />
    );
  }

  if (session.error) {
    return <SessionError onRetry={() => void session.refresh()} />;
  }

  return (
    <AdminAuthPage
      mode={session.admin.configured ? 'login' : 'setup'}
      onDone={() => session.refresh()}
    />
  );
}

export default function App() {
  useOverlaySwipeDismiss();
  return (
    <SessionProvider>
      <Routes>
        <Route path="/" element={<OrderRoute mode="order" />} />
        <Route path="/history" element={<OrderRoute mode="history" />} />
        <Route path="/kitchen" element={<KitchenRoute />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </SessionProvider>
  );
}
