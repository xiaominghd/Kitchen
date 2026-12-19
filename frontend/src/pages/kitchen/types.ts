import type { AiStatusResponse, Category, Dish } from '../../types';

export type KitchenTab = 'orders' | 'history' | 'menu' | 'access';

/** 订单列表的更新来源：本地操作、SSE 推送或主动全量同步。 */
export type OrdersSource = 'sse' | 'sync' | 'local';

export type ToastType = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
}

export interface ConfirmOptions {
  title: string;
  text: string;
  /** 默认「确定」。 */
  okText?: string;
  /** 默认「再想想」。 */
  cancelText?: string;
  /** 默认 true（危险操作为红色按钮）。 */
  danger?: boolean;
}

export interface AiStatusState {
  loading: boolean;
  data: AiStatusResponse | null;
  error: string | null;
}

export type SheetState =
  | { type: 'dish'; dish: Dish | null }
  | { type: 'category'; category: Category | null };
