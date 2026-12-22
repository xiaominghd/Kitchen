import crypto from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { httpError, errorCode } from '../errors';
import { assertWellFormedText, isWellFormedIdentifier, toStrictNumber } from '../validation';
import type { Db } from '../db/sql';
import { withTransaction } from '../db/transaction';
import type { Logger } from '../logger';
import { parseImageDataUrl, removeOrderPhotoFileBestEffort, saveOrderPhoto } from './images';
import type { Order, OrderItem, OrderPhoto, OrderStatus, CancelledBy } from '../types';

export const ACTIVE_STATUSES: OrderStatus[] = ['pending', 'accepted', 'cooking'];
const ALL_STATUSES = new Set<OrderStatus>(['pending', 'accepted', 'cooking', 'done', 'cancelled']);
const SERVE_OPTIONS = new Set([0, 30, 60, 90, 120]);
const HISTORY_LIMIT = 400;
const MAX_ORDER_TITLE = 30;
const MAX_ORDER_REVIEW = 300;
const MAX_ORDER_PHOTOS = 6;

type OrderAction = 'accept' | 'start' | 'finish';

const TRANSITIONS: Record<OrderAction, { from: OrderStatus[]; to: OrderStatus; stamp: string }> = {
  accept: { from: ['pending'], to: 'accepted', stamp: 'accepted_at' },
  start: { from: ['accepted'], to: 'cooking', stamp: 'cooking_at' },
  finish: { from: ['cooking'], to: 'done', stamp: 'done_at' }
};

interface OrderRow {
  id: string;
  number: number;
  table_id: string;
  table_name: string;
  created_by_user_id: string | null;
  created_by_name: string;
  note: string;
  title: string;
  rating: number | null;
  review: string;
  serve_after_minutes: number;
  status: OrderStatus;
  created_at: Date | string;
  updated_at: Date | string;
  accepted_at: Date | string | null;
  cooking_at: Date | string | null;
  done_at: Date | string | null;
  cancelled_at: Date | string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  last_added_at: Date | string | null;
}

interface OrderItemRow {
  order_id: string;
  dish_id: string;
  name: string;
  emoji: string;
  minutes: number;
  qty: number;
}

interface OrderPhotoRow {
  id: string;
  order_id: string;
  filename: string;
}

interface DishSnapshotRow {
  id: string;
  name: string;
  emoji: string;
  minutes: number;
}

interface ResolveResult {
  order: Order;
  orders: Order[];
  incoming: OrderItem[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function toIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function optionalIso(value: Date | string | null): string | undefined {
  return value === null ? undefined : toIso(value);
}

function orderPhotoUrl(orderId: string, photoId: string): string {
  return `/api/orders/${orderId}/photos/${photoId}`;
}

function mapOrder(row: OrderRow, items: OrderItem[], photos: OrderPhoto[]): Order {
  const order: Order = {
    id: row.id,
    number: row.number,
    tableId: row.table_id,
    tableName: row.table_name,
    items,
    note: row.note,
    title: row.title,
    rating: row.rating,
    review: row.review,
    photos,
    serveAfterMinutes: row.serve_after_minutes,
    status: row.status,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };

  if (row.created_by_name.trim()) order.orderedByName = row.created_by_name.trim();
  if (row.created_by_user_id) order.orderedByUserId = row.created_by_user_id;

  const acceptedAt = optionalIso(row.accepted_at);
  if (acceptedAt) order.acceptedAt = acceptedAt;
  const cookingAt = optionalIso(row.cooking_at);
  if (cookingAt) order.cookingAt = cookingAt;
  const doneAt = optionalIso(row.done_at);
  if (doneAt) order.doneAt = doneAt;
  const cancelledAt = optionalIso(row.cancelled_at);
  if (cancelledAt) order.cancelledAt = cancelledAt;
  if (row.cancelled_by === 'chef' || row.cancelled_by === 'customer') {
    order.cancelledBy = row.cancelled_by;
  }
  if (row.cancel_reason !== null) order.cancelReason = row.cancel_reason;
  const lastAddedAt = optionalIso(row.last_added_at);
  if (lastAddedAt) order.lastAddedAt = lastAddedAt;

  return order;
}

interface OrderListFilter {
  tableId?: string | null;
  tableIds?: string[] | null;
}

async function listOrders(db: Db, filter: OrderListFilter = {}): Promise<Order[]> {
  const tableId = filter.tableId;
  const tableIds = Array.isArray(filter.tableIds) ? filter.tableIds : null;
  let where = '';
  let params: unknown[] = [];
  if (typeof tableId === 'string' && tableId.length > 0) {
    where = 'WHERE o.table_id = $1';
    params = [tableId];
  } else if (tableIds) {
    if (tableIds.length === 0) {
      where = 'WHERE false';
    } else {
      where = 'WHERE o.table_id = ANY($1::text[])';
      params = [tableIds];
    }
  }
  const ordersResult = await db.query<OrderRow>(
    `SELECT o.id, o.number, o.table_id, t.name AS table_name,
            o.created_by_user_id, o.created_by_name,
            o.note, o.title, o.rating, o.review,
            o.serve_after_minutes, o.status, o.created_at, o.updated_at, o.accepted_at,
            o.cooking_at, o.done_at, o.cancelled_at, o.cancelled_by, o.cancel_reason, o.last_added_at
     FROM orders o
     JOIN dining_tables t ON t.id = o.table_id
     ${where}
     ORDER BY o.created_at DESC, o.number DESC`,
    params
  );
  if (ordersResult.rows.length === 0) return [];

  const orderIds = ordersResult.rows.map((row) => row.id);
  const itemsResult = await db.query<OrderItemRow>(
    `SELECT order_id, dish_id, name, emoji, minutes, qty
     FROM order_items
     WHERE order_id = ANY($1::text[])
     ORDER BY order_id ASC, position ASC, id ASC`,
    [orderIds]
  );
  const photosResult = await db.query<OrderPhotoRow>(
    `SELECT id, order_id, filename
     FROM order_photos
     WHERE order_id = ANY($1::text[])
     ORDER BY order_id ASC, position ASC, id ASC`,
    [orderIds]
  );

  const itemsByOrder = new Map<string, OrderItem[]>();
  for (const row of itemsResult.rows) {
    const list = itemsByOrder.get(row.order_id) ?? [];
    list.push({
      id: row.dish_id,
      name: row.name,
      emoji: row.emoji,
      minutes: row.minutes,
      qty: row.qty
    });
    itemsByOrder.set(row.order_id, list);
  }
  const photosByOrder = new Map<string, OrderPhoto[]>();
  for (const row of photosResult.rows) {
    const list = photosByOrder.get(row.order_id) ?? [];
    list.push({ id: row.id, url: orderPhotoUrl(row.order_id, row.id) });
    photosByOrder.set(row.order_id, list);
  }

  return ordersResult.rows.map((row) =>
    mapOrder(
      row,
      itemsByOrder.get(row.id) ?? [],
      photosByOrder.get(row.id) ?? []
    )
  );
}

async function getOrderById(db: Db, id: string): Promise<Order | null> {
  const orderResult = await db.query<OrderRow>(
    `SELECT o.id, o.number, o.table_id, t.name AS table_name,
            o.created_by_user_id, o.created_by_name,
            o.note, o.title, o.rating, o.review,
            o.serve_after_minutes, o.status, o.created_at, o.updated_at, o.accepted_at,
            o.cooking_at, o.done_at, o.cancelled_at, o.cancelled_by, o.cancel_reason, o.last_added_at
     FROM orders o
     JOIN dining_tables t ON t.id = o.table_id
     WHERE o.id = $1`,
    [id]
  );
  const row = orderResult.rows[0];
  if (!row) return null;

  const itemsResult = await db.query<OrderItemRow>(
    `SELECT order_id, dish_id, name, emoji, minutes, qty
     FROM order_items WHERE order_id = $1
     ORDER BY position ASC, id ASC`,
    [id]
  );
  const photosResult = await db.query<OrderPhotoRow>(
    `SELECT id, order_id, filename
     FROM order_photos WHERE order_id = $1
     ORDER BY position ASC, id ASC`,
    [id]
  );
  const items = itemsResult.rows.map((item) => ({
    id: item.dish_id,
    name: item.name,
    emoji: item.emoji,
    minutes: item.minutes,
    qty: item.qty
  }));
  const photos = photosResult.rows.map((photo) => ({
    id: photo.id,
    url: orderPhotoUrl(photo.order_id, photo.id)
  }));
  return mapOrder(row, items, photos);
}

function isPlainItem(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function resolveItems(client: PoolClient, input: unknown): Promise<OrderItem[]> {
  if (!Array.isArray(input) || input.length === 0) {
    throw httpError(400, '至少要点一道菜。', 'EMPTY_ORDER');
  }
  if (input.length > 20) {
    throw httpError(400, '一次最多点 20 道菜。', 'TOO_MANY_ITEMS');
  }

  const merged = new Map<string, OrderItem>();
  for (const raw of input) {
    if (!isPlainItem(raw) || !isWellFormedIdentifier(raw.id)) {
      throw httpError(400, '菜品信息不完整。', 'BAD_ITEM');
    }

    const dishResult = await client.query<DishSnapshotRow>(
      'SELECT id, name, emoji, minutes FROM dishes WHERE id = $1',
      [raw.id]
    );
    const dish = dishResult.rows[0];
    if (!dish) {
      throw httpError(400, `菜单里没有这道菜：${raw.id}`, 'UNKNOWN_DISH');
    }

    const qty = toStrictNumber(raw.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 9) {
      throw httpError(400, `${dish.name} 只能点 1 到 9 份。`, 'BAD_QUANTITY');
    }

    const existing = merged.get(dish.id);
    if (existing) {
      if (existing.qty + qty > 9) {
        throw httpError(400, `${dish.name} 最多点 9 份。`, 'TOO_MANY_OF_ONE');
      }
      existing.qty += qty;
    } else {
      merged.set(dish.id, {
        id: dish.id,
        name: dish.name,
        emoji: dish.emoji,
        minutes: dish.minutes,
        qty
      });
    }
  }

  return [...merged.values()];
}

function cleanNote(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw httpError(400, '备注格式不正确。', 'BAD_NOTE');
  }
  const note = value.replace(/\r\n/g, '\n').trim();
  assertWellFormedText(note, '给大厨的话', 'BAD_NOTE');
  if (note.length > 200) {
    throw httpError(400, '给大厨的话最多 200 个字。', 'NOTE_TOO_LONG');
  }
  return note;
}

function cleanOrderTitle(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw httpError(400, '订单名称格式不正确。', 'BAD_ORDER_TITLE');
  }
  const title = value.replace(/[\r\n]+/g, ' ').trim();
  assertWellFormedText(title, '订单名称', 'BAD_ORDER_TITLE');
  if (title.length > MAX_ORDER_TITLE) {
    throw httpError(400, `订单名称最多 ${MAX_ORDER_TITLE} 个字。`, 'BAD_ORDER_TITLE');
  }
  return title;
}

function cleanOrderRating(value: unknown): number | null {
  if (value === null || value === '') return null;
  const rating = toStrictNumber(value);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw httpError(400, '评分需要是 1 到 5 星。', 'BAD_ORDER_RATING');
  }
  return rating;
}

function cleanOrderReview(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw httpError(400, '用餐记录格式不正确。', 'BAD_ORDER_REVIEW');
  }
  const review = value.replace(/\r\n/g, '\n').trim();
  assertWellFormedText(review, '用餐记录', 'BAD_ORDER_REVIEW');
  if (review.length > MAX_ORDER_REVIEW) {
    throw httpError(400, `用餐记录最多 ${MAX_ORDER_REVIEW} 个字。`, 'BAD_ORDER_REVIEW');
  }
  return review;
}

function normalizeServeAfter(value: unknown): number {
  if (value === undefined || value === null) return 0;
  const minutes = toStrictNumber(value);
  if (!SERVE_OPTIONS.has(minutes)) {
    throw httpError(400, '开饭时间选项不正确。', 'BAD_SERVE_TIME');
  }
  return minutes;
}

function isActiveStatus(status: string): status is OrderStatus {
  return ACTIVE_STATUSES.includes(status as OrderStatus);
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  return (
    errorCode(error) === '23505' &&
    Boolean(error && typeof error === 'object' && 'constraint' in error && error.constraint === constraint)
  );
}

async function trimHistory(client: PoolClient): Promise<void> {
  await client.query(
    `DELETE FROM orders
     WHERE status IN ('done', 'cancelled')
       AND id NOT IN (
         SELECT id FROM orders
         WHERE status IN ('done', 'cancelled')
         ORDER BY created_at DESC, number DESC
         LIMIT $1
       )`,
    [HISTORY_LIMIT]
  );
}

async function readOrderState(
  client: PoolClient,
  orderId: string,
  scope: OrderScope
): Promise<{ order: Order; orders: Order[] }> {
  const order = await getOrderById(client, orderId);
  if (!order) {
    // 在事务中刚写入的订单正常不会走到这里；保持稳定的错误响应。
    throw httpError(500, '服务器开小差了，请稍后再试。', 'INTERNAL_ERROR');
  }
  return { order, orders: await listOrders(client, listFilterForScope(scope)) };
}

export interface OrderScope {
  /** true 表示后厨侧身份，可以推进订单状态；false 表示点餐方（只能取消自己的待接单订单）。 */
  isAdmin: boolean;
  /** 点餐方会话所属的地方；后厨侧为 null。 */
  tableId: string | null;
  /**
   * 后厨侧可以看到的地方范围；null/undefined 表示全部（主理人或旧管理密码），
   * 数组表示只限这些地方（按地方分配的大厨）。
   */
  allowedTableIds?: string[] | null;
}

const ADMIN_SCOPE: OrderScope = { isAdmin: true, tableId: null, allowedTableIds: null };

function listFilterForScope(scope: OrderScope): OrderListFilter {
  if (scope.isAdmin) {
    return {
      tableIds: Array.isArray(scope.allowedTableIds) ? scope.allowedTableIds : null
    };
  }
  return { tableId: scopeTableForQuery(scope) };
}

function assertCodeAllowed(orderTableId: string, scope: OrderScope): void {
  if (scope.isAdmin) {
    if (
      Array.isArray(scope.allowedTableIds) &&
      !scope.allowedTableIds.includes(orderTableId)
    ) {
      throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
    }
    return;
  }
  if (scope.tableId !== orderTableId) {
    throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
  }
}

function assertCanEditRecord(scope: OrderScope): void {
  if (scope.isAdmin) {
    throw httpError(403, '只有点餐方可以填写用餐记录。', 'FORBIDDEN');
  }
}

function assertRecordEditable(status: OrderStatus): void {
  if (status === 'cancelled') {
    throw httpError(409, '这一单已经取消，不能填写用餐记录。', 'ORDER_CANCELLED');
  }
}

function scopeTableForQuery(scope: OrderScope): string | null {
  if (scope.isAdmin) return null;
  if (!scope.tableId) {
    throw httpError(401, '请先选择要点餐的地方。', 'AUTH_REQUIRED');
  }
  return scope.tableId;
}

export class OrderService {
  private readonly pool: Pool;
  private readonly uploadDir: string;
  private readonly logger: Logger;

  constructor(options: { pool: Pool; uploadDir: string; logger: Logger }) {
    this.pool = options.pool;
    this.uploadDir = options.uploadDir;
    this.logger = options.logger;
  }

  async listOrders(scope: OrderScope = ADMIN_SCOPE): Promise<Order[]> {
    return listOrders(this.pool, listFilterForScope(scope));
  }

  async getOrder(id: string): Promise<Order | null> {
    return getOrderById(this.pool, id);
  }

  async getOrderForScope(id: string, scope: OrderScope): Promise<Order> {
    if (!isWellFormedIdentifier(id)) {
      throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
    }
    const order = await this.getOrder(id);
    if (!order) {
      throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
    }
    assertCodeAllowed(order.tableId, scope);
    return order;
  }

  async getPhotoFilename(
    orderId: string,
    photoId: string,
    scope: OrderScope
  ): Promise<string | null> {
    if (!isWellFormedIdentifier(orderId) || !isWellFormedIdentifier(photoId)) {
      return null;
    }
    const result = await this.pool.query<{ filename: string; table_id: string }>(
      `SELECT p.filename, o.table_id
       FROM order_photos p
       JOIN orders o ON o.id = p.order_id
       WHERE p.id = $2 AND p.order_id = $1`,
      [orderId, photoId]
    );
    const row = result.rows[0];
    if (!row) return null;
    assertCodeAllowed(row.table_id, scope);
    return row.filename;
  }

  async createOrder(
    input: unknown,
    scope: OrderScope = ADMIN_SCOPE,
    attribution: { userId?: string | null; name?: string } = {}
  ): Promise<{ order: Order; orders: Order[] }> {
    if (!isPlainObject(input)) {
      throw httpError(400, '请求格式不正确。', 'BAD_JSON');
    }

    return withTransaction(this.pool, async (client) => {
      // 与旧系统一致的校验顺序：先校验菜品/备注/开饭时间，再检查活动订单。
      const items = await resolveItems(client, input.items);
      const note = cleanNote(input.note);
      const serveAfterMinutes = normalizeServeAfter(input.serveAfterMinutes);

      let tableId = scopeTableForQuery(scope);
      if (scope.isAdmin) {
        const requestedTable = typeof input.tableId === 'string' ? input.tableId.trim() : '';
        if (requestedTable && !isWellFormedIdentifier(requestedTable)) {
          throw httpError(400, '点餐的地方不正确。', 'BAD_TABLE');
        }
        if (requestedTable) {
          tableId = requestedTable;
        } else {
          const defaultTable = await client.query<{ id: string }>(
            'SELECT id FROM dining_tables ORDER BY position ASC, created_at ASC, id ASC LIMIT 1'
          );
          tableId = defaultTable.rows[0]?.id ?? null;
        }
        if (!tableId) {
          throw httpError(400, '还没有可以点餐的地方。', 'BAD_TABLE');
        }
      }

      const tableExists = await client.query('SELECT 1 FROM dining_tables WHERE id = $1', [tableId]);
      if ((tableExists.rowCount ?? 0) === 0) {
        throw httpError(400, '点餐的地方不存在。', 'BAD_TABLE');
      }

      // 串行化“创建订单”，避免并发创建时无谓地消耗订单号；
      // 真正防止两桌同时出现活动单的最后一道防线仍是唯一索引。
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_order_create:' || $1)::bigint)",
        [tableId]
      );
      const activeResult = await client.query(
        'SELECT 1 FROM orders WHERE table_id = $2 AND status = ANY($1::text[]) LIMIT 1',
        [ACTIVE_STATUSES, tableId]
      );
      if ((activeResult.rowCount ?? 0) > 0) {
        throw httpError(
          409,
          '这个地方已经有一单在进行中，可以加到那一单里。',
          'ACTIVE_ORDER_EXISTS'
        );
      }

      const numberResult = await client.query<{ number: number }>(
        "SELECT nextval('order_number_seq')::int AS number"
      );
      const now = new Date();
      const id = `ord_${crypto.randomUUID()}`;

      try {
        await client.query(
          `INSERT INTO orders
            (id, number, table_id, note, serve_after_minutes, status, created_at, updated_at,
             created_by_user_id, created_by_name)
           VALUES ($1, $2, $3, $4, $5, 'pending', $6, $6, $7, $8)`,
          [
            id,
            numberResult.rows[0].number,
            tableId,
            note,
            serveAfterMinutes,
            now,
            attribution.userId ?? null,
            (attribution.name ?? '').trim().slice(0, 40)
          ]
        );
      } catch (error) {
        if (isUniqueViolation(error, 'orders_one_active_table_unique')) {
          throw httpError(
            409,
            '这个地方已经有一单在进行中，可以加到那一单里。',
            'ACTIVE_ORDER_EXISTS'
          );
        }
        throw error;
      }

      for (const [index, item] of items.entries()) {
        await client.query(
          `INSERT INTO order_items (order_id, dish_id, name, emoji, minutes, qty, position)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id, item.id, item.name, item.emoji, item.minutes, item.qty, index]
        );
      }

      await trimHistory(client);
      const state = await readOrderState(client, id, scope);
      return state;
    });
  }

  async addItems(
    orderId: string,
    input: unknown,
    scope: OrderScope = ADMIN_SCOPE
  ): Promise<ResolveResult> {
    if (!isPlainObject(input)) {
      throw httpError(400, '请求格式不正确。', 'BAD_JSON');
    }
    if (!isWellFormedIdentifier(orderId)) {
      throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
    }

    return withTransaction(this.pool, async (client) => {
      const orderResult = await client.query<{ id: string; status: OrderStatus; table_id: string }>(
        'SELECT id, status, table_id FROM orders WHERE id = $1 FOR UPDATE',
        [orderId]
      );
      const orderRow = orderResult.rows[0];
      if (!orderRow) throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
      assertCodeAllowed(orderRow.table_id, scope);
      if (!isActiveStatus(orderRow.status)) {
        throw httpError(409, '这一单已经结束了，重新下一单吧。', 'ORDER_NOT_ACTIVE');
      }

      const incoming = await resolveItems(client, input.items);

      const existingResult = await client.query<{ id: string; dish_id: string; qty: number; position: number }>(
        'SELECT id, dish_id, qty, position FROM order_items WHERE order_id = $1 ORDER BY position ASC, id ASC',
        [orderId]
      );

      interface PlannedLine {
        dbId: string;
        dishId: string;
        qty: number;
        isNew: boolean;
      }
      const lines = new Map<string, PlannedLine>();
      for (const row of existingResult.rows) {
        lines.set(row.dish_id, {
          dbId: row.id,
          dishId: row.dish_id,
          qty: row.qty,
          isNew: false
        });
      }

      for (const item of incoming) {
        const line = lines.get(item.id);
        if (line) {
          if (line.qty + item.qty > 9) {
            throw httpError(400, `${item.name} 最多点 9 份。`, 'TOO_MANY_OF_ONE');
          }
          line.qty += item.qty;
        } else {
          lines.set(item.id, {
            dbId: '',
            dishId: item.id,
            qty: item.qty,
            isNew: true
          });
        }
      }

      if (lines.size > 20) {
        throw httpError(400, '一单最多 20 道菜。', 'TOO_MANY_ITEMS');
      }

      let maxPositionResult = await client.query<{ position: number }>(
        'SELECT COALESCE(MAX(position), -1) AS position FROM order_items WHERE order_id = $1',
        [orderId]
      );
      let maxPosition = maxPositionResult.rows[0].position;

      for (const item of incoming) {
        const line = lines.get(item.id)!;
        if (line.isNew) {
          maxPosition += 1;
          await client.query(
            `INSERT INTO order_items (order_id, dish_id, name, emoji, minutes, qty, position)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [orderId, item.id, item.name, item.emoji, item.minutes, line.qty, maxPosition]
          );
        } else {
          await client.query('UPDATE order_items SET qty = $2 WHERE id = $1', [line.dbId, line.qty]);
        }
      }

      const now = new Date();
      await client.query(
        'UPDATE orders SET last_added_at = $2, updated_at = $2 WHERE id = $1',
        [orderId, now]
      );
      await trimHistory(client);
      const state = await readOrderState(client, orderId, scope);
      return { ...state, incoming };
    });
  }

  async updateOrder(
    orderId: string,
    input: unknown,
    scope: OrderScope = ADMIN_SCOPE
  ): Promise<{ order: Order; orders: Order[]; action: 'accept' | 'start' | 'finish' | 'cancel'; cancelledBy?: CancelledBy }> {
    if (!isPlainObject(input)) {
      throw httpError(400, '请求格式不正确。', 'BAD_JSON');
    }
    if (!isWellFormedIdentifier(orderId)) {
      throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
    }

    return withTransaction(this.pool, async (client) => {
      const orderResult = await client.query<{ id: string; status: OrderStatus; table_id: string }>(
        'SELECT id, status, table_id FROM orders WHERE id = $1 FOR UPDATE',
        [orderId]
      );
      const orderRow = orderResult.rows[0];
      if (!orderRow) throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
      assertCodeAllowed(orderRow.table_id, scope);

      const action = input.action;
      if (typeof action !== 'string') {
        throw httpError(400, '缺少订单操作。', 'BAD_ACTION');
      }
      if (!scope.isAdmin && action !== 'cancel') {
        throw httpError(403, '只有后厨管理端可以操作订单进度。', 'FORBIDDEN');
      }

      if (action === 'cancel') {
        if (orderRow.status !== 'pending' && orderRow.status !== 'accepted') {
          throw httpError(409, '这一单已经在做了，取消不了啦。', 'INVALID_TRANSITION');
        }

        const reason = cleanNote(input.reason);
        const requestedBy: CancelledBy | null = scope.isAdmin
          ? input.by === 'chef' || input.by === 'customer'
            ? (input.by as CancelledBy)
            : null
          : 'customer';
        const now = new Date();
        await client.query(
          `UPDATE orders SET
             status = 'cancelled',
             cancelled_at = $2,
             updated_at = $2,
             cancelled_by = CASE WHEN $3::text IS NOT NULL THEN $3 ELSE cancelled_by END,
             cancel_reason = CASE WHEN $4 <> '' THEN $4 ELSE cancel_reason END
           WHERE id = $1`,
          [orderId, now, requestedBy, reason]
        );
        await trimHistory(client);
        const state = await readOrderState(client, orderId, scope);
        return {
          ...state,
          action: 'cancel',
          cancelledBy: requestedBy === 'chef' ? 'chef' : 'customer'
        };
      }

      if (action !== 'accept' && action !== 'start' && action !== 'finish') {
        throw httpError(400, '不认识的订单操作。', 'BAD_ACTION');
      }
      const transition = TRANSITIONS[action];
      if (!transition.from.includes(orderRow.status)) {
        throw httpError(409, '订单状态已经变了，请刷新后再试。', 'INVALID_TRANSITION');
      }

      const now = new Date();
      await client.query(
        `UPDATE orders SET status = $2, ${transition.stamp} = $3, updated_at = $3 WHERE id = $1`,
        [orderId, transition.to, now]
      );
      await trimHistory(client);
      const state = await readOrderState(client, orderId, scope);
      return { ...state, action };
    });
  }

  async updateRecord(
    orderId: string,
    input: unknown,
    scope: OrderScope = ADMIN_SCOPE
  ): Promise<{ order: Order; orders: Order[] }> {
    if (!isPlainObject(input)) {
      throw httpError(400, '请求格式不正确。', 'BAD_JSON');
    }
    if (!isWellFormedIdentifier(orderId)) {
      throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
    }
    if (!hasOwn(input, 'title') && !hasOwn(input, 'rating') && !hasOwn(input, 'review')) {
      throw httpError(400, '缺少用餐记录内容。', 'BAD_ORDER_RECORD');
    }

    return withTransaction(this.pool, async (client) => {
      const orderResult = await client.query<{
        status: OrderStatus;
        table_id: string;
        title: string;
        rating: number | null;
        review: string;
      }>(
        'SELECT status, table_id, title, rating, review FROM orders WHERE id = $1 FOR UPDATE',
        [orderId]
      );
      const orderRow = orderResult.rows[0];
      if (!orderRow) throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
      assertCodeAllowed(orderRow.table_id, scope);
      assertCanEditRecord(scope);
      assertRecordEditable(orderRow.status);

      const title = hasOwn(input, 'title') ? cleanOrderTitle(input.title) : orderRow.title;
      const rating = hasOwn(input, 'rating') ? cleanOrderRating(input.rating) : orderRow.rating;
      const review = hasOwn(input, 'review') ? cleanOrderReview(input.review) : orderRow.review;

      await client.query(
        'UPDATE orders SET title = $2, rating = $3, review = $4, updated_at = now() WHERE id = $1',
        [orderId, title, rating, review]
      );
      return readOrderState(client, orderId, scope);
    });
  }

  async addPhoto(
    orderId: string,
    input: unknown,
    scope: OrderScope = ADMIN_SCOPE
  ): Promise<{ order: Order; orders: Order[] }> {
    if (!isPlainObject(input)) {
      throw httpError(400, '请求格式不正确。', 'BAD_JSON');
    }
    if (!isWellFormedIdentifier(orderId)) {
      throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
    }
    const image = parseImageDataUrl(input.imageData);
    let savedFilename: string | null = null;

    try {
      return await withTransaction(this.pool, async (client) => {
        const orderResult = await client.query<{ status: OrderStatus; table_id: string }>(
          'SELECT status, table_id FROM orders WHERE id = $1 FOR UPDATE',
          [orderId]
        );
        const orderRow = orderResult.rows[0];
        if (!orderRow) throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
        assertCodeAllowed(orderRow.table_id, scope);
        assertCanEditRecord(scope);
        assertRecordEditable(orderRow.status);

        const countResult = await client.query<{ count: number }>(
          'SELECT COUNT(*)::int AS count FROM order_photos WHERE order_id = $1',
          [orderId]
        );
        if ((countResult.rows[0]?.count ?? 0) >= MAX_ORDER_PHOTOS) {
          throw httpError(409, `每单最多 ${MAX_ORDER_PHOTOS} 张照片。`, 'PHOTO_LIMIT');
        }

        const filename = await saveOrderPhoto(this.uploadDir, image);
        savedFilename = filename;
        const photoId = `photo_${crypto.randomUUID()}`;
        const positionResult = await client.query<{ position: number }>(
          `SELECT COALESCE(MAX(position), -1) + 1 AS position
           FROM order_photos WHERE order_id = $1`,
          [orderId]
        );
        await client.query(
          `INSERT INTO order_photos (id, order_id, filename, position)
           VALUES ($1, $2, $3, $4)`,
          [photoId, orderId, filename, positionResult.rows[0]?.position ?? 0]
        );
        await client.query('UPDATE orders SET updated_at = now() WHERE id = $1', [orderId]);
        return readOrderState(client, orderId, scope);
      });
    } catch (error) {
      if (savedFilename) {
        await removeOrderPhotoFileBestEffort(
          this.uploadDir,
          savedFilename,
          this.logger,
          '新增用餐照片失败，'
        );
      }
      throw error;
    }
  }

  async removePhoto(
    orderId: string,
    photoId: string,
    scope: OrderScope = ADMIN_SCOPE
  ): Promise<{ order: Order; orders: Order[] }> {
    if (!isWellFormedIdentifier(orderId) || !isWellFormedIdentifier(photoId)) {
      throw httpError(404, '没有找到这张照片。', 'PHOTO_NOT_FOUND');
    }

    const result = await withTransaction(this.pool, async (client) => {
      const orderResult = await client.query<{ status: OrderStatus; table_id: string }>(
        'SELECT status, table_id FROM orders WHERE id = $1 FOR UPDATE',
        [orderId]
      );
      const orderRow = orderResult.rows[0];
      if (!orderRow) throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
      assertCodeAllowed(orderRow.table_id, scope);
      assertCanEditRecord(scope);
      assertRecordEditable(orderRow.status);

      const photoResult = await client.query<{ filename: string }>(
        'SELECT filename FROM order_photos WHERE id = $2 AND order_id = $1',
        [orderId, photoId]
      );
      const photo = photoResult.rows[0];
      if (!photo) throw httpError(404, '没有找到这张照片。', 'PHOTO_NOT_FOUND');

      await client.query('DELETE FROM order_photos WHERE id = $2 AND order_id = $1', [
        orderId,
        photoId
      ]);
      await client.query('UPDATE orders SET updated_at = now() WHERE id = $1', [orderId]);
      const state = await readOrderState(client, orderId, scope);
      return { ...state, filename: photo.filename };
    });

    await removeOrderPhotoFileBestEffort(
      this.uploadDir,
      result.filename,
      this.logger,
      '删除用餐照片时，'
    );
    return { order: result.order, orders: result.orders };
  }

  async clearHistory(): Promise<Order[]> {
    let filenames: string[] = [];
    const orders = await withTransaction(this.pool, async (client) => {
      const photosResult = await client.query<{ filename: string }>(
        `SELECT p.filename
         FROM order_photos p
         JOIN orders o ON o.id = p.order_id
         WHERE o.status IN ('done', 'cancelled')`
      );
      filenames = photosResult.rows.map((row) => row.filename);
      await client.query("DELETE FROM orders WHERE status IN ('done', 'cancelled')");
      return listOrders(client);
    });

    for (const filename of filenames) {
      await removeOrderPhotoFileBestEffort(
        this.uploadDir,
        filename,
        this.logger,
        '清空历史记录时，'
      );
    }
    return orders;
  }
}

export function isKnownOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === 'string' && ALL_STATUSES.has(value as OrderStatus);
}
