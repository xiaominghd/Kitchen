import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { Pool } from 'pg';
import { HttpError, httpError } from './errors';
import type { Logger } from './logger';
import type { TrustProxySetting } from './config';
import type { MenuSnapshot, Order } from './types';
import { MenuService } from './services/menu';
import { OrderService, type OrderScope } from './services/orders';
import { RecipeSubmissionService } from './services/recipe-submissions';
import type { FetchedRecipePage } from './services/recipe-source';
import { EventHub } from './services/event-hub';
import { Notifier } from './services/notify';
import { AiService, parseAiDishInput, parseAiRecommendInput } from './services/ai';
import {
  AccessService,
  ADMIN_SESSION_COOKIE,
  ORDER_SESSION_COOKIE,
  type AccessTable,
  type OrderIdentity
} from './services/access';
import { InMemoryRateLimiter } from './services/rate-limit';
import {
  isValidDishImageFilename,
  readDishImageFile,
  readOrderPhotoFile
} from './services/images';

export interface AppDependencies {
  pool: Pool;
  uploadDir: string;
  notify: Notifier;
  ai: AiService;
  access: AccessService;
  logger: Logger;
  trustProxy?: TrustProxySetting;
  /** 测试用：替换网页读取函数；不传时使用带 SSRF 防护的真实读取。 */
  recipeSourceFetcher?: (url: string) => Promise<FetchedRecipePage>;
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

const ADMIN_SCOPE: OrderScope = { isAdmin: true, tableId: null, allowedTableIds: null };

interface KitchenContext {
  /** 主理人或旧管理密码：可以管理菜单/成员/访问码，并看到所有地方的订单。 */
  isAdmin: boolean;
  /** null 表示全部地方；数组表示只限这些地方的订单（按地方分配的后厨身份）。 */
  tableIds: string[] | null;
  places: AccessTable[];
  userId: string | null;
  userName: string | null;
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
  // 用餐照片一次只传一张，同样需要放宽 JSON 体积上限。
  if (req.method === 'POST' && /^\/api\/orders\/[^/]+\/photos\/?$/.test(path)) return true;
  return false;
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function setAuthCookie(
  req: Request,
  res: Response,
  name: string,
  token: string,
  expiresAt: string
): void {
  const maxAge = Math.max(1000, new Date(expiresAt).getTime() - Date.now());
  res.cookie(name, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge,
    secure: req.secure
  });
}

function clearAuthCookie(req: Request, res: Response, name: string): void {
  res.clearCookie(name, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: req.secure
  });
}

function clientKey(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function routeParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

export function createApp(dependencies: AppDependencies): CreatedApp {
  const { pool, uploadDir, notify, ai, access, logger } = dependencies;
  const app = express();
  const eventHub = new EventHub();
  const menuService = new MenuService({ pool, uploadDir, logger });
  const orderService = new OrderService({ pool, uploadDir, logger });
  const recipeSubmissionService = new RecipeSubmissionService({
    pool,
    logger,
    ai,
    fetchPage: dependencies.recipeSourceFetcher
  });

  // 同一进程内把“菜单写入 → 读取提交后的快照 → SSE 广播”串成一条链。
  // 数据库事务锁负责跨进程的写入一致性，这条链负责避免广播乱序或发布旧快照。
  let menuMutationTail: Promise<void> = Promise.resolve();
  const enqueueMenuMutation = <T>(task: () => Promise<T>): Promise<T> => {
    const next = menuMutationTail.then(task, task);
    menuMutationTail = next.then(() => undefined, () => undefined);
    return next;
  };
  const runMenuMutation = async (
    res: Response,
    mutate: () => Promise<MenuSnapshot>,
    status = 200
  ): Promise<void> => {
    const payload = await enqueueMenuMutation(async () => {
      const snapshot = await mutate();
      const broadcast = menuPayload(snapshot);
      eventHub.broadcastMenu(broadcast);
      return broadcast;
    });
    res.status(status).json({ ok: true, ...payload });
  };

  const redeemLimiter = new InMemoryRateLimiter({ windowMs: 10 * 60 * 1000, maxRequests: 30 });
  const adminAuthLimiter = new InMemoryRateLimiter({ windowMs: 10 * 60 * 1000, maxRequests: 15 });
  const inviteLimiter = new InMemoryRateLimiter({ windowMs: 60 * 60 * 1000, maxRequests: 30 });
  const recommendLimiter = new InMemoryRateLimiter({ windowMs: 10 * 60 * 1000, maxRequests: 20 });
  const orderTitleLimiter = new InMemoryRateLimiter({ windowMs: 10 * 60 * 1000, maxRequests: 20 });
  const recipeImportLimiter = new InMemoryRateLimiter({ windowMs: 10 * 60 * 1000, maxRequests: 8 });

  const enforceLimit = (
    limiter: InMemoryRateLimiter,
    key: string,
    res: Response,
    message: string,
    code: string
  ): void => {
    const result = limiter.consume(key);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
      throw httpError(429, message, code);
    }
  };

  const loadOrderIdentity = (req: Request): Promise<OrderIdentity | null> =>
    access.getOrderIdentity(readCookie(req, ORDER_SESSION_COOKIE));

  /** 谁能进后厨：主理人、旧管理密码，或在某个地方有“后厨”身份的人。 */
  const loadKitchenContext = async (
    req: Request
  ): Promise<KitchenContext | null> => {
    const adminSession = await access.isAdminSession(
      readCookie(req, ADMIN_SESSION_COOKIE)
    );
    const order = await loadOrderIdentity(req);
    if (adminSession) {
      return {
        isAdmin: true,
        tableIds: null,
        places: await access.listTables(),
        userId: order?.userId ?? null,
        userName: order?.userName ?? null
      };
    }
    if (!order?.userId) return null;
    if (order.isAdmin) {
      return {
        isAdmin: true,
        tableIds: null,
        places: await access.listTables(),
        userId: order.userId,
        userName: order.userName
      };
    }
    const places = await access.listChefTables(order.userId);
    if (places.length === 0) return null;
    return {
      isAdmin: false,
      tableIds: places.map((place) => place.id),
      places,
      userId: order.userId,
      userName: order.userName
    };
  };

  const requireAnySession = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const order = await loadOrderIdentity(req);
    const admin = await access.isAdminSession(readCookie(req, ADMIN_SESSION_COOKIE));
    if (!admin && !order) {
      throw httpError(401, '请先输入专属码或访问码。', 'AUTH_REQUIRED');
    }
    res.locals.admin = admin;
    res.locals.order = order;
    next();
  };

  /**
   * 管理权限：旧后厨管理密码，或者个人账号里的“主理人”身份。
   * 普通顾客和大厨需要管理接口时会被拒绝。
   */
  const requireAdmin = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const adminSession = await access.isAdminSession(
      readCookie(req, ADMIN_SESSION_COOKIE)
    );
    const order = adminSession ? null : await loadOrderIdentity(req);
    if (!adminSession && !(order?.userId && order.isAdmin)) {
      throw httpError(401, '请先登录后厨。', 'ADMIN_AUTH_REQUIRED');
    }
    res.locals.admin = true;
    res.locals.order = null;
    next();
  };

  /** 后厨操作权限：主理人/旧管理密码，或按地方分配的“后厨”身份。 */
  const requireKitchen = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const context = await loadKitchenContext(req);
    if (!context) {
      throw httpError(401, '请先登录后厨。', 'ADMIN_AUTH_REQUIRED');
    }
    res.locals.kitchen = context;
    res.locals.admin = context.isAdmin;
    res.locals.order = null;
    next();
  };

  const requireMember = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const order = await loadOrderIdentity(req);
    if (!order) {
      throw httpError(401, '请先输入专属码或访问码。', 'AUTH_REQUIRED');
    }
    if (order.role !== 'member') {
      throw httpError(403, '临时码只能点餐，不能邀请别人。', 'FORBIDDEN');
    }
    res.locals.order = order;
    next();
  };

  /**
   * 点餐端接口优先按点餐会话隔离；没有点餐会话时允许管理端调用（兼容旧脚本与测试）。
   * 后厨侧接口在 /api/admin/* 下，按后厨上下文隔离。
   */
  const orderScope = (res: Response): OrderScope => {
    const order = res.locals.order as OrderIdentity | null | undefined;
    if (order) return { isAdmin: false, tableId: order.tableId };
    if (res.locals.admin === true) return ADMIN_SCOPE;
    throw httpError(401, '请先输入专属码或访问码。', 'AUTH_REQUIRED');
  };

  const kitchenScope = (context: KitchenContext): OrderScope => ({
    isAdmin: true,
    tableId: null,
    allowedTableIds: context.isAdmin ? null : context.tableIds ?? []
  });

  const orderAttribution = (
    res: Response
  ): { userId: string | null; name: string } => {
    const order = res.locals.order as OrderIdentity | null | undefined;
    if (!order) return { userId: null, name: '' };
    return {
      userId: order.userId,
      name:
        order.userName ??
        order.codeLabel ??
        (order.role === 'guest' ? '访客' : '成员')
    };
  };

  /** 广播必须带全量订单，各 SSE 连接按自己能看的地方过滤。 */
  const publishOrders = async (
    scope: OrderScope
  ): Promise<{ orders: Order[]; serverTime: string }> => {
    const allOrders = await orderService.listOrders();
    const serverTime = nowIso();
    eventHub.broadcastOrders({ orders: allOrders, serverTime });
    let visible: Order[];
    if (scope.isAdmin) {
      visible = Array.isArray(scope.allowedTableIds)
        ? allOrders.filter((order) => scope.allowedTableIds!.includes(order.tableId))
        : allOrders;
    } else {
      visible = allOrders.filter((order) => order.tableId === scope.tableId);
    }
    return { orders: visible, serverTime };
  };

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

  /* ---------------------------------------------------------------------- */
  /* 入口：选择点餐的地方 / 管理端登录                                        */
  /* ---------------------------------------------------------------------- */

  app.get('/api/entry/tables', async (_req, res) => {
    const tables = await access.listTables();
    res.json({ ok: true, tables });
  });

  app.get('/api/auth/session', async (req, res) => {
    const [configured, admin, order] = await Promise.all([
      access.adminConfigured(),
      access.isAdminSession(readCookie(req, ADMIN_SESSION_COOKIE)),
      loadOrderIdentity(req)
    ]);
    let kitchen: {
      allowed: boolean;
      isAdmin: boolean;
      places: AccessTable[];
    } = { allowed: false, isAdmin: false, places: [] };
    if (admin) {
      kitchen = { allowed: true, isAdmin: true, places: await access.listTables() };
    } else if (order?.userId && order.isAdmin) {
      kitchen = { allowed: true, isAdmin: true, places: await access.listTables() };
    } else if (order?.userId) {
      const places = await access.listChefTables(order.userId);
      if (places.length > 0) {
        kitchen = { allowed: true, isAdmin: false, places };
      }
    }
    res.json({
      ok: true,
      admin: { configured, authenticated: admin },
      order,
      kitchen
    });
  });

  app.post('/api/auth/redeem', async (req, res) => {
    enforceLimit(
      redeemLimiter,
      clientKey(req),
      res,
      '专属码或访问码试得太频繁了，请稍后再试。',
      'AUTH_RATE_LIMITED'
    );
    const result = await access.redeemCode(req.body?.tableId, req.body?.code);
    setAuthCookie(req, res, ORDER_SESSION_COOKIE, result.token, result.identity.expiresAt);
    res.json({ ok: true, order: result.identity });
  });

  app.post('/api/auth/admin/setup', async (req, res) => {
    enforceLimit(
      adminAuthLimiter,
      clientKey(req),
      res,
      '尝试次数太多，请稍后再试。',
      'ADMIN_AUTH_RATE_LIMITED'
    );
    await access.setAdminPassword(req.body?.password);
    const session = await access.createAdminSession();
    setAuthCookie(req, res, ADMIN_SESSION_COOKIE, session.token, session.expiresAt);
    res.status(201).json({ ok: true, admin: { configured: true, authenticated: true } });
  });

  app.post('/api/auth/admin/login', async (req, res) => {
    enforceLimit(
      adminAuthLimiter,
      clientKey(req),
      res,
      '尝试次数太多，请稍后再试。',
      'ADMIN_AUTH_RATE_LIMITED'
    );
    if (!(await access.adminConfigured())) {
      throw httpError(409, '还没有设置管理密码。', 'ADMIN_NOT_CONFIGURED');
    }
    const valid = await access.verifyAdminPassword(req.body?.password);
    if (!valid) {
      throw httpError(401, '管理密码不对。', 'INVALID_ADMIN_PASSWORD');
    }
    const session = await access.createAdminSession();
    setAuthCookie(req, res, ADMIN_SESSION_COOKIE, session.token, session.expiresAt);
    res.json({ ok: true, admin: { configured: true, authenticated: true } });
  });

  app.post('/api/auth/logout', async (req, res) => {
    const scope = req.body?.scope;
    if (scope === 'admin' || scope === 'all') {
      await access.deleteAdminSession(readCookie(req, ADMIN_SESSION_COOKIE));
      clearAuthCookie(req, res, ADMIN_SESSION_COOKIE);
    }
    if (scope === 'order' || scope === 'all') {
      await access.deleteOrderSession(readCookie(req, ORDER_SESSION_COOKIE));
      clearAuthCookie(req, res, ORDER_SESSION_COOKIE);
    }
    res.json({ ok: true });
  });

  /* ---------------------------------------------------------------------- */
  /* 管理端：成员与个人专属码                                                 */
  /* ---------------------------------------------------------------------- */

  app.get('/api/admin/members', requireAdmin, async (_req, res) => {
    const overview = await access.memberOverview();
    res.json({ ok: true, ...overview });
  });

  app.post('/api/admin/members', requireAdmin, async (req, res) => {
    const member = await access.createMember(req.body);
    res.status(201).json({ ok: true, member });
  });

  app.patch('/api/admin/members/:id', requireAdmin, async (req, res) => {
    const member = await access.updateMember(routeParam(req.params.id), req.body);
    res.json({ ok: true, member });
  });

  app.post('/api/admin/members/:id/reset-code', requireAdmin, async (req, res) => {
    const member = await access.resetMemberCode(routeParam(req.params.id));
    res.json({ ok: true, member });
  });

  app.delete('/api/admin/members/:id', requireAdmin, async (req, res) => {
    await access.deleteMember(routeParam(req.params.id));
    res.json({ ok: true });
  });

  /* ---------------------------------------------------------------------- */
  /* 管理端：访问码与餐桌                                                     */
  /* ---------------------------------------------------------------------- */

  app.get('/api/access/overview', requireAdmin, async (_req, res) => {
    const overview = await access.adminOverview();
    res.json({ ok: true, ...overview });
  });

  app.post('/api/access/tables', requireAdmin, async (req, res) => {
    const table = await access.createTable(req.body);
    res.status(201).json({ ok: true, table });
  });

  app.patch('/api/access/tables/:id', requireAdmin, async (req, res) => {
    const table = await access.updateTable(routeParam(req.params.id), req.body);
    res.json({ ok: true, table });
  });

  app.delete('/api/access/tables/:id', requireAdmin, async (req, res) => {
    await access.deleteTable(routeParam(req.params.id));
    res.json({ ok: true });
  });

  app.patch('/api/access/settings', requireAdmin, async (req, res) => {
    const settings = await access.updateSettings(req.body);
    res.json({ ok: true, settings });
  });

  app.post('/api/access/codes', requireAdmin, async (req, res) => {
    const code = await access.createCode(req.body, 'admin');
    res.status(201).json({ ok: true, code });
  });

  app.delete('/api/access/codes/:id', requireAdmin, async (req, res) => {
    await access.deleteCode(routeParam(req.params.id));
    res.json({ ok: true });
  });

  /* ---------------------------------------------------------------------- */
  /* 点餐端：长期码持有人可以派出临时码                                        */
  /* ---------------------------------------------------------------------- */

  app.get('/api/my/codes', requireMember, async (_req, res) => {
    const order = res.locals.order as OrderIdentity;
    const [codes, settings] = await Promise.all([
      access.listMemberTempCodes(order.tableId),
      access.getSettings()
    ]);
    res.json({ ok: true, codes, settings });
  });

  app.post('/api/my/codes', requireMember, async (req, res) => {
    const order = res.locals.order as OrderIdentity;
    enforceLimit(
      inviteLimiter,
      `${clientKey(req)}:${order.tableId}`,
      res,
      '临时码派得太频繁了，请稍后再试。',
      'INVITE_RATE_LIMITED'
    );
    const code = await access.createCode(
      { ...req.body, kind: 'temp' },
      'member',
      { fixedTableId: order.tableId }
    );
    res.status(201).json({ ok: true, code });
  });

  app.delete('/api/my/codes/:id', requireMember, async (req, res) => {
    const order = res.locals.order as OrderIdentity;
    await access.deleteMemberTempCode(routeParam(req.params.id), order.tableId);
    res.json({ ok: true });
  });

  /* ---------------------------------------------------------------------- */
  /* 点餐端：分享食谱链接，生成草稿，交给后厨审核                            */
  /* ---------------------------------------------------------------------- */

  app.get('/api/recipe-submissions', requireAnySession, async (_req, res) => {
    const order = res.locals.order as OrderIdentity | null;
    if (!order) {
      throw httpError(403, '请从点餐页分享食谱。', 'FORBIDDEN');
    }
    const submissions = await recipeSubmissionService.listForTable(order.tableId);
    res.json({ ok: true, submissions });
  });

  app.post('/api/recipe-submissions', requireAnySession, async (req, res) => {
    const order = res.locals.order as OrderIdentity | null;
    if (!order) {
      throw httpError(403, '请从点餐页分享食谱。', 'FORBIDDEN');
    }
    enforceLimit(
      recipeImportLimiter,
      `${clientKey(req)}:${order.tableId}`,
      res,
      '分享得有点频繁，过一会儿再试。',
      'RECIPE_IMPORT_RATE_LIMITED'
    );
    const submission = await recipeSubmissionService.submit(req.body, {
      tableId: order.tableId,
      codeId: order.codeId
    });
    res.status(201).json({ ok: true, submission });
  });

  /* ---------------------------------------------------------------------- */
  /* 后厨：菜谱审核                                                           */
  /* ---------------------------------------------------------------------- */

  app.get('/api/admin/recipe-submissions', requireAdmin, async (_req, res) => {
    const submissions = await recipeSubmissionService.listAll();
    res.json({ ok: true, submissions });
  });

  app.post('/api/admin/recipe-submissions/:id/reject', requireAdmin, async (req, res) => {
    const submission = await recipeSubmissionService.reject(
      routeParam(req.params.id),
      req.body
    );
    res.json({ ok: true, submission });
  });

  /* ---------------------------------------------------------------------- */
  /* 菜单 / 状态 / 事件                                                       */
  /* ---------------------------------------------------------------------- */

  app.get('/api/menu', requireAnySession, async (_req, res) => {
    const snapshot = await menuService.getMenu();
    res.json({ ok: true, categories: snapshot.categories, dishes: snapshot.dishes, serverTime: nowIso() });
  });

  // 后厨专用：单个菜品包含做法步骤；点餐端菜单接口仍不返回 steps。
  app.get('/api/menu/dishes/:id', requireKitchen, async (req, res) => {
    const dish = await menuService.getKitchenDish(routeParam(req.params.id));
    if (!dish) {
      throw httpError(404, '没有找到这道菜。', 'DISH_NOT_FOUND');
    }
    res.json({ ok: true, dish });
  });

  app.get('/api/state', requireAnySession, async (_req, res) => {
    const scope = orderScope(res);
    const orders = await orderService.listOrders(scope);
    res.json({ ok: true, orders, serverTime: nowIso() });
  });

  app.get('/api/admin/state', requireKitchen, async (_req, res) => {
    const context = res.locals.kitchen as KitchenContext;
    const orders = await orderService.listOrders(kitchenScope(context));
    res.json({ ok: true, orders, serverTime: nowIso() });
  });

  app.get('/api/events', requireAnySession, async (req, res) => {
    const scope = orderScope(res);
    const connection = eventHub.register(req, res, {
      tableIds: scope.isAdmin
        ? scope.allowedTableIds ?? null
        : scope.tableId
          ? [scope.tableId]
          : null
    });
    try {
      const [orders, menu] = await Promise.all([
        orderService.listOrders(scope),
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

  app.get('/api/admin/events', requireKitchen, async (req, res) => {
    const context = res.locals.kitchen as KitchenContext;
    const scope = kitchenScope(context);
    const connection = eventHub.register(req, res, {
      tableIds: context.isAdmin ? null : context.tableIds
    });
    try {
      const [orders, menu] = await Promise.all([
        orderService.listOrders(scope),
        menuService.getMenu()
      ]);
      const serverTime = nowIso();
      connection.markReady([
        { event: 'orders', payload: { orders, serverTime } },
        { event: 'menu', payload: { categories: menu.categories, dishes: menu.dishes, serverTime } }
      ]);
    } catch {
      logger.error('[SSE] 管理端初始数据读取失败，已关闭该连接。');
      connection.fail();
    }
  });

  app.get('/api/notify/status', requireAdmin, (_req, res) => {
    res.json({ ok: true, ...notify.getStatus() });
  });

  app.get('/api/ai/status', requireAdmin, (_req, res) => {
    res.json({ ok: true, ...ai.getStatus() });
  });

  app.post('/api/ai/dish-details', requireAdmin, async (req, res) => {
    ai.ensureAvailable();
    const input = parseAiDishInput(req.body);
    const limit = ai.consumeRateLimit(clientKey(req));
    if (!limit.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil(limit.retryAfterMs / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      throw httpError(429, 'AI 生成太频繁，请稍后再试。', 'AI_RATE_LIMITED');
    }

    const details = await ai.generateDishDetails(input);
    res.json({ ok: true, ...details });
  });

  // 点餐端：从当前菜单里推荐菜品；只返回真实存在的菜品 id。
  app.post('/api/ai/recommend', requireAnySession, async (req, res) => {
    ai.ensureAvailable();
    const requirements = parseAiRecommendInput(req.body);
    enforceLimit(
      recommendLimiter,
      clientKey(req),
      res,
      'AI 推荐太频繁了，请稍后再试。',
      'AI_RATE_LIMITED'
    );
    const menu = await menuService.getMenu();
    const result = await ai.recommendDishes(requirements, menu);
    res.json({ ok: true, ...result });
  });

  app.post('/api/menu/categories', requireAdmin, async (req, res) => {
    await runMenuMutation(res, () => menuService.createCategory(req.body), 201);
  });

  app.patch('/api/menu/categories/:id', requireAdmin, async (req, res) => {
    await runMenuMutation(res, () => menuService.updateCategory(routeParam(req.params.id), req.body));
  });

  app.delete('/api/menu/categories/:id', requireAdmin, async (req, res) => {
    await runMenuMutation(res, () => menuService.deleteCategory(routeParam(req.params.id)));
  });

  app.post('/api/menu/dishes', requireAdmin, async (req, res) => {
    await runMenuMutation(res, () => menuService.createDish(req.body), 201);
  });

  app.patch('/api/menu/dishes/:id', requireAdmin, async (req, res) => {
    await runMenuMutation(res, () => menuService.updateDish(routeParam(req.params.id), req.body));
  });

  app.delete('/api/menu/dishes/:id', requireAdmin, async (req, res) => {
    await runMenuMutation(res, () => menuService.deleteDish(routeParam(req.params.id)));
  });

  /* ---------------------------------------------------------------------- */
  /* 订单                                                                    */
  /* ---------------------------------------------------------------------- */

  app.post('/api/orders', requireAnySession, async (req, res) => {
    const scope = orderScope(res);
    const result = await orderService.createOrder(
      req.body,
      scope,
      orderAttribution(res)
    );
    const published = await publishOrders(scope);
    try {
      notify.orderCreated(result.order);
    } catch {
      logger.error('[通知] 新订单通知触发失败。');
    }
    res.status(201).json({
      ok: true,
      order: result.order,
      orders: published.orders,
      serverTime: published.serverTime
    });
  });

  app.post('/api/orders/:id/items', requireAnySession, async (req, res) => {
    const scope = orderScope(res);
    const result = await orderService.addItems(routeParam(req.params.id), req.body, scope);
    const published = await publishOrders(scope);
    try {
      notify.itemsAdded(result.order, result.incoming);
    } catch {
      logger.error('[通知] 加菜通知触发失败。');
    }
    res.json({
      ok: true,
      order: result.order,
      orders: published.orders,
      serverTime: published.serverTime
    });
  });

  app.patch('/api/orders/:id', requireAnySession, async (req, res) => {
    const scope = orderScope(res);
    const result = await orderService.updateOrder(routeParam(req.params.id), req.body, scope);
    const published = await publishOrders(scope);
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
    res.json({
      ok: true,
      order: result.order,
      orders: published.orders,
      serverTime: published.serverTime
    });
  });

  app.patch('/api/orders/:id/record', requireAnySession, async (req, res) => {
    const scope = orderScope(res);
    const result = await orderService.updateRecord(
      routeParam(req.params.id),
      req.body,
      scope
    );
    const published = await publishOrders(scope);
    res.json({
      ok: true,
      order: result.order,
      orders: published.orders,
      serverTime: published.serverTime
    });
  });

  app.post('/api/orders/:id/photos', requireAnySession, async (req, res) => {
    const scope = orderScope(res);
    const result = await orderService.addPhoto(
      routeParam(req.params.id),
      req.body,
      scope
    );
    const published = await publishOrders(scope);
    res.json({
      ok: true,
      order: result.order,
      orders: published.orders,
      serverTime: published.serverTime
    });
  });

  app.delete('/api/orders/:id/photos/:photoId', requireAnySession, async (req, res) => {
    const scope = orderScope(res);
    const result = await orderService.removePhoto(
      routeParam(req.params.id),
      routeParam(req.params.photoId),
      scope
    );
    const published = await publishOrders(scope);
    res.json({
      ok: true,
      order: result.order,
      orders: published.orders,
      serverTime: published.serverTime
    });
  });

  app.get('/api/orders/:id/photos/:photoId', requireAnySession, async (req, res) => {
    // 这个地址既被点餐方用来显示照片，也被后厨小票/历史用来显示用餐记录。
    // 后厨身份按自己负责的地方放行，避免主理人用个人账号切换后看不到其他地方的记录。
    const kitchen = await loadKitchenContext(req);
    let filename: string | null = null;
    if (kitchen) {
      filename = await orderService.getPhotoFilename(
        routeParam(req.params.id),
        routeParam(req.params.photoId),
        kitchenScope(kitchen)
      );
    }
    if (!filename) {
      filename = await orderService.getPhotoFilename(
        routeParam(req.params.id),
        routeParam(req.params.photoId),
        orderScope(res)
      );
    }
    if (!filename) {
      throw httpError(404, '图片不存在。', 'IMAGE_NOT_FOUND');
    }
    const image = await readOrderPhotoFile(uploadDir, filename);
    if (!image) {
      throw httpError(404, '图片不存在。', 'IMAGE_NOT_FOUND');
    }
    res.status(200);
    res.setHeader('Content-Type', image.mime);
    res.setHeader('Content-Length', String(image.buffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(image.buffer);
  });

  app.post('/api/orders/:id/title-suggestion', requireAnySession, async (req, res) => {
    const scope = orderScope(res);
    if (scope.isAdmin) {
      throw httpError(403, '只有点餐方可以给这一单起名。', 'FORBIDDEN');
    }
    const order = await orderService.getOrderForScope(routeParam(req.params.id), scope);
    if (order.status === 'cancelled') {
      throw httpError(409, '这一单已经取消，不能起名。', 'ORDER_CANCELLED');
    }
    ai.ensureAvailable();
    enforceLimit(
      orderTitleLimiter,
      clientKey(req),
      res,
      'AI 起名太频繁，请稍后再试。',
      'AI_RATE_LIMITED'
    );
    const title = await ai.suggestOrderTitle(order);
    res.json({ ok: true, title });
  });

  app.patch('/api/admin/orders/:id', requireKitchen, async (req, res) => {
    const context = res.locals.kitchen as KitchenContext;
    const scope = kitchenScope(context);
    const result = await orderService.updateOrder(routeParam(req.params.id), req.body, scope);
    const published = await publishOrders(scope);
    try {
      if (result.action === 'accept') {
        notify.orderAccepted(result.order);
      } else if (result.action === 'start') {
        notify.orderStarted(result.order);
      } else if (result.action === 'finish') {
        notify.orderFinished(result.order);
      } else if (result.action === 'cancel') {
        notify.orderCancelled(result.order, result.cancelledBy ?? 'chef');
      }
    } catch {
      logger.error(`[通知] 订单状态通知触发失败（${result.action}）。`);
    }
    res.json({
      ok: true,
      order: result.order,
      orders: published.orders,
      serverTime: published.serverTime
    });
  });

  app.delete('/api/orders/history', requireAdmin, async (_req, res) => {
    const orders = await orderService.clearHistory();
    const serverTime = nowIso();
    eventHub.broadcastOrders({ orders, serverTime });
    res.json({ ok: true, orders, serverTime });
  });

  app.get('/uploads/dishes/:filename', async (req, res) => {
    const filename = routeParam(req.params.filename);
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
