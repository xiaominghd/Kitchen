import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { Pool } from 'pg';
import { HttpError, httpError } from './errors';
import type { Logger } from './logger';
import type { TrustProxySetting } from './config';
import type { MenuSnapshot } from './types';
import { MenuService } from './services/menu';
import { OrderService } from './services/orders';
import { EventHub } from './services/event-hub';
import { Notifier } from './services/notify';
import { AiService, parseAiDishInput } from './services/ai';
import {
  isValidDishImageFilename,
  readDishImageFile
} from './services/images';

export interface AppDependencies {
  pool: Pool;
  uploadDir: string;
  notify: Notifier;
  ai: AiService;
  logger: Logger;
  trustProxy?: TrustProxySetting;
}

export interface CreatedApp {
  app: Express;
  eventHub: EventHub;
  close: () => void;
}

interface BodyParserError extends Error {
  status?: number;
  statusCode?: number;
  type?: string;
  code?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function menuPayload(snapshot: MenuSnapshot): { categories: MenuSnapshot['categories']; dishes: MenuSnapshot['dishes']; serverTime: string } {
  return {
    categories: snapshot.categories,
    dishes: snapshot.dishes,
    serverTime: nowIso()
  };
}

function isDishSaveRequest(req: Request): boolean {
  const path = req.path;
  if (req.method === 'POST' && /^\/api\/menu\/dishes\/?$/.test(path)) return true;
  if (req.method === 'PATCH' && /^\/api\/menu\/dishes\/[^/]+\/?$/.test(path)) return true;
  return false;
}

export function createApp(dependencies: AppDependencies): CreatedApp {
  const { pool, uploadDir, notify, ai, logger } = dependencies;
  const app = express();
  const eventHub = new EventHub();
  const menuService = new MenuService({ pool, uploadDir, logger });
  const orderService = new OrderService({ pool });

  app.disable('x-powered-by');
  if (dependencies.trustProxy !== undefined) {
    app.set('trust proxy', dependencies.trustProxy);
  }

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const normalJson = express.json({ limit: '100kb' });
  const dishJson = express.json({ limit: '8mb' });

  // 普通 API 仍是 100 KB；仅菜品新增/编辑接口放宽到约 8 MB。
  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/')) {
      next();
      return;
    }
    const parser = isDishSaveRequest(req) ? dishJson : normalJson;
    parser(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      if (req.body === undefined) {
        req.body = {};
      } else if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) {
        next(httpError(400, '请求格式不正确。', 'BAD_JSON'));
        return;
      }
      next();
    });
  });

  app.get('/api/health', async (_req, res) => {
    const serverTime = nowIso();
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true, serverTime, db: { status: 'up' } });
    } catch {
      logger.error('[健康检查] 数据库不可用。');
      res.status(503).json({ ok: false, serverTime, db: { status: 'down' } });
    }
  });

  app.get('/api/state', async (_req, res) => {
    const orders = await orderService.listOrders();
    res.json({ ok: true, orders, serverTime: nowIso() });
  });

  app.get('/api/menu', async (_req, res) => {
    const snapshot = await menuService.getMenu();
    res.json({ ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
  });

  app.get('/api/events', async (req, res) => {
    const connection = eventHub.register(req, res);
    try {
      const [orders, menu] = await Promise.all([
        orderService.listOrders(),
        menuService.getMenu()
      ]);
      const serverTime = nowIso();
      connection.markReady([
        { event: 'orders', payload: { orders, serverTime } },
        { event: 'menu', payload: { categories: menu.categories, dishes: menu.dishes, serverTime } }
      ]);
    } catch {
      logger.error('[SSE] 初始数据读取失败，已关闭该连接。');
      connection.fail();
    }
  });

  app.get('/api/notify/status', (_req, res) => {
    res.json({ ok: true, ...notify.getStatus() });
  });

  app.get('/api/ai/status', (_req, res) => {
    res.json({ ok: true, ...ai.getStatus() });
  });

  app.post('/api/ai/dish-details', async (req, res) => {
    ai.ensureAvailable();
    const input = parseAiDishInput(req.body);
    const clientKey = req.ip || req.socket.remoteAddress || 'unknown';
    const limit = ai.consumeRateLimit(clientKey);
    if (!limit.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil(limit.retryAfterMs / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      throw httpError(429, 'AI 生成太频繁，请稍后再试。', 'AI_RATE_LIMITED');
    }

    const details = await ai.generateDishDetails(input);
    res.json({ ok: true, ...details });
  });

  app.post('/api/menu/categories', async (req, res) => {
    const snapshot = await menuService.createCategory(req.body);
    eventHub.broadcastMenu(menuPayload(snapshot));
    res.status(201).json({ ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
  });

  app.patch('/api/menu/categories/:id', async (req, res) => {
    const snapshot = await menuService.updateCategory(req.params.id, req.body);
    eventHub.broadcastMenu(menuPayload(snapshot));
    res.json({ ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
  });

  app.delete('/api/menu/categories/:id', async (req, res) => {
    const snapshot = await menuService.deleteCategory(req.params.id);
    eventHub.broadcastMenu(menuPayload(snapshot));
    res.json({ ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
  });

  app.post('/api/menu/dishes', async (req, res) => {
    const snapshot = await menuService.createDish(req.body);
    eventHub.broadcastMenu(menuPayload(snapshot));
    res.status(201).json({ ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
  });

  app.patch('/api/menu/dishes/:id', async (req, res) => {
    const snapshot = await menuService.updateDish(req.params.id, req.body);
    eventHub.broadcastMenu(menuPayload(snapshot));
    res.json({ ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
  });

  app.delete('/api/menu/dishes/:id', async (req, res) => {
    const snapshot = await menuService.deleteDish(req.params.id);
    eventHub.broadcastMenu(menuPayload(snapshot));
    res.json({ ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
  });

  app.post('/api/orders', async (req, res) => {
    const result = await orderService.createOrder(req.body);
    eventHub.broadcastOrders({ orders: result.orders, serverTime: nowIso() });
    try {
      notify.orderCreated(result.order);
    } catch {
      logger.error('[通知] 新订单通知触发失败。');
    }
    res.status(201).json({ ok: true, order: result.order, orders: result.orders });
  });

  app.post('/api/orders/:id/items', async (req, res) => {
    const result = await orderService.addItems(req.params.id, req.body);
    eventHub.broadcastOrders({ orders: result.orders, serverTime: nowIso() });
    try {
      notify.itemsAdded(result.order, result.incoming);
    } catch {
      logger.error('[通知] 加菜通知触发失败。');
    }
    res.json({ ok: true, order: result.order, orders: result.orders });
  });

  app.patch('/api/orders/:id', async (req, res) => {
    const result = await orderService.updateOrder(req.params.id, req.body);
    eventHub.broadcastOrders({ orders: result.orders, serverTime: nowIso() });
    try {
      if (result.action === 'accept') {
        notify.orderAccepted(result.order);
      } else if (result.action === 'start') {
        notify.orderStarted(result.order);
      } else if (result.action === 'finish') {
        notify.orderFinished(result.order);
      } else if (result.action === 'cancel') {
        notify.orderCancelled(result.order, result.cancelledBy ?? 'customer');
      }
    } catch {
      logger.error(`[通知] 订单状态通知触发失败（${result.action}）。`);
    }
    res.json({ ok: true, order: result.order, orders: result.orders });
  });

  app.delete('/api/orders/history', async (_req, res) => {
    const orders = await orderService.clearHistory();
    eventHub.broadcastOrders({ orders, serverTime: nowIso() });
    res.json({ ok: true, orders });
  });

  app.get('/uploads/dishes/:filename', async (req, res) => {
    const filename = req.params.filename;
    if (!isValidDishImageFilename(filename)) {
      throw httpError(404, '图片不存在。', 'IMAGE_NOT_FOUND');
    }
    const image = await readDishImageFile(uploadDir, filename);
    if (!image) {
      throw httpError(404, '图片不存在。', 'IMAGE_NOT_FOUND');
    }
    res.status(200);
    res.setHeader('Content-Type', image.mime);
    res.setHeader('Content-Length', String(image.buffer.length));
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(image.buffer);
  });

  app.use((_req, _res, next) => {
    next(httpError(404, '接口不存在。', 'NOT_FOUND'));
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        // 响应已经结束。
      }
      return;
    }

    if (error instanceof HttpError) {
      res.status(error.status).json({ ok: false, error: error.message, code: error.code });
      return;
    }

    const candidate = error && typeof error === 'object' ? (error as BodyParserError) : null;
    const status = typeof candidate?.status === 'number'
      ? candidate.status
      : typeof candidate?.statusCode === 'number'
        ? candidate.statusCode
        : 500;

    if (candidate?.type === 'entity.too.large' || status === 413) {
      res.status(413).json({ ok: false, error: '请求内容太大了。', code: 'BODY_TOO_LARGE' });
      return;
    }
    if (
      candidate?.type === 'entity.parse.failed' ||
      candidate?.type === 'charset.unsupported' ||
      candidate?.type === 'encoding.unsupported' ||
      status === 400 ||
      status === 415
    ) {
      res.status(400).json({ ok: false, error: '请求格式不正确。', code: 'BAD_JSON' });
      return;
    }

    logger.error(`[服务] 请求处理失败：${error instanceof Error ? error.name : 'UnknownError'}`);
    res.status(500).json({
      ok: false,
      error: '服务器开小差了，请稍后再试。',
      code: 'INTERNAL_ERROR'
    });
  });

  return {
    app,
    eventHub,
    close: () => eventHub.closeAll()
  };
}
