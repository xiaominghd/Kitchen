import type { Order } from '../types';

export const MAX_ORDER_TITLE = 30;
export const MAX_ORDER_REVIEW = 300;
export const MAX_ORDER_PHOTOS = 6;

/** 订单是否已经写入了任何用餐记录内容。 */
export function hasMealRecord(order: Order): boolean {
  return Boolean(
    (order.title && order.title.trim()) ||
      order.rating != null ||
      (order.review && order.review.trim()) ||
      (Array.isArray(order.photos) && order.photos.length > 0)
  );
}

/** 后端新加的字段在旧响应里可能缺失，统一按空值兜底。 */
export function orderPhotos(order: Order): Order['photos'] {
  return Array.isArray(order.photos) ? order.photos : [];
}
