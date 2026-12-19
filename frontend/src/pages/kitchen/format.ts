import { ApiError } from '../../lib/api';
import type { Category, Dish, DishIngredient, MenuSnapshot, Order } from '../../types';
import {
  COLOR_PRESETS,
  HEX_COLOR_PATTERN,
  isActiveStatus
} from './constants';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function fmtTime(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '--:--';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function sameLocalDay(a: Date, b: Date): boolean {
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

export function sumQty(items: Order['items'] | undefined): number {
  return (Array.isArray(items) ? items : []).reduce(
    (total, item) => total + (Number(item && item.qty) || 0),
    0
  );
}

/** 订单列表（含历史）按创建时间倒序，与旧页面一致。 */
export function sortOrders(list: Order[]): Order[] {
  return [...list].sort((a, b) => {
    const delta = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    return delta !== 0 ? delta : (Number(b.number) || 0) - (Number(a.number) || 0);
  });
}

/** 活动小票按先来后到排列，与旧页面一致。 */
export function sortActiveOrders(list: Order[]): Order[] {
  return list
    .filter((order) => isActiveStatus(order.status))
    .sort((a, b) => {
      const delta = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return delta !== 0 ? delta : (Number(a.number) || 0) - (Number(b.number) || 0);
    });
}

export function serveLabel(order: Order): string {
  const minutes = Number(order.serveAfterMinutes) || 0;
  if (!minutes) return '尽快开饭';
  const created = new Date(order.createdAt).getTime();
  if (Number.isNaN(created)) return `约 ${minutes} 分钟后开饭`;
  const target = new Date(created + minutes * 60000);
  return `希望 ${fmtTime(target)} 左右开饭`;
}

export function safeColors(colors: unknown): [string, string] {
  if (
    Array.isArray(colors) &&
    colors.length === 2 &&
    colors.every((color) => typeof color === 'string' && HEX_COLOR_PATTERN.test(color))
  ) {
    return [colors[0] as string, colors[1] as string];
  }
  return [COLOR_PRESETS[0].colors[0], COLOR_PRESETS[0].colors[1]];
}

export function sameColors(a: unknown, b: unknown): boolean {
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === 2 &&
    b.length === 2 &&
    String(a[0]).toLowerCase() === String(b[0]).toLowerCase() &&
    String(a[1]).toLowerCase() === String(b[1]).toLowerCase()
  );
}

function normalizeDishRecord(raw: UnknownRecord): Dish | null {
  const id = typeof raw.id === 'string' ? raw.id : '';
  const name = typeof raw.name === 'string' ? raw.name : '';
  if (!id || !name) return null;

  const rawMinutes = Number(raw.minutes);
  const minutes =
    Number.isInteger(rawMinutes) && rawMinutes >= 1 && rawMinutes <= 240 ? rawMinutes : 10;

  const ingredients: DishIngredient[] = [];
  if (Array.isArray(raw.ingredients)) {
    for (const item of raw.ingredients) {
      if (!isRecord(item) || typeof item.name !== 'string') continue;
      ingredients.push({
        name: item.name,
        amount: typeof item.amount === 'string' ? item.amount : ''
      });
    }
  }

  const steps = Array.isArray(raw.steps)
    ? raw.steps.filter((step): step is string => typeof step === 'string')
    : [];

  const rawCalories = raw.calories;
  const calories =
    typeof rawCalories === 'number' &&
    Number.isInteger(rawCalories) &&
    rawCalories >= 0 &&
    rawCalories <= 5000
      ? rawCalories
      : null;

  return {
    id,
    name,
    emoji: typeof raw.emoji === 'string' && raw.emoji ? raw.emoji : '🍽️',
    category: typeof raw.category === 'string' ? raw.category : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    tag: typeof raw.tag === 'string' ? raw.tag : '',
    minutes,
    difficulty: typeof raw.difficulty === 'string' && raw.difficulty ? raw.difficulty : '简单',
    colors: safeColors(raw.colors),
    image: typeof raw.image === 'string' && raw.image.trim() ? raw.image : null,
    ingredients,
    calories,
    steps
  };
}

/**
 * 把 GET /api/menu 或 SSE menu 载荷规范化为页面内部使用的菜单快照。
 * 旧菜品缺少 image / ingredients / calories / steps 时补空默认值。
 */
export function normalizeMenu(snapshot: {
  categories?: unknown;
  dishes?: unknown;
}): MenuSnapshot {
  const categories: Category[] = [];
  if (Array.isArray(snapshot.categories)) {
    for (const raw of snapshot.categories) {
      if (!isRecord(raw)) continue;
      const id = typeof raw.id === 'string' ? raw.id : '';
      const name = typeof raw.name === 'string' ? raw.name : '';
      if (!id || !name) continue;
      categories.push({
        id,
        name,
        emoji: typeof raw.emoji === 'string' && raw.emoji ? raw.emoji : '🍽️'
      });
    }
  }

  const dishes: Dish[] = [];
  if (Array.isArray(snapshot.dishes)) {
    for (const raw of snapshot.dishes) {
      if (!isRecord(raw)) continue;
      const dish = normalizeDishRecord(raw);
      if (dish) dishes.push(dish);
    }
  }

  return { categories, dishes };
}

export function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

export function isMissingOrConflictError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 409);
}
