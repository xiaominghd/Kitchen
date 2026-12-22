import type { AiStatusResponse, Category, KitchenDish } from '../../types';

export type KitchenTab =
  | 'orders'
  | 'review'
  | 'history'
  | 'menu'
  | 'members'
  | 'access';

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
  | { type: 'dish'; dish: KitchenDish | null }
  | { type: 'category'; category: Category | null };

/** 后厨订单小票上点开菜品时，先记录 id 与订单快照里的名字。 */
export interface KitchenDishDetailTarget {
  dishId: string;
  name: string;
}
