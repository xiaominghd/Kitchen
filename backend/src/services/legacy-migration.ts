import fs from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { migrateDatabase } from '../db/sql';
import { isWellFormedIdentifier, sanitizeText } from '../validation';
import type { Logger } from '../logger';
import type {
  CancelledBy,
  DishIngredient,
  OrderItem,
  OrderStatus
} from '../types';

const LEGACY_MIGRATION_KEY = 'legacy_data_import_v1';
const ACTIVE_STATUSES: OrderStatus[] = ['pending', 'accepted', 'cooking'];
const KNOWN_STATUSES = new Set<OrderStatus>(['pending', 'accepted', 'cooking', 'done', 'cancelled']);
const SERVE_OPTIONS = new Set([0, 30, 60, 90, 120]);
const DEFAULT_COLORS = ['#FFE4D5', '#F4A983'];
const DEFAULT_EMOJI = '🍽️';
const DEFAULT_CATEGORY_EMOJI = '🍚';
const COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

interface LegacyCategory {
  id: string;
  name: string;
  emoji: string;
  position: number;
}

interface LegacyDish {
  id: string;
  name: string;
  emoji: string;
  category: string;
  description: string;
  tag: string;
  minutes: number;
  difficulty: string;
  colors: string[];
  image: null;
  ingredients: DishIngredient[];
  calories: number | null;
  steps: string[];
  position: number;
}

interface LegacyOrder {
  id: string;
  number: number;
  items: OrderItem[];
  note: string;
  serveAfterMinutes: number;
  status: OrderStatus;
  createdAt: Date;
  updatedAt: Date;
  acceptedAt: Date | null;
  cookingAt: Date | null;
  doneAt: Date | null;
  cancelledAt: Date | null;
  cancelledBy: CancelledBy | null;
  cancelReason: string | null;
  lastAddedAt: Date | null;
}

export interface LegacyMigrationCounts {
  categories: number;
  dishes: number;
  orders: number;
  orderItems: number;
}

export interface LegacyMigrationResult {
  imported: boolean;
  alreadyMigrated: boolean;
  counts: LegacyMigrationCounts;
  skippedOrders: number;
  legacyNextNumber: number;
  sequenceNextNumber: number;
  importedAt: string | null;
}

interface NormalizedOrders {
  orders: LegacyOrder[];
  skippedOrders: number;
  legacyMaxNumber: number;
  legacyNextNumber: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, max: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = sanitizeText(value).trim();
  if (!trimmed) return fallback;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function rawString(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const clean = sanitizeText(value);
  return clean.length > max ? clean.slice(0, max) : clean;
}

function normalizeColors(value: unknown): string[] {
  if (!Array.isArray(value) || value.length !== 2) return [...DEFAULT_COLORS];
  const colors: string[] = [];
  for (const color of value) {
    if (typeof color !== 'string' || !COLOR_PATTERN.test(color.trim())) {
      return [...DEFAULT_COLORS];
    }
    colors.push(color.trim());
  }
  return colors;
}

function normalizeMinutes(value: unknown): number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 240
    ? (value as number)
    : 10;
}

function normalizeIngredients(value: unknown): DishIngredient[] {
  if (!Array.isArray(value)) return [];
  const result: DishIngredient[] = [];
  for (const raw of value.slice(0, 20)) {
    if (!isPlainObject(raw)) continue;
    const name = text(raw.name, 30);
    if (!name) continue;
    const amount = text(raw.amount, 30);
    result.push({ name, amount });
  }
  return result;
}

function normalizeCalories(value: unknown): number | null {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > 5000) return null;
  return numeric;
}

function normalizeSteps(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const raw of value.slice(0, 20)) {
    if (typeof raw !== 'string') continue;
    const step = sanitizeText(raw).trim();
    if (!step) continue;
    result.push(step.length > 500 ? step.slice(0, 500) : step);
  }
  return result;
}

function normalizeMenu(
  raw: Record<string, unknown>,
  logger: Logger
): { categories: LegacyCategory[]; dishes: LegacyDish[] } {
  const rawCategories = Array.isArray(raw.categories) ? raw.categories : [];
  const rawDishes = Array.isArray(raw.dishes) ? raw.dishes : [];
  const categories: LegacyCategory[] = [];
  const categoryIds = new Set<string>();

  for (const entry of rawCategories) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string') continue;
    const id = entry.id.trim();
    if (!isWellFormedIdentifier(id) || id === 'all' || categoryIds.has(id)) continue;
    const name = text(entry.name, 16);
    if (!name) continue;
    const emoji = text(entry.emoji, 16, DEFAULT_CATEGORY_EMOJI);
    categoryIds.add(id);
    categories.push({
      id,
      name,
      emoji: emoji || DEFAULT_CATEGORY_EMOJI,
      position: categories.length
    });
  }

  if (categories.length === 0) {
    logger.warn('[迁移] 旧菜单没有可用分类，已补充默认分类 home。');
    categories.push({ id: 'home', name: '家常菜', emoji: DEFAULT_CATEGORY_EMOJI, position: 0 });
    categoryIds.add('home');
  }

  const dishes: LegacyDish[] = [];
  const dishIds = new Set<string>();
  for (const entry of rawDishes) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string') continue;
    const id = entry.id.trim();
    if (!isWellFormedIdentifier(id) || dishIds.has(id)) continue;
    const name = text(entry.name, 30);
    if (!name) continue;

    let category = typeof entry.category === 'string' ? entry.category.trim() : '';
    if (!categoryIds.has(category)) category = categories[0].id;

    const colors = normalizeColors(entry.colors);
    dishes.push({
      id,
      name,
      emoji: text(entry.emoji, 16, DEFAULT_EMOJI) || DEFAULT_EMOJI,
      category,
      description: text(entry.description, 200),
      tag: text(entry.tag, 20),
      minutes: normalizeMinutes(entry.minutes),
      difficulty: text(entry.difficulty, 12, '简单') || '简单',
      colors,
      // 旧系统的图片文件不随 JSON 迁移，避免引用不存在的 image。
      image: null,
      ingredients: normalizeIngredients(entry.ingredients),
      calories: normalizeCalories(entry.calories),
      steps: normalizeSteps(entry.steps),
      position: dishes.length
    });
    dishIds.add(id);
  }

  return { categories, dishes };
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function normalizeQty(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 1;
  return Math.min(9, Math.max(1, Math.trunc(numeric)));
}

function normalizeItemMinutes(value: unknown): number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 600
    ? (value as number)
    : 10;
}

function normalizeOrders(raw: Record<string, unknown>, logger: Logger): NormalizedOrders {
  const rawOrders = Array.isArray(raw.orders) ? raw.orders : [];
  const rawNextNumber = Number.isInteger(raw.nextNumber) ? (raw.nextNumber as number) : 0;
  const orders: LegacyOrder[] = [];
  const seenIds = new Set<string>();
  const seenNumbers = new Set<number>();
  let skippedOrders = 0;
  let legacyMaxNumber = 0;
  let activeSeen = false;
  const rawActiveOrders = rawOrders.length;

  if (!Array.isArray(raw.orders)) {
    logger.warn('[迁移] 旧订单文件没有 orders 数组，按空订单迁移。');
  }

  for (const entry of rawOrders) {
    if (!isPlainObject(entry)) {
      skippedOrders += 1;
      continue;
    }

    if (Number.isInteger(entry.number)) {
      legacyMaxNumber = Math.max(legacyMaxNumber, entry.number as number);
    }

    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const number = entry.number;
    const status = entry.status;
    if (!isWellFormedIdentifier(id) || !Number.isInteger(number) || typeof status !== 'string' || !KNOWN_STATUSES.has(status as OrderStatus)) {
      skippedOrders += 1;
      logger.warn(`[迁移] 跳过格式不正确或未知状态的旧订单（id=${id || 'unknown'}）。`);
      continue;
    }
    if (seenIds.has(id) || seenNumbers.has(number as number)) {
      skippedOrders += 1;
      logger.warn(`[迁移] 跳过重复 id 或订单号的旧订单 #${number}。`);
      continue;
    }

    const rawItems = Array.isArray(entry.items) ? entry.items : [];
    const items: OrderItem[] = [];
    for (const item of rawItems) {
      if (!isPlainObject(item) || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
      if (!isWellFormedIdentifier(item.id)) continue;
      const name = sanitizeText(item.name).trim();
      if (!name) continue;
      const emoji = typeof item.emoji === 'string' ? sanitizeText(item.emoji).trim() : '';
      items.push({
        id: item.id,
        name,
        emoji: emoji || DEFAULT_EMOJI,
        minutes: normalizeItemMinutes(item.minutes),
        qty: normalizeQty(item.qty)
      });
    }
    if (items.length === 0) {
      skippedOrders += 1;
      logger.warn(`[迁移] 跳过没有有效菜品的旧订单 #${number}。`);
      continue;
    }

    const createdAt = parseDate(entry.createdAt);
    if (!createdAt) {
      skippedOrders += 1;
      logger.warn(`[迁移] 跳过时间不正确的旧订单 #${number}。`);
      continue;
    }
    const updatedAt = parseDate(entry.updatedAt) ?? createdAt;

    const orderStatus = status as OrderStatus;
    if (ACTIVE_STATUSES.includes(orderStatus)) {
      if (activeSeen) {
        skippedOrders += 1;
        logger.warn(`[迁移] 旧数据存在多个活动订单，已跳过多余的 #${number}。`);
        continue;
      }
      activeSeen = true;
    }

    seenIds.add(id);
    seenNumbers.add(number as number);

    const cancelledBy =
      entry.cancelledBy === 'chef' || entry.cancelledBy === 'customer'
        ? (entry.cancelledBy as CancelledBy)
        : null;
    const cancelReasonText = rawString(entry.cancelReason, 200).trim();
    const serveAfterMinutes = SERVE_OPTIONS.has(Number(entry.serveAfterMinutes))
      ? Number(entry.serveAfterMinutes)
      : 0;

    orders.push({
      id,
      number: number as number,
      items,
      note: rawString(entry.note, 200),
      serveAfterMinutes,
      status: orderStatus,
      createdAt,
      updatedAt,
      acceptedAt: parseDate(entry.acceptedAt),
      cookingAt: parseDate(entry.cookingAt),
      doneAt: parseDate(entry.doneAt),
      cancelledAt: parseDate(entry.cancelledAt),
      cancelledBy,
      cancelReason: cancelReasonText || null,
      lastAddedAt: parseDate(entry.lastAddedAt)
    });
  }

  if (rawActiveOrders > 0 && orders.length === 0) {
    logger.warn('[迁移] 旧订单中没有可迁移记录。');
  }

  const legacyNextNumber = Math.max(rawNextNumber, legacyMaxNumber + 1);
  return { orders, skippedOrders, legacyMaxNumber, legacyNextNumber };
}

async function readLegacyJson(dataDir: string, filename: string, label: string): Promise<Record<string, unknown>> {
  const filePath = path.join(dataDir, filename);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    throw new Error(`旧数据 ${label} 读取或解析失败。`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`旧数据 ${label} 顶层结构不正确。`);
  }
  return parsed;
}

function markerCounts(value: unknown): LegacyMigrationCounts {
  if (!isPlainObject(value)) {
    return { categories: 0, dishes: 0, orders: 0, orderItems: 0 };
  }
  const read = (key: string): number => {
    const candidate = value[key];
    return Number.isInteger(candidate) && (candidate as number) >= 0 ? (candidate as number) : 0;
  };
  return {
    categories: read('categories'),
    dishes: read('dishes'),
    orders: read('orders'),
    orderItems: read('orderItems')
  };
}

async function setNextOrderNumber(client: import('pg').PoolClient, target: number): Promise<number> {
  const stateResult = await client.query<{ last_value: string; is_called: boolean }>(
    "SELECT last_value::text AS last_value, is_called FROM order_number_seq"
  );
  const state = stateResult.rows[0];
  const lastValue = BigInt(state.last_value);
  const currentNext = state.is_called ? lastValue + 1n : lastValue;
  let desired = BigInt(Math.max(0, Math.trunc(target)));
  if (desired < currentNext) desired = currentNext;

  if (desired > currentNext) {
    await client.query("SELECT setval('order_number_seq', $1::bigint, false)", [desired.toString()]);
  }
  return Number(desired);
}

export async function migrateLegacyData(options: {
  pool: Pool;
  dataDir: string;
  logger: Logger;
}): Promise<LegacyMigrationResult> {
  const { pool, dataDir, logger } = options;
  await migrateDatabase(pool);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_legacy_migration_v1')::bigint)");

    const existingMarkerResult = await client.query<{ value: unknown }>(
      'SELECT value FROM app_meta WHERE key = $1',
      [LEGACY_MIGRATION_KEY]
    );
    if (existingMarkerResult.rows[0]) {
      const marker = isPlainObject(existingMarkerResult.rows[0].value) ? existingMarkerResult.rows[0].value : {};
      await client.query('COMMIT');
      logger.info('[迁移] 检测到迁移标记，跳过重复导入。');
      return {
        imported: false,
        alreadyMigrated: true,
        counts: markerCounts(marker.counts),
        skippedOrders: Number.isInteger(marker.skippedOrders) ? (marker.skippedOrders as number) : 0,
        legacyNextNumber: Number.isInteger(marker.legacyNextNumber) ? (marker.legacyNextNumber as number) : 0,
        sequenceNextNumber: Number.isInteger(marker.sequenceNextNumber) ? (marker.sequenceNextNumber as number) : 0,
        importedAt: typeof marker.importedAt === 'string' ? marker.importedAt : null
      };
    }

    const rawMenu = await readLegacyJson(dataDir, 'menu.json', 'menu.json');
    const rawOrders = await readLegacyJson(dataDir, 'orders.json', 'orders.json');
    const menu = normalizeMenu(rawMenu, logger);
    const normalizedOrders = normalizeOrders(rawOrders, logger);

    const counts: LegacyMigrationCounts = { categories: 0, dishes: 0, orders: 0, orderItems: 0 };

    for (const category of menu.categories) {
      const inserted = await client.query(
        `INSERT INTO categories (id, name, emoji, position)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING`,
        [category.id, category.name, category.emoji, category.position]
      );
      if ((inserted.rowCount ?? 0) === 0) {
        logger.warn(`[迁移] 分类 ${category.id} 与现有数据冲突，已跳过。`);
        continue;
      }
      counts.categories += inserted.rowCount ?? 0;
    }

    for (const dish of menu.dishes) {
      const inserted = await client.query(
        `INSERT INTO dishes
          (id, name, emoji, category_id, description, tag, difficulty, minutes, colors,
           image, ingredients, calories, steps, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11::jsonb, $12, $13::jsonb, $14)
         ON CONFLICT DO NOTHING`,
        [
          dish.id,
          dish.name,
          dish.emoji,
          dish.category,
          dish.description,
          dish.tag,
          dish.difficulty,
          dish.minutes,
          JSON.stringify(dish.colors),
          dish.image,
          JSON.stringify(dish.ingredients),
          dish.calories,
          JSON.stringify(dish.steps),
          dish.position
        ]
      );
      if ((inserted.rowCount ?? 0) === 0) {
        logger.warn(`[迁移] 菜品 ${dish.id} 与现有数据冲突，已跳过。`);
        continue;
      }
      counts.dishes += inserted.rowCount ?? 0;
    }

    let skippedOrders = normalizedOrders.skippedOrders;
    // 旧系统没有“点餐的地方”概念，迁移到默认地方。
    await client.query(
      `INSERT INTO dining_tables(id, name, emoji, position)
       VALUES ('home', '小两口食堂', '🍚', 0)
       ON CONFLICT (id) DO NOTHING`
    );
    for (const order of normalizedOrders.orders) {
      const inserted = await client.query(
        `INSERT INTO orders
          (id, number, table_id, note, serve_after_minutes, status, created_at, updated_at,
           accepted_at, cooking_at, done_at, cancelled_at, cancelled_by, cancel_reason, last_added_at)
         VALUES ($1, $2, 'home', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT DO NOTHING`,
        [
          order.id,
          order.number,
          order.note,
          order.serveAfterMinutes,
          order.status,
          order.createdAt,
          order.updatedAt,
          order.acceptedAt,
          order.cookingAt,
          order.doneAt,
          order.cancelledAt,
          order.cancelledBy,
          order.cancelReason,
          order.lastAddedAt
        ]
      );
      if ((inserted.rowCount ?? 0) === 0) {
        skippedOrders += 1;
        logger.warn(`[迁移] 订单 #${order.number} 与现有数据冲突，已跳过。`);
        continue;
      }
      counts.orders += 1;

      for (const [index, item] of order.items.entries()) {
        await client.query(
          `INSERT INTO order_items (order_id, dish_id, name, emoji, minutes, qty, position)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [order.id, item.id, item.name, item.emoji, item.minutes, item.qty, index]
        );
        counts.orderItems += 1;
      }
    }

    const sequenceNextNumber = await setNextOrderNumber(client, normalizedOrders.legacyNextNumber);
    const importedAt = new Date().toISOString();
    const marker = {
      version: 1,
      importedAt,
      counts,
      skippedOrders,
      legacyNextNumber: normalizedOrders.legacyNextNumber,
      sequenceNextNumber
    };
    await client.query(
      `INSERT INTO app_meta(key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [LEGACY_MIGRATION_KEY, JSON.stringify(marker)]
    );
    await client.query('COMMIT');

    logger.info(
      `[迁移] 完成：分类 ${counts.categories}，菜品 ${counts.dishes}，订单 ${counts.orders}，`
      + `订单菜品 ${counts.orderItems}，跳过订单 ${skippedOrders}；下一个订单号 ${sequenceNextNumber}。`
    );

    return {
      imported: true,
      alreadyMigrated: false,
      counts,
      skippedOrders,
      legacyNextNumber: normalizedOrders.legacyNextNumber,
      sequenceNextNumber,
      importedAt
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // 保留原始错误。
    }
    throw error;
  } finally {
    client.release();
  }
}
