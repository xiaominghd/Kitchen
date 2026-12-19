import { Navigate, Route, Routes } from 'react-router-dom';
import KitchenPage from './pages/KitchenPage';
import OrderPage from './pages/OrderPage';

/**
 * 应用路由（基础工程维护，页面 agent 不需要改这里）。
 *
 *   /        → 点餐页 OrderPage
 *   /kitchen → 接单/后厨页 KitchenPage
 *   /test    → 不由 React 接管；public/test.html 由 Vite 开发中间件或生产 Caddy 提供
 *
 * 页面 agent 只需替换 src/pages/OrderPage.tsx 或 src/pages/KitchenPage.tsx。
 * 其它路径统一回到点餐页，避免空白页。
 */
export default function App() {
  return (
    <Routes>
      <Route path="/" element={<OrderPage />} />
      <Route path="/kitchen" element={<KitchenPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
