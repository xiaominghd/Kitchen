/**
 * 点餐页的纯函数与本地存储工具。
 * 只依赖共享类型；不包含 React 状态，方便页面与弹层组件复用。
 */

import type { CSSProperties } from 'react';
import type {
  Category,
  Dish,
  DishIngredient,
  Order,
  OrderItem,
  OrderStatus,
  ServeAfterMinutes
} from '../../types';

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

export const ACTIVE_STATUSES: ReadonlySet<OrderStatus> = new Set<OrderStatus>([
  'pending',
  'accepted',
  'cooking'
]);

export const STATUS_LABEL: Record<OrderStatus, string> = {
  pending: '等待接单',
  accepted: '已接单',
  cooking: '烹饪中',
  done: '已开饭',
  cancelled: '已取消'
};

export const TRACKER_COPY: Record<
  'pending' | 'accepted' | 'cooking',
  { title: string; sub: string }
> = {
  pending: {
    title: '订单已经递到厨房',
    sub: '等大厨接单，想加菜可以直接挑，会并进这一单。'
  },
  accepted: {
    title: '大厨接单啦',
    sub: '正在备料，马上开火，还可以继续加菜。'
  },
  cooking: {
    title: '灶上正香着',
    sub: '这一单正在做，马上就能开饭。'
  }
};

export const PROGRESS_LABELS = ['已下单', '已接单', '烹饪中', '开饭'] as const;

export const SERVE_CHOICES: ReadonlyArray<{
  minutes: ServeAfterMinutes;
  label: string;
}> = [
  { minutes: 0, label: '尽快开饭' },
  { minutes: 30, label: '30 分钟后' },
  { minutes: 60, label: '1 小时后' },
  { minutes: 90, label: '1.5 小时后' },
  { minutes: 120, label: '2 小时后' }
];

export const FAVORITES_KEY = 'xld-order-favorites';
export const CART_KEY = 'xld-order-cart';

export const CELEBRATE_COLORS = [
  '#E7633C',
  '#F3C46B',
  '#6D8B63',
  '#F3A9A0',
  '#C9A36A',
  '#A9C3B0'
];

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const DEFAULT_COLORS: [string, string] = ['#FFE4D5', '#F4A983'];

export const BASE_TITLE = '小两口食堂 · 今天想吃点什么';

/* -------------------------------------------------------------------------- */
/* 基础类型守卫                                                                */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/* -------------------------------------------------------------------------- */
/* 菜单规范化（兼容旧数据与缺字段）                                            */
/* -------------------------------------------------------------------------- */

export interface NormalizedMenu {
  categories: Category[];
  dishes: Dish[];
}

export function normalizeColors(value: unknown): [string, string] {
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every(
      (color) => typeof color === 'string' && COLOR_RE.test(color.trim())
    )
  ) {
    return [value[0].trim(), value[1].trim()];
  }
  return [...DEFAULT_COLORS] as [string, string];
}

export type ArtStyle = CSSProperties & {
  '--art-a': string;
  '--art-b': string;
};

export function artStyle(colors: unknown): ArtStyle {
  const [first, second] = normalizeColors(colors);
  return { '--art-a': first, '--art-b': second };
}

function normalizeIngredients(value: unknown): DishIngredient[] {
  if (!Array.isArray(value)) return [];
  const ingredients: DishIngredient[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const name = asTrimmedString(raw.name);
    if (!name) continue;
    let amount = '';
    if (typeof raw.amount === 'string') amount = raw.amount.trim();
    else if (asFiniteNumber(raw.amount) !== null) amount = String(raw.amount);
    ingredients.push({ name, amount });
  }
  return ingredients;
}

function normalizeSteps(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const steps: string[] = [];
  for (const raw of value) {
    const step = asTrimmedString(raw);
    if (step) steps.push(step);
  }
  return steps;
}

function normalizeCalories(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

/**
 * 把 /api/menu 或 SSE 推送的数据整理成稳定的菜单快照。
 * 缺字段、空数组、图片为空、分类丢失、非法配色等都按旧点餐页的方式降级。
 */
export function normalizeMenuPayload(data: unknown): NormalizedMenu {
  const source = isRecord(data) ? data : {};
  const rawCategories = Array.isArray(source.categories) ? source.categories : [];
  const rawDishes = Array.isArray(source.dishes) ? source.dishes : [];

  const categories: Category[] = [];
  const categoryIds = new Set<string>();
  for (const raw of rawCategories) {
    if (!isRecord(raw)) continue;
    const id = asTrimmedString(raw.id);
    if (!id || id === 'all' || categoryIds.has(id)) continue;
    const name = asTrimmedString(raw.name);
    if (!name) continue;
    categoryIds.add(id);
    categories.push({
      id,
      name,
      emoji: asTrimmedString(raw.emoji) || '🍽️'
    });
  }

  if (categories.length === 0) {
    categories.push({ id: 'home', name: '家常菜', emoji: '🍚' });
    categoryIds.add('home');
  }

  const dishes: Dish[] = [];
  const dishIds = new Set<string>();
  for (const raw of rawDishes) {
    if (!isRecord(raw)) continue;
    const id = asTrimmedString(raw.id);
    const name = asTrimmedString(raw.name);
    if (!id || !name || dishIds.has(id)) continue;

    const rawCategory = asTrimmedString(raw.category);
    const category = categoryIds.has(rawCategory)
      ? rawCategory
      : categories[0].id;

    const minutes =
      typeof raw.minutes === 'number' &&
      Number.isInteger(raw.minutes) &&
      raw.minutes >= 1 &&
      raw.minutes <= 240
        ? raw.minutes
        : 10;

    const image = asTrimmedString(raw.image);

    dishIds.add(id);
    dishes.push({
      id,
      name,
      emoji: asTrimmedString(raw.emoji) || '🍽️',
      category,
      description: asTrimmedString(raw.description),
      tag: asTrimmedString(raw.tag),
      minutes,
      difficulty: asTrimmedString(raw.difficulty) || '简单',
      colors: normalizeColors(raw.colors),
      image: image || null,
      ingredients: normalizeIngredients(raw.ingredients),
      calories: normalizeCalories(raw.calories),
      steps: normalizeSteps(raw.steps)
    });
  }

  return { categories, dishes };
}

export function menuSignature(menu: NormalizedMenu): string {
  return JSON.stringify({
    categories: menu.categories.map((category) => [
      category.id,
      category.name,
      category.emoji
    ]),
    dishes: menu.dishes.map((dish) => [
      dish.id,
      dish.name,
      dish.emoji,
      dish.category,
      dish.description,
      dish.tag,
      dish.minutes,
      dish.difficulty,
      dish.colors,
      dish.image,
      dish.ingredients.map((ingredient) => [
        ingredient.name,
        ingredient.amount
      ]),
      dish.calories,
      dish.steps
    ])
  });
}

/* -------------------------------------------------------------------------- */
/* localStorage                                                                */
/* -------------------------------------------------------------------------- */

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 隐私模式或存储被禁用时不影响点餐。
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // 忽略。
  }
}

export function readFavorites(): Set<string> {
  const favorites = new Set<string>();
  const raw = safeGet(FAVORITES_KEY);
  if (!raw) return favorites;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      safeRemove(FAVORITES_KEY);
      return favorites;
    }
    for (const value of parsed) {
      if (typeof value === 'string' && value.trim()) {
        favorites.add(value.trim());
      }
    }
  } catch {
    safeRemove(FAVORITES_KEY);
  }
  return favorites;
}

export function writeFavorites(favorites: Iterable<string>): void {
  const list = [...favorites];
  if (list.length === 0) {
    safeRemove(FAVORITES_KEY);
    return;
  }
  safeSet(FAVORITES_KEY, JSON.stringify(list));
}

export function readCart(): Record<string, number> {
  const cart: Record<string, number> = {};
  const raw = safeGet(CART_KEY);
  if (!raw) return cart;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      safeRemove(CART_KEY);
      return cart;
    }
    for (const [id, value] of Object.entries(parsed)) {
      const qty = Math.min(9, Math.max(0, Math.floor(Number(value) || 0)));
      if (id && qty > 0) cart[id] = qty;
    }
  } catch {
    safeRemove(CART_KEY);
  }
  return cart;
}

export function writeCart(cart: Record<string, number>): void {
  const entries = Object.entries(cart).filter(
    ([id, qty]) => Boolean(id) && Number.isFinite(qty) && qty > 0
  );
  if (entries.length === 0) {
    safeRemove(CART_KEY);
    return;
  }
  safeSet(CART_KEY, JSON.stringify(Object.fromEntries(entries)));
}

/* -------------------------------------------------------------------------- */
/* 购物车                                                                      */
/* -------------------------------------------------------------------------- */

export interface CartLine {
  dish: Dish;
  qty: number;
}

export function buildCartLines(
  cart: Record<string, number>,
  dishMap: ReadonlyMap<string, Dish>
): CartLine[] {
  const lines: CartLine[] = [];
  for (const [id, qty] of Object.entries(cart)) {
    const dish = dishMap.get(id);
    if (dish && qty > 0) lines.push({ dish, qty });
  }
  return lines;
}

export function cartCount(lines: ReadonlyArray<CartLine>): number {
  return lines.reduce((total, line) => total + (Number(line.qty) || 0), 0);
}

export function estimateCartMinutes(lines: ReadonlyArray<CartLine>): number {
  if (lines.length === 0) return 0;
  const base = Math.max(
    ...lines.map((line) => Number(line.dish.minutes) || 10)
  );
  const extraLines = Math.max(0, lines.length - 1);
  const extraQty = Math.max(
    0,
    lines.reduce((total, line) => total + line.qty, 0) - lines.length
  );
  return base + extraLines * 5 + extraQty * 3;
}

/* -------------------------------------------------------------------------- */
/* 订单                                                                        */
/* -------------------------------------------------------------------------- */

function timeOf(value: unknown): number {
  const time = new Date(value as string | number | Date).getTime();
  return Number.isFinite(time) ? time : 0;
}

export function sortOrders(list: ReadonlyArray<Order> | null | undefined): Order[] {
  return [...(list || [])].sort((a, b) => {
    const delta =
      timeOf(b.createdAt) - timeOf(a.createdAt);
    return delta !== 0 ? delta : (Number(b.number) || 0) - (Number(a.number) || 0);
  });
}

export function getActiveOrder(orders: ReadonlyArray<Order>): Order | null {
  return orders.find((order) => ACTIVE_STATUSES.has(order.status)) || null;
}

export function getLastDoneOrder(orders: ReadonlyArray<Order>): Order | null {
  const done = orders.filter((order) => order.status === 'done');
  if (done.length === 0) return null;
  done.sort(
    (a, b) =>
      timeOf(b.doneAt || b.updatedAt || b.createdAt) -
      timeOf(a.doneAt || a.updatedAt || a.createdAt)
  );
  return done[0];
}

export function orderEndedAt(order: Order): string {
  return (
    order.doneAt ||
    order.cancelledAt ||
    order.updatedAt ||
    order.createdAt ||
    ''
  );
}

/** 历史订单：已完成和已取消，按结束时间倒序。 */
export function getHistoryOrders(orders: ReadonlyArray<Order>): Order[] {
  return orders
    .filter((order) => order.status === 'done' || order.status === 'cancelled')
    .sort((a, b) => timeOf(orderEndedAt(b)) - timeOf(orderEndedAt(a)));
}

export function orderSignature(list: ReadonlyArray<Order>): string {
  return sortOrders(list)
    .map((order) => {
      const items = (Array.isArray(order.items) ? order.items : [])
        .map((item) => `${item.id}x${item.qty}`)
        .join(',');
      return `${order.id}:${order.status}:${order.updatedAt || ''}:${items}`;
    })
    .join('|');
}

export function sumQty(items: ReadonlyArray<OrderItem> | null | undefined): number {
  return (items || []).reduce(
    (total, item) => total + (Number(item.qty) || 0),
    0
  );
}

export function missingPreview(names: ReadonlyArray<string>): string {
  const shown = names
    .slice(0, 2)
    .map((name) => `「${name}」`)
    .join('、');
  return `${shown}${names.length > 2 ? ' 等' : ''}`;
}

/* -------------------------------------------------------------------------- */
/* 时间与文案                                                                  */
/* -------------------------------------------------------------------------- */

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function timeWord(date: Date = new Date()): string {
  const hour = date.getHours();
  return hour >= 16 || hour < 4 ? '今晚' : '今天';
}

export function dateLabel(date: Date = new Date()): string {
  return `${date.getMonth() + 1}月${date.getDate()}日 · ${WEEKDAYS[date.getDay()]}`;
}

export function fmtTime(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '--:--';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatDateTime(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (sameLocalDay(date, now)) return `今天 ${fmtTime(date)}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${fmtTime(date)}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${fmtTime(date)}`;
}

export function serveLabel(order: Order): string {
  if (!order.serveAfterMinutes) return '尽快开饭';
  const created = new Date(order.createdAt).getTime();
  if (Number.isNaN(created)) return `约 ${order.serveAfterMinutes} 分钟后开饭`;
  const target = new Date(created + order.serveAfterMinutes * 60000);
  return `希望 ${fmtTime(target)} 左右开饭`;
}

export function prefersReducedMotion(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/* -------------------------------------------------------------------------- */
/* 空态                                                                        */
/* -------------------------------------------------------------------------- */

export interface OrderFilter {
  category: string;
  query: string;
  favOnly: boolean;
}

export type EmptyStateAction = 'refresh-menu' | 'reset-filters';

export interface EmptyStateInfo {
  spinner: boolean;
  glyph: string;
  title: string;
  text: string;
  buttons: Array<{
    action: EmptyStateAction;
    label: string;
    style: 'soft' | 'primary';
  }>;
}

export function getEmptyStateInfo(args: {
  menu: NormalizedMenu | null;
  filter: OrderFilter;
  favoriteCount: number;
}): EmptyStateInfo {
  const { menu, filter, favoriteCount } = args;
  if (!menu) {
    return {
      spinner: true,
      glyph: '',
      title: '正在翻开菜单…',
      text: '稍等一下，马上就好。',
      buttons: []
    };
  }

  const dishes = menu.dishes;
  const query = filter.query.trim();

  if (dishes.length === 0) {
    return {
      spinner: false,
      glyph: '🍽️',
      title: '菜单还在准备中',
      text: '大厨还没把菜放进来，稍等一会儿再来看看。',
      buttons: [{ action: 'refresh-menu', label: '刷新菜单', style: 'soft' }]
    };
  }

  if (filter.favOnly && favoriteCount === 0) {
    return {
      spinner: false,
      glyph: '♡',
      title: '收藏夹还是空的',
      text: '看到心动的菜，点一下卡片上的小爱心，下次就能在这里找到它。',
      buttons: [
        { action: 'reset-filters', label: '去看看全部菜品', style: 'primary' }
      ]
    };
  }

  if (query || filter.category !== 'all' || filter.favOnly) {
    const category =
      filter.category !== 'all'
        ? menu.categories.find((item) => item.id === filter.category)
        : null;
    const labels: string[] = [];
    if (category) labels.push(`分类「${category.name}」`);
    if (query) labels.push(`搜索「${query}」`);
    if (filter.favOnly) labels.push('只看收藏');
    return {
      spinner: false,
      glyph: '🔎',
      title: '没有找到合适的菜',
      text: `${labels.join('、')} 下暂时没有菜，换个关键词或清空筛选再试试。`,
      buttons: [{ action: 'reset-filters', label: '清空筛选', style: 'primary' }]
    };
  }

  return {
    spinner: false,
    glyph: '🍽️',
    title: '菜单还是空的',
    text: '等大厨加几道菜再来看看吧。',
    buttons: [{ action: 'refresh-menu', label: '刷新菜单', style: 'soft' }]
  };
}
