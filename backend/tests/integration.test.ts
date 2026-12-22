import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http, { type Server } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Pool } from 'pg';
import { createApp, type CreatedApp } from '../src/app';
import { migrateDatabase } from '../src/db/sql';
import { ensureUploadDirs, MAX_IMAGE_BYTES } from '../src/services/images';
import { migrateLegacyData, type LegacyMigrationResult } from '../src/services/legacy-migration';
import { Notifier } from '../src/services/notify';
import { AiService } from '../src/services/ai';
import { AccessService } from '../src/services/access';
import {
  fetchRecipePage as fetchRecipePageForReal,
  type FetchedRecipePage
} from '../src/services/recipe-source';
import { httpError } from '../src/errors';
import { InMemoryRateLimiter } from '../src/services/rate-limit';
import type { Logger } from '../src/logger';
import type { Order } from '../src/types';
import { isWellFormedIdentifier, isWellFormedText } from '../src/validation';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!TEST_DATABASE_URL) {
  throw new Error('请设置 TEST_DATABASE_URL 指向隔离的临时 PostgreSQL 数据库后再运行 npm test。');
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=',
  'base64'
);

interface CapturedLogger extends Logger {
  messages: string[];
  clear: () => void;
}

class MemoryLogger implements CapturedLogger {
  messages: string[] = [];
  info(message: string): void {
    this.messages.push(message);
  }
  warn(message: string): void {
    this.messages.push(message);
  }
  error(message: string): void {
    this.messages.push(message);
  }
  clear(): void {
    this.messages.length = 0;
  }
}

interface CapturedPush {
  body: Record<string, unknown>;
  headers: http.IncomingHttpHeaders;
}

type AiMode =
  | 'success'
  | 'failure'
  | 'timeout'
  | 'malformed'
  | 'bad_schema'
  | 'missing_description'
  | 'missing_steps'
  | 'empty_calories'
  | 'bad_unicode';

type AiRecommendMode = 'success' | 'invalid_id' | 'malformed';
type AiOrderTitleMode = 'success' | 'missing_title' | 'bad_unicode';
type AiRecipeImportMode = 'success' | 'malformed';

interface CapturedAi {
  body: Record<string, unknown>;
  headers: http.IncomingHttpHeaders;
  path: string | undefined;
}

interface ApiResponse {
  status: number;
  body: any;
  text: string;
  headers: Headers;
}

interface RequestOptions {
  rawBody?: string;
  headers?: Record<string, string>;
  origin?: string;
  /** undefined 使用默认的管理端 Cookie；null 表示匿名请求。 */
  cookie?: string | null;
}

const logger = new MemoryLogger();
let pool: Pool;
let adminPool: Pool;
let schemaName = '';
let tempRoot = '';
let uploadDir = '';
let legacyDir = '';
let notifyConfigFile = '';
let aiConfigFile = '';
let appServer: Server;
let createdApp: CreatedApp;
let baseUrl = '';
let host = '127.0.0.1';
let port = 0;
let notifier: Notifier;
let ai: AiService;
let access: AccessService;
let adminCookie = '';
let pushServer: Server;
let aiServer: Server;
let pushRequests: CapturedPush[] = [];
let pushShouldFail = false;
let aiMode: AiMode = 'success';
let aiRecommendMode: AiRecommendMode = 'success';
let aiOrderTitleMode: AiOrderTitleMode = 'success';
let aiRecipeImportMode: AiRecipeImportMode = 'success';
let recipeFetchOverride:
  | ((url: string) => Promise<FetchedRecipePage>)
  | null = null;
let aiRecommendDishIds: string[] = [];
let aiRequests: CapturedAi[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function listenServer(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', onError);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

async function closeServer(server: Server | undefined): Promise<void> {
  if (!server) return;
  if (!server.listening) return;
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function mockPushPlus(): Server {
  return http.createServer(async (req, res) => {
    const raw = await readBody(req);
    if (req.url !== '/send') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 404, msg: 'not found' }));
      return;
    }
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 400, msg: 'bad json' }));
      return;
    }
    if (pushShouldFail) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 500, msg: 'mock failure' }));
      return;
    }
    pushRequests.push({ body: parsed, headers: req.headers });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 200, msg: 'ok' }));
  });
}

function mockAiUpstream(): Server {
  return http.createServer(async (req, res) => {
    const raw = await readBody(req);
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    aiRequests.push({ body: parsed, headers: req.headers, path: req.url });

    const sendCompletion = (content: string) => {
      if (res.writableEnded) return;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    };

    if (aiMode === 'failure') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'UPSTREAM_SECRET_SHOULD_NOT_LEAK' }));
      return;
    }
    if (aiMode === 'timeout') {
      const timer = setTimeout(() => sendCompletion('{"description":"测试简介","ingredients":[],"calories":1}'), 900);
      res.on('close', () => clearTimeout(timer));
      return;
    }

    const messages = Array.isArray(parsed.messages)
      ? (parsed.messages as Array<{ content?: unknown }>)
      : [];
    const systemText = typeof messages[0]?.content === 'string' ? messages[0].content : '';
    if (systemText.includes('起名助手')) {
      let titleContent = JSON.stringify({ title: '周末番茄牛腩' });
      if (aiOrderTitleMode === 'missing_title') titleContent = JSON.stringify({});
      if (aiOrderTitleMode === 'bad_unicode') {
        titleContent = JSON.stringify({ title: '坏\ud800标题' });
      }
      sendCompletion(titleContent);
      return;
    }
    if (systemText.includes('点餐助手')) {
      let recommendationContent = JSON.stringify({
        summary: '低卡又适合简餐的一餐',
        recommendations: aiRecommendDishIds.map((id) => ({
          dishId: id,
          reason: '热量不高，适合简餐'
        }))
      });
      if (aiRecommendMode === 'malformed') recommendationContent = '这不是 JSON';
      if (aiRecommendMode === 'invalid_id') {
        recommendationContent = JSON.stringify({
          summary: '低卡推荐',
          recommendations: [{ dishId: 'not-in-menu', reason: '菜单里不存在' }]
        });
      }
      sendCompletion(recommendationContent);
      return;
    }

    if (systemText.includes('菜谱整理助手')) {
      let categoryName = '';
      const userText =
        typeof messages[1]?.content === 'string' ? messages[1].content : '';
      try {
        const sourceLine = userText
          .split('\n')
          .find((line) => line.trim().startsWith('{'));
        if (sourceLine) {
          const data = JSON.parse(sourceLine) as { categories?: unknown };
          if (Array.isArray(data.categories) && typeof data.categories[0] === 'string') {
            categoryName = data.categories[0];
          }
        }
      } catch {
        categoryName = '';
      }
      let recipeContent = JSON.stringify({
        name: '番茄炒蛋',
        emoji: '🍅',
        description: '酸甜开胃、鸡蛋软嫩的家常菜。',
        categoryName,
        tag: '家常',
        difficulty: '简单',
        minutes: 15,
        ingredients: [
          { name: '番茄', amount: '2个' },
          { name: '鸡蛋', amount: '3个' },
          { name: '盐', amount: '适量' }
        ],
        calories: 320,
        steps: ['番茄切块，鸡蛋打散。', '先把鸡蛋炒到半熟。', '下番茄炒出汁，合炒调味。']
      });
      if (aiRecipeImportMode === 'malformed') recipeContent = '这不是 JSON';
      sendCompletion(recipeContent);
      return;
    }

    let content = JSON.stringify({
      description: '酸甜浓郁，牛腩软烂，很适合配米饭。',
      ingredients: [
        { name: '牛腩', amount: '300g' },
        { name: '番茄', amount: '2个' },
        { name: '盐', amount: '适量' }
      ],
      calories: 520,
      steps: ['牛腩切块焯水', '番茄炒出汁后加水炖煮', '调味收汁']
    });
    if (aiMode === 'malformed') content = '这不是 JSON';
    if (aiMode === 'bad_schema') {
      content = JSON.stringify({
        description: '结构错误测试',
        ingredients: [{ name: '牛腩', amount: '300g' }],
        calories: 99999,
        steps: ['步骤一']
      });
    }
    if (aiMode === 'missing_description') {
      content = JSON.stringify({
        ingredients: [{ name: '盐', amount: '1克' }],
        calories: 100,
        steps: ['步骤一']
      });
    }
    if (aiMode === 'missing_steps') {
      content = JSON.stringify({
        description: '没有做法测试',
        ingredients: [{ name: '盐', amount: '1克' }],
        calories: 100
      });
    }
    if (aiMode === 'empty_calories') {
      content = JSON.stringify({
        description: '空热量测试',
        ingredients: [{ name: '盐', amount: '1克' }],
        calories: '   ',
        steps: ['步骤一']
      });
    }
    if (aiMode === 'bad_unicode') {
      content = JSON.stringify({
        description: '非法字符测试',
        ingredients: [{ name: '盐\ud800', amount: '1克' }],
        calories: 100,
        steps: ['步骤一']
      });
    }
    sendCompletion(content);
  });
}

function dataUrl(mime: string, buffer: Buffer): string {
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

function cookieValue(headers: Headers, name: string): string {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  const raw = list.length > 0 ? list : [headers.get('set-cookie') ?? ''];
  for (const entry of raw) {
    const first = entry.split(';')[0]?.trim() ?? '';
    if (first.startsWith(`${name}=`)) return first;
  }
  return '';
}

async function api(
  method: string,
  requestPath: string,
  body?: unknown,
  options: RequestOptions = {}
): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (!headers.Cookie && !headers.cookie) {
    const cookie = options.cookie === null ? '' : (options.cookie ?? adminCookie);
    if (cookie) headers.Cookie = cookie;
  }
  let payload: string | undefined;
  if (options.rawBody !== undefined) {
    payload = options.rawBody;
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
  }
  const response = await fetch(`${options.origin ?? baseUrl}${requestPath}`, {
    method,
    headers,
    body: payload
  });
  const text = await response.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed, text, headers: response.headers };
}

function rawGet(requestPath: string): Promise<{ status: number; text: string; contentType: string | null }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path: requestPath, method: 'GET' }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          text: Buffer.concat(chunks).toString('utf8'),
          contentType: res.headers['content-type'] ?? null
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function assertError(response: ApiResponse, status: number, code: string): void {
  assert.equal(response.status, status, response.text);
  assert.equal(response.body?.ok, false, response.text);
  assert.equal(response.body?.code, code, response.text);
}

async function readState(): Promise<Order[]> {
  const response = await api('GET', '/api/state');
  assert.equal(response.status, 200, response.text);
  return response.body.orders as Order[];
}

async function ensureNoActiveOrder(): Promise<void> {
  const orders = await readState();
  const active = orders.find((order) => ['pending', 'accepted', 'cooking'].includes(order.status));
  if (!active) return;

  if (active.status === 'cooking') {
    const response = await api('PATCH', `/api/orders/${active.id}`, { action: 'finish' });
    assert.equal(response.status, 200, response.text);
    return;
  }
  const response = await api('PATCH', `/api/orders/${active.id}`, {
    action: 'cancel',
    by: 'chef',
    reason: '测试清理'
  });
  assert.equal(response.status, 200, response.text);
}

async function clearPushRequests(): Promise<void> {
  await notifier.flush();
  pushRequests = [];
}

async function startTemporaryApp(tempAi: AiService): Promise<{
  server: Server;
  origin: string;
  close: () => Promise<void>;
}> {
  const instance = createApp({
    pool,
    uploadDir,
    notify: notifier,
    ai: tempAi,
    access,
    logger,
    trustProxy: false,
    recipeSourceFetcher: (url) =>
      recipeFetchOverride ? recipeFetchOverride(url) : fetchRecipePageForReal(url)
  });
  const server = http.createServer(instance.app);
  const tempPort = await listenServer(server);
  return {
    server,
    origin: `http://127.0.0.1:${tempPort}`,
    close: async () => {
      instance.close();
      await closeServer(server);
    }
  };
}

function activeOrderCount(): Promise<number> {
  return pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM orders WHERE status IN ('pending','accepted','cooking')"
  ).then((result) => Number(result.rows[0].count));
}

function fileForImage(imageUrl: string): string {
  return path.join(uploadDir, 'dishes', path.basename(imageUrl));
}

async function uploadFileNames(): Promise<string[]> {
  try {
    return (await fs.readdir(path.join(uploadDir, 'dishes'))).sort();
  } catch {
    return [];
  }
}

class SseClient {
  readonly events: Array<{ event: string; data: any }> = [];
  private buffer = '';
  private readonly req: http.ClientRequest;

  constructor(sseBaseUrl: string, eventPath = '/api/events', cookie: string = adminCookie) {
    this.req = http.get(`${sseBaseUrl}${eventPath}`, { headers: { Accept: 'text/event-stream', Cookie: cookie } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        this.buffer += chunk;
        this.parse();
      });
      res.on('error', () => undefined);
    });
    this.req.on('error', () => undefined);
  }

  private parse(): void {
    this.buffer = this.buffer.replace(/\r\n/g, '\n');
    for (;;) {
      const delimiter = this.buffer.indexOf('\n\n');
      if (delimiter === -1) return;
      const block = this.buffer.slice(0, delimiter);
      this.buffer = this.buffer.slice(delimiter + 2);
      let event = 'message';
      const dataLines: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (dataLines.length === 0) continue;
      let data: any = null;
      try {
        data = JSON.parse(dataLines.join('\n'));
      } catch {
        data = dataLines.join('\n');
      }
      this.events.push({ event, data });
    }
  }

  async waitFor(
    eventName: string,
    predicate: (data: any) => boolean,
    from = 0,
    timeoutMs = 4000
  ): Promise<any> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (let index = from; index < this.events.length; index += 1) {
        const entry = this.events[index];
        if (entry.event === eventName && predicate(entry.data)) return entry.data;
      }
      await sleep(10);
    }
    throw new Error(`等待 SSE 事件超时：${eventName}（已收到 ${this.events.length} 个事件）`);
  }

  close(): void {
    this.req.destroy();
  }
}

before(async () => {
  schemaName = `it_${process.pid}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  adminPool = new Pool({ connectionString: TEST_DATABASE_URL });
  await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
  pool = new Pool({
    connectionString: TEST_DATABASE_URL,
    options: `-c search_path=${schemaName}`
  });
  const searchPathResult = await pool.query<{ search_path: string }>('SHOW search_path');
  assert.equal(searchPathResult.rows[0].search_path, schemaName);
  await migrateDatabase(pool);

  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'canteen-backend-test-'));
  uploadDir = path.join(tempRoot, 'uploads');
  legacyDir = path.join(tempRoot, 'legacy');
  const configDir = path.join(tempRoot, 'config');
  await fs.mkdir(uploadDir, { recursive: true });
  await fs.mkdir(legacyDir, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });
  await ensureUploadDirs(uploadDir);

  {
    const menu = {
      categories: [
        { id: 'legacy-rice', name: '旧饭', emoji: '🍚' },
        { id: 'legacy-soup', name: '旧汤', emoji: '🥣' }
      ],
      dishes: [
        {
          id: 'legacy-beef',
          name: '旧数据牛腩',
          emoji: '🍅',
          category: 'legacy-rice',
          description: '旧数据描述',
          tag: '旧标签',
          minutes: 40,
          difficulty: '进阶',
          colors: ['#FFE0D1', '#F3A27B']
        },
        {
          id: 'legacy-soup',
          name: '旧数据汤',
          emoji: '🥣',
          category: 'legacy-soup',
          description: '汤描述',
          tag: '',
          minutes: 25,
          difficulty: '简单',
          colors: ['#E8F2D8', '#A8C47A']
        },
        {
          id: 'legacy-orphan',
          name: '旧数据孤儿菜',
          emoji: '🍽️',
          category: 'missing-category',
          description: '',
          tag: '',
          minutes: 10,
          difficulty: '简单',
          colors: ['#EEEEEE', '#CCCCCC']
        }
      ]
    };
    const orders = {
      version: 1,
      nextNumber: 2050,
      orders: [
        {
          id: 'ord_legacy_cancelled',
          number: 2000,
          items: [
            { id: 'legacy-soup', name: '旧数据汤', emoji: '🥣', minutes: 25, qty: 1 }
          ],
          note: '',
          serveAfterMinutes: 0,
          status: 'cancelled',
          createdAt: '2025-12-31T10:00:00.000Z',
          updatedAt: '2025-12-31T10:05:00.000Z',
          cancelledAt: '2025-12-31T10:05:00.000Z',
          cancelledBy: 'chef',
          cancelReason: '临时有事'
        },
        {
          id: 'ord_legacy_done',
          number: 2001,
          items: [
            { id: 'legacy-beef', name: '旧数据牛腩', emoji: '🍅', minutes: 40, qty: 1 },
            { id: 'legacy-soup', name: '旧数据汤', emoji: '🥣', minutes: 25, qty: 2 }
          ],
          note: '少盐',
          serveAfterMinutes: 30,
          status: 'done',
          createdAt: '2026-01-02T03:04:05.000Z',
          updatedAt: '2026-01-02T04:00:00.000Z',
          acceptedAt: '2026-01-02T03:10:00.000Z',
          cookingAt: '2026-01-02T03:20:00.000Z',
          doneAt: '2026-01-02T04:00:00.000Z',
          lastAddedAt: '2026-01-02T03:05:00.000Z'
        },
        {
          id: 'ord_legacy_active',
          number: 2002,
          items: [
            { id: 'legacy-beef', name: '旧数据牛腩', emoji: '🍅', minutes: 40, qty: 2 }
          ],
          note: '旧活动单',
          serveAfterMinutes: 60,
          status: 'pending',
          createdAt: '2026-01-03T05:06:07.000Z',
          updatedAt: '2026-01-03T05:06:07.000Z'
        },
        {
          id: 'ord_legacy_unknown_status',
          number: 2003,
          items: [
            { id: 'legacy-beef', name: '旧数据牛腩', emoji: '🍅', minutes: 40, qty: 1 }
          ],
          note: '',
          serveAfterMinutes: 0,
          status: 'mystery',
          createdAt: '2026-01-04T00:00:00.000Z',
          updatedAt: '2026-01-04T00:00:00.000Z'
        },
        {
          id: 'ord_legacy_empty',
          number: 2004,
          items: [],
          note: '',
          serveAfterMinutes: 0,
          status: 'done',
          createdAt: '2026-01-04T01:00:00.000Z',
          updatedAt: '2026-01-04T01:00:00.000Z'
        }
      ]
    };
    await fs.writeFile(path.join(legacyDir, 'menu.json'), JSON.stringify(menu), 'utf8');
    await fs.writeFile(path.join(legacyDir, 'orders.json'), JSON.stringify(orders), 'utf8');
  }

  pushServer = mockPushPlus();
  const pushPort = await listenServer(pushServer);
  aiServer = mockAiUpstream();
  const aiPort = await listenServer(aiServer);

  notifyConfigFile = path.join(configDir, 'notify.json');
  aiConfigFile = path.join(configDir, 'ai.json');
  await fs.writeFile(notifyConfigFile, JSON.stringify({
    publicBaseUrl: 'http://canteen.test',
    pushplus: {
      enabled: true,
      apiUrl: `http://127.0.0.1:${pushPort}/send`,
      tokens: { kitchen: 'test-kitchen-token', customer: 'test-customer-token' }
    }
  }), 'utf8');
  await fs.writeFile(aiConfigFile, JSON.stringify({
    provider: 'deepseek',
    enabled: true,
    baseUrl: `http://127.0.0.1:${aiPort}`,
    model: 'deepseek-flash',
    apiKey: 'test-ai-key-not-real',
    timeoutMs: 300
  }), 'utf8');

  notifier = new Notifier({ configPath: notifyConfigFile, logger });
  ai = new AiService({ configPath: aiConfigFile, logger });
  access = new AccessService({ pool });
  createdApp = createApp({
    pool,
    uploadDir,
    notify: notifier,
    ai,
    access,
    logger,
    trustProxy: false,
    recipeSourceFetcher: (url) =>
      recipeFetchOverride ? recipeFetchOverride(url) : fetchRecipePageForReal(url)
  });
  appServer = http.createServer(createdApp.app);
  port = await listenServer(appServer);
  host = '127.0.0.1';
  baseUrl = `http://${host}:${port}`;

  const setupResponse = await fetch(`${baseUrl}/api/auth/admin/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'test-admin-password' })
  });
  assert.equal(setupResponse.status, 201, await setupResponse.clone().text());
  adminCookie = cookieValue(setupResponse.headers, 'xlc_admin');
  assert.ok(adminCookie.startsWith('xlc_admin='), '管理端登录 Cookie 应已写入');
});

after(async () => {
  try {
    if (notifier) await notifier.flush().catch(() => undefined);
  } catch {
    // 忽略测试环境中的通知队列异常。
  }
  try {
    createdApp?.close();
  } catch {
    // 忽略清理异常。
  }
  await closeServer(appServer);
  await closeServer(pushServer);
  await closeServer(aiServer);
  try {
    await pool?.end();
  } catch {
    // 忽略连接池关闭异常。
  }
  try {
    if (adminPool && schemaName) {
      await adminPool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    }
  } finally {
    await adminPool?.end();
  }
  if (tempRoot) {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('健康检查、状态接口、安全头与 JSON 错误处理', { timeout: 15000 }, async () => {
  const health = await api('GET', '/api/health');
  assert.equal(health.status, 200, health.text);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.db.status, 'up');
  assert.ok(!Number.isNaN(Date.parse(health.body.serverTime)));
  assert.equal(health.headers.get('x-powered-by'), null);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('access-control-allow-origin'), null);
  assert.equal(health.headers.get('cache-control'), 'no-store');

  const notifyStatus = await api('GET', '/api/notify/status');
  assert.equal(notifyStatus.status, 200);
  assert.equal(notifyStatus.body.provider, 'pushplus');
  assert.equal(notifyStatus.body.enabled, true);
  assert.equal(notifyStatus.body.roles.kitchen.configured, true);
  assert.equal(notifyStatus.body.roles.customer.configured, true);
  assert.ok(!notifyStatus.text.includes('test-kitchen-token'));
  assert.ok(!notifyStatus.text.includes('test-customer-token'));

  const aiStatus = await api('GET', '/api/ai/status');
  assert.equal(aiStatus.status, 200);
  assert.equal(aiStatus.body.provider, 'deepseek');
  assert.equal(aiStatus.body.enabled, true);
  assert.equal(aiStatus.body.configured, true);
  assert.equal(aiStatus.body.model, 'deepseek-flash');
  assert.ok(!aiStatus.text.includes('test-ai-key-not-real'));

  const noSlashCors = await api('GET', '/api/menu');
  assert.equal(noSlashCors.headers.get('access-control-allow-origin'), null);

  const badJson = await api('POST', '/api/menu/categories', undefined, {
    rawBody: '{"name":',
    headers: { 'Content-Type': 'application/json' }
  });
  assertError(badJson, 400, 'BAD_JSON');
  assert.ok(!badJson.text.includes('SyntaxError'));
  assert.ok(!badJson.text.includes('    at '));

  const arrayBody = await api('POST', '/api/menu/categories', undefined, {
    rawBody: '[]',
    headers: { 'Content-Type': 'application/json' }
  });
  assertError(arrayBody, 400, 'BAD_JSON');

  const notFound = await api('GET', '/api/definitely-not-here');
  assertError(notFound, 404, 'NOT_FOUND');
});

test('旧数据迁移：字段保留、新字段默认值、跳过坏单、幂等与订单号序列', { timeout: 20000 }, async () => {
  const first: LegacyMigrationResult = await migrateLegacyData({
    pool,
    dataDir: legacyDir,
    logger
  });
  assert.equal(first.imported, true);
  assert.equal(first.alreadyMigrated, false);
  assert.deepEqual(first.counts, { categories: 2, dishes: 3, orders: 3, orderItems: 4 });
  assert.equal(first.skippedOrders, 2);
  assert.equal(first.legacyNextNumber, 2050);
  assert.equal(first.sequenceNextNumber, 2050);
  assert.ok(first.importedAt);

  const menuResponse = await api('GET', '/api/menu');
  assert.equal(menuResponse.status, 200, menuResponse.text);
  assert.deepEqual(
    menuResponse.body.categories.map((category: any) => category.id),
    ['legacy-rice', 'legacy-soup']
  );
  assert.equal(menuResponse.body.dishes.length, 3);
  const beef = menuResponse.body.dishes.find((dish: any) => dish.id === 'legacy-beef');
  assert.equal(beef.name, '旧数据牛腩');
  assert.equal(beef.description, '旧数据描述');
  assert.equal(beef.minutes, 40);
  assert.equal(beef.difficulty, '进阶');
  assert.deepEqual(beef.colors, ['#FFE0D1', '#F3A27B']);
  assert.equal(beef.image, null);
  assert.deepEqual(beef.ingredients, []);
  assert.equal(beef.calories, null);
  assert.equal('steps' in beef, false);
  const orphan = menuResponse.body.dishes.find((dish: any) => dish.id === 'legacy-orphan');
  assert.equal(orphan.category, 'legacy-rice');

  const orders = await readState();
  assert.equal(orders.length, 3);
  assert.deepEqual(
    orders.map((order) => order.id),
    ['ord_legacy_active', 'ord_legacy_done', 'ord_legacy_cancelled']
  );

  const active = orders.find((order) => order.id === 'ord_legacy_active')!;
  assert.equal(active.number, 2002);
  assert.equal(active.status, 'pending');
  assert.equal(active.note, '旧活动单');
  assert.equal(active.serveAfterMinutes, 60);
  assert.equal(active.createdAt, '2026-01-03T05:06:07.000Z');
  assert.deepEqual(active.items, [
    { id: 'legacy-beef', name: '旧数据牛腩', emoji: '🍅', minutes: 40, qty: 2 }
  ]);

  const done = orders.find((order) => order.id === 'ord_legacy_done')!;
  assert.equal(done.number, 2001);
  assert.equal(done.status, 'done');
  assert.equal(done.note, '少盐');
  assert.equal(done.serveAfterMinutes, 30);
  assert.equal(done.acceptedAt, '2026-01-02T03:10:00.000Z');
  assert.equal(done.cookingAt, '2026-01-02T03:20:00.000Z');
  assert.equal(done.doneAt, '2026-01-02T04:00:00.000Z');
  assert.equal(done.lastAddedAt, '2026-01-02T03:05:00.000Z');
  assert.deepEqual(done.items, [
    { id: 'legacy-beef', name: '旧数据牛腩', emoji: '🍅', minutes: 40, qty: 1 },
    { id: 'legacy-soup', name: '旧数据汤', emoji: '🥣', minutes: 25, qty: 2 }
  ]);

  const cancelled = orders.find((order) => order.id === 'ord_legacy_cancelled')!;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancelledBy, 'chef');
  assert.equal(cancelled.cancelReason, '临时有事');
  assert.equal(cancelled.cancelledAt, '2025-12-31T10:05:00.000Z');

  const sequence = await pool.query<{ last_value: string; is_called: boolean }>(
    "SELECT last_value::text AS last_value, is_called FROM order_number_seq"
  );
  assert.equal(sequence.rows[0].last_value, '2050');
  assert.equal(sequence.rows[0].is_called, false);

  const itemCount = await pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM order_items');
  assert.equal(Number(itemCount.rows[0].count), 4);

  const second = await migrateLegacyData({ pool, dataDir: legacyDir, logger });
  assert.equal(second.imported, false);
  assert.equal(second.alreadyMigrated, true);
  assert.deepEqual(second.counts, first.counts);
  assert.equal(second.skippedOrders, 2);
  assert.equal(second.sequenceNextNumber, 2050);
  assert.equal((await readState()).length, 3);
  assert.equal((await api('GET', '/api/menu')).body.dishes.length, 3);

  const afterSecondSequence = await pool.query<{ last_value: string; is_called: boolean }>(
    "SELECT last_value::text AS last_value, is_called FROM order_number_seq"
  );
  assert.equal(afterSecondSequence.rows[0].last_value, '2050');
  assert.equal(afterSecondSequence.rows[0].is_called, false);
});

test('菜单/分类 CRUD、旧校验规则与配料热量简介字段', { timeout: 20000 }, async () => {
  const initial = await api('GET', '/api/menu');
  assert.equal(initial.status, 200);
  const initialCategoryCount = initial.body.categories.length;
  const initialDishCount = initial.body.dishes.length;

  let response = await api('POST', '/api/menu/categories', { id: 'all', name: '保留 id 测试' });
  assertError(response, 400, 'CATEGORY_ID_RESERVED');

  response = await api('POST', '/api/menu/categories', { name: '   ' });
  assertError(response, 400, 'BAD_CATEGORY_NAME');

  response = await api('POST', '/api/menu/categories', { name: 'x'.repeat(17) });
  assertError(response, 400, 'BAD_CATEGORY_NAME');

  response = await api('POST', '/api/menu/categories', {
    id: 'client-supplied-category-id',
    name: '临时分类',
    emoji: '🧪'
  });
  assert.equal(response.status, 201, response.text);
  const tempCategory = response.body.categories[response.body.categories.length - 1];
  assert.match(tempCategory.id, /^cat_/);
  assert.notEqual(tempCategory.id, 'client-supplied-category-id');
  assert.equal(tempCategory.name, '临时分类');
  assert.equal(response.body.categories.length, initialCategoryCount + 1);

  response = await api('PATCH', `/api/menu/categories/${tempCategory.id}`, { name: '临时分类改', emoji: '🔬' });
  assert.equal(response.status, 200, response.text);
  assert.equal(
    response.body.categories.find((category: any) => category.id === tempCategory.id).name,
    '临时分类改'
  );

  response = await api('PATCH', `/api/menu/categories/${tempCategory.id}`, { id: 'another-id' });
  assertError(response, 400, 'CATEGORY_ID_IMMUTABLE');

  response = await api('POST', '/api/menu/dishes', { category: tempCategory.id });
  assertError(response, 400, 'BAD_DISH_NAME');

  response = await api('POST', '/api/menu/dishes', { name: '无分类菜', category: 'missing-category' });
  assertError(response, 400, 'CATEGORY_NOT_FOUND');

  response = await api('POST', '/api/menu/dishes', {
    name: '错误分钟菜',
    category: tempCategory.id,
    minutes: 0
  });
  assertError(response, 400, 'BAD_MINUTES');

  response = await api('POST', '/api/menu/dishes', {
    name: '错误配色菜',
    category: tempCategory.id,
    colors: ['red', 'blue']
  });
  assertError(response, 400, 'BAD_COLORS');

  response = await api('POST', '/api/menu/dishes', {
    id: 'client-supplied-dish-id',
    name: '完整测试菜',
    emoji: '🍲',
    category: tempCategory.id,
    description: '用于集成测试的菜品',
    tag: '测试标签',
    minutes: 45,
    difficulty: '进阶',
    colors: ['#AABBCC', '#DDEEFF'],
    ingredients: [
      { name: '牛肉', amount: '300g' },
      { name: '盐', amount: '适量' },
      { name: '葱' }
    ],
    calories: 420,
    steps: ['牛肉切块清洗', '小火炖煮']
  });
  assert.equal(response.status, 201, response.text);
  const fullDish = response.body.dishes.find((dish: any) => dish.name === '完整测试菜');
  assert.ok(fullDish);
  assert.match(fullDish.id, /^dish_/);
  assert.notEqual(fullDish.id, 'client-supplied-dish-id');
  assert.equal(fullDish.category, tempCategory.id);
  assert.equal(fullDish.image, null);
  assert.deepEqual(fullDish.ingredients, [
    { name: '牛肉', amount: '300g' },
    { name: '盐', amount: '适量' },
    { name: '葱', amount: '' }
  ]);
  assert.equal(fullDish.calories, 420);
  assert.equal('steps' in fullDish, false);
  const fullDetail = await api('GET', `/api/menu/dishes/${fullDish.id}`);
  assert.equal(fullDetail.status, 200, fullDetail.text);
  assert.deepEqual(fullDetail.body.dish.steps, ['牛肉切块清洗', '小火炖煮']);

  response = await api('POST', '/api/menu/dishes', {
    name: '最小测试菜',
    category: tempCategory.id
  });
  assert.equal(response.status, 201, response.text);
  const minimalDish = response.body.dishes.find((dish: any) => dish.name === '最小测试菜');
  assert.ok(minimalDish);
  assert.equal(minimalDish.emoji, '🍽️');
  assert.equal(minimalDish.description, '');
  assert.equal(minimalDish.tag, '');
  assert.equal(minimalDish.minutes, 10);
  assert.equal(minimalDish.difficulty, '简单');
  assert.deepEqual(minimalDish.colors, ['#FFE4D5', '#F4A983']);
  assert.equal(minimalDish.image, null);
  assert.deepEqual(minimalDish.ingredients, []);
  assert.equal(minimalDish.calories, null);
  assert.equal('steps' in minimalDish, false);
  assert.equal(response.body.dishes.length, initialDishCount + 2);
  const minimalDetail = await api('GET', `/api/menu/dishes/${minimalDish.id}`);
  assert.equal(minimalDetail.status, 200, minimalDetail.text);
  assert.deepEqual(minimalDetail.body.dish.steps, []);

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, { id: 'cannot-change' });
  assertError(response, 400, 'DISH_ID_IMMUTABLE');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, { name: 'x'.repeat(31) });
  assertError(response, 400, 'BAD_DISH_NAME');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, { category: 'missing-category' });
  assertError(response, 400, 'CATEGORY_NOT_FOUND');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, { minutes: 0 });
  assertError(response, 400, 'BAD_MINUTES');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, { colors: ['#FFF', 'bad'] });
  assertError(response, 400, 'BAD_COLORS');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, { calories: 5001 });
  assertError(response, 400, 'BAD_CALORIES');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, { calories: -1 });
  assertError(response, 400, 'BAD_CALORIES');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, {
    ingredients: Array.from({ length: 21 }, (_, index) => ({ name: `配料${index}`, amount: '1' }))
  });
  assertError(response, 400, 'BAD_INGREDIENTS');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, {
    steps: '不是数组'
  });
  assertError(response, 400, 'BAD_STEPS');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, {
    steps: ['   ']
  });
  assertError(response, 400, 'BAD_STEPS');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, {
    ingredients: [{ name: '', amount: '1' }]
  });
  assertError(response, 400, 'BAD_INGREDIENTS');

  response = await api('PATCH', `/api/menu/dishes/${fullDish.id}`, {
    description: '更新后的描述',
    tag: '',
    ingredients: [{ name: '牛肉', amount: '500g' }],
    calories: null,
    steps: ['牛肉切块', '焯水', '炖煮收汁']
  });
  assert.equal(response.status, 200, response.text);
  const updatedDish = response.body.dishes.find((dish: any) => dish.id === fullDish.id);
  assert.equal(updatedDish.description, '更新后的描述');
  assert.equal(updatedDish.tag, '');
  assert.deepEqual(updatedDish.ingredients, [{ name: '牛肉', amount: '500g' }]);
  assert.equal(updatedDish.calories, null);
  assert.equal('steps' in updatedDish, false);
  const updatedDetail = await api('GET', `/api/menu/dishes/${fullDish.id}`);
  assert.equal(updatedDetail.status, 200, updatedDetail.text);
  assert.deepEqual(updatedDetail.body.dish.steps, ['牛肉切块', '焯水', '炖煮收汁']);

  response = await api('DELETE', `/api/menu/categories/${tempCategory.id}`);
  assertError(response, 409, 'CATEGORY_IN_USE');

  response = await api('DELETE', '/api/menu/categories/missing-category');
  assertError(response, 404, 'CATEGORY_NOT_FOUND');

  response = await api('DELETE', `/api/menu/dishes/${fullDish.id}`);
  assert.equal(response.status, 200, response.text);
  response = await api('DELETE', `/api/menu/dishes/${minimalDish.id}`);
  assert.equal(response.status, 200, response.text);
  response = await api('DELETE', `/api/menu/dishes/${fullDish.id}`);
  assertError(response, 404, 'DISH_NOT_FOUND');

  response = await api('DELETE', `/api/menu/categories/${tempCategory.id}`);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.categories.length, initialCategoryCount);
  assert.equal(response.body.dishes.length, initialDishCount);
});

test('订单：活动单唯一、加菜合并、状态机、并发唯一约束与订单号序列', { timeout: 30000 }, async () => {
  let state = await readState();
  const legacyActive = state.find((order) => order.id === 'ord_legacy_active');
  assert.ok(legacyActive);
  assert.equal(legacyActive.status, 'pending');

  // 旧系统顺序：先校验请求内容，再判断已有活动单。
  let response = await api('POST', '/api/orders', { items: [] });
  assertError(response, 400, 'EMPTY_ORDER');
  response = await api('POST', '/api/orders', {
    items: [{ id: 'legacy-beef', qty: 1 }]
  });
  assertError(response, 409, 'ACTIVE_ORDER_EXISTS');

  response = await api('PATCH', `/api/orders/${legacyActive.id}`, {
    action: 'cancel',
    by: 'customer'
  });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.status, 'cancelled');
  assert.equal(response.body.order.cancelledBy, 'customer');
  assert.equal(response.body.order.cancelReason, undefined);

  response = await api('POST', '/api/orders', {
    items: [
      { id: 'legacy-beef', qty: 1 },
      { id: 'legacy-beef', qty: 2 },
      { id: 'legacy-soup', qty: 1 }
    ],
    note: '少油\r\n谢谢',
    serveAfterMinutes: 60
  });
  assert.equal(response.status, 201, response.text);
  const order = response.body.order;
  assert.equal(order.number, 2050);
  assert.equal(order.status, 'pending');
  assert.equal(order.note, '少油\n谢谢');
  assert.equal(order.serveAfterMinutes, 60);
  assert.deepEqual(order.items, [
    { id: 'legacy-beef', name: '旧数据牛腩', emoji: '🍅', minutes: 40, qty: 3 },
    { id: 'legacy-soup', name: '旧数据汤', emoji: '🥣', minutes: 25, qty: 1 }
  ]);

  response = await api('POST', `/api/orders/${order.id}/items`, {
    items: [{ id: 'legacy-beef', qty: 6 }]
  });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.items.find((item: any) => item.id === 'legacy-beef').qty, 9);
  assert.ok(response.body.order.lastAddedAt);
  assert.ok(!Number.isNaN(Date.parse(response.body.order.lastAddedAt)));

  response = await api('POST', `/api/orders/${order.id}/items`, {
    items: [{ id: 'legacy-beef', qty: 1 }]
  });
  assertError(response, 400, 'TOO_MANY_OF_ONE');

  response = await api('POST', `/api/orders/${order.id}/items`, {
    items: [{ id: 'legacy-soup', qty: 1 }]
  });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.items.find((item: any) => item.id === 'legacy-soup').qty, 2);

  response = await api('POST', `/api/orders/${order.id}/items`, {
    items: [{ id: 'legacy-beef', qty: 0 }]
  });
  assertError(response, 400, 'BAD_QUANTITY');

  response = await api('POST', `/api/orders/${order.id}/items`, {
    items: [{ id: 'unknown-dish', qty: 1 }]
  });
  assertError(response, 400, 'UNKNOWN_DISH');

  response = await api('POST', `/api/orders/${order.id}/items`, {
    items: Array.from({ length: 21 }, () => ({ id: 'legacy-beef', qty: 1 }))
  });
  assertError(response, 400, 'TOO_MANY_ITEMS');

  response = await api('POST', `/api/orders/${order.id}/items`, { items: [] });
  assertError(response, 400, 'EMPTY_ORDER');

  state = await readState();
  assert.equal(
    state.find((candidate) => candidate.id === order.id)!.items.find((item) => item.id === 'legacy-beef')!.qty,
    9
  );

  response = await api('PATCH', `/api/orders/${order.id}`, { action: 'accept' });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.status, 'accepted');
  assert.ok(response.body.order.acceptedAt);
  response = await api('PATCH', `/api/orders/${order.id}`, { action: 'accept' });
  assertError(response, 409, 'INVALID_TRANSITION');

  response = await api('PATCH', `/api/orders/${order.id}`, { action: 'start' });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.status, 'cooking');
  assert.ok(response.body.order.cookingAt);

  response = await api('PATCH', `/api/orders/${order.id}`, { action: 'finish' });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.status, 'done');
  assert.ok(response.body.order.doneAt);
  assert.ok(response.body.order.cookingAt);
  assert.equal(response.body.order.cancelledAt, undefined);

  response = await api('PATCH', `/api/orders/${order.id}`, {
    action: 'cancel',
    by: 'customer'
  });
  assertError(response, 409, 'INVALID_TRANSITION');
  assert.equal(response.body.error, '这一单已经在做了，取消不了啦。');

  response = await api('POST', `/api/orders/${order.id}/items`, {
    items: [{ id: 'legacy-soup', qty: 1 }]
  });
  assertError(response, 409, 'ORDER_NOT_ACTIVE');

  response = await api('PATCH', '/api/orders/ord_missing', { action: 'accept' });
  assertError(response, 404, 'ORDER_NOT_FOUND');

  response = await api('POST', '/api/orders', {
    items: [{ id: 'legacy-beef', qty: 1 }]
  });
  assert.equal(response.status, 201, response.text);
  const secondOrder = response.body.order;
  assert.equal(secondOrder.number, 2051);

  response = await api('PATCH', `/api/orders/${secondOrder.id}`, {
    action: 'cancel',
    by: 'customer',
    reason: 123
  });
  assertError(response, 400, 'BAD_NOTE');
  state = await readState();
  assert.equal(state.find((candidate) => candidate.id === secondOrder.id)!.status, 'pending');

  response = await api('PATCH', `/api/orders/${secondOrder.id}`, {
    action: 'cancel',
    by: 'customer'
  });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.status, 'cancelled');
  assert.equal(response.body.order.cancelledBy, 'customer');
  assert.equal(response.body.order.cancelledAt !== undefined, true);

  assert.equal(await activeOrderCount(), 0);

  const concurrent = await Promise.all([
    api('POST', '/api/orders', { items: [{ id: 'legacy-beef', qty: 1 }] }),
    api('POST', '/api/orders', { items: [{ id: 'legacy-soup', qty: 1 }] })
  ]);
  assert.deepEqual(concurrent.map((item) => item.status).sort(), [201, 409]);
  const winner = concurrent.find((item) => item.status === 201)!;
  const loser = concurrent.find((item) => item.status === 409)!;
  assertError(loser, 409, 'ACTIVE_ORDER_EXISTS');
  assert.equal(winner.body.order.number, 2052);
  assert.equal(await activeOrderCount(), 1);

  const constraint = await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM pg_indexes WHERE indexname = 'orders_one_active_table_unique' AND schemaname = current_schema()"
  );
  assert.equal(Number(constraint.rows[0].count), 1);

  response = await api('PATCH', `/api/orders/${winner.body.order.id}`, {
    action: 'cancel',
    by: 'customer'
  });
  assert.equal(response.status, 200, response.text);

  response = await api('POST', '/api/orders', {
    items: [{ id: 'legacy-beef', qty: 1 }]
  });
  assert.equal(response.status, 201, response.text);
  assert.equal(response.body.order.number, 2053);
  response = await api('PATCH', `/api/orders/${response.body.order.id}`, {
    action: 'cancel',
    by: 'customer'
  });
  assert.equal(response.status, 200, response.text);

  assert.equal(await activeOrderCount(), 0);
  state = await readState();
  assert.ok(state.some((candidate) => candidate.id === 'ord_legacy_active' && candidate.status === 'cancelled'));
  assert.ok(state.some((candidate) => candidate.number === 2050 && candidate.status === 'done'));
  assert.ok(!state.some((candidate) => candidate.number === 2051 && candidate.status === 'pending'));
});

test('菜品图片：上传/读取/替换/移除/删除清理、真实内容校验、路径穿越与请求体限制', { timeout: 45000 }, async () => {
  const JPEG = Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDPooorwD7c/9k=',
    'base64'
  );
  const WEBP = Buffer.from(
    'UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+54v/+QXLC65Gv/XAfnAfnAfysAAA',
    'base64'
  );

  let response = await api('POST', '/api/menu/categories', { name: '图片测试分类' });
  assert.equal(response.status, 201, response.text);
  const categoryId = response.body.categories[response.body.categories.length - 1].id;

  response = await api('POST', '/api/menu/dishes', { name: '图片测试菜', category: categoryId });
  assert.equal(response.status, 201, response.text);
  let dish = response.body.dishes.find((item: any) => item.name === '图片测试菜');
  assert.ok(dish);
  assert.equal(dish.image, null);

  response = await api('PATCH', `/api/menu/dishes/${dish.id}`, {
    imageData: dataUrl('image/png', PNG_1X1)
  });
  assert.equal(response.status, 200, response.text);
  dish = response.body.dishes.find((item: any) => item.id === dish.id);
  const pngUrl = dish.image;
  assert.match(pngUrl, /^\/uploads\/dishes\/img_[0-9a-f-]{36}\.png$/);
  assert.deepEqual(await fs.readFile(fileForImage(pngUrl)), PNG_1X1);

  let imageResponse = await fetch(`${baseUrl}${pngUrl}`);
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get('content-type'), 'image/png');
  assert.equal(imageResponse.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), PNG_1X1);

  // 替换为真实 WebP；旧 PNG 必须清理。
  response = await api('PATCH', `/api/menu/dishes/${dish.id}`, {
    imageData: dataUrl('image/webp', WEBP)
  });
  assert.equal(response.status, 200, response.text);
  dish = response.body.dishes.find((item: any) => item.id === dish.id);
  const webpUrl = dish.image;
  assert.match(webpUrl, /^\/uploads\/dishes\/img_[0-9a-f-]{36}\.webp$/);
  assert.notEqual(webpUrl, pngUrl);
  await assert.rejects(fs.access(fileForImage(pngUrl)));
  assert.deepEqual(await fs.readFile(fileForImage(webpUrl)), WEBP);
  imageResponse = await fetch(`${baseUrl}${webpUrl}`);
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), WEBP);

  const filesBeforeRejected = await uploadFileNames();

  response = await api('PATCH', `/api/menu/dishes/${dish.id}`, {
    imageData: 'not-a-data-url'
  });
  assertError(response, 400, 'BAD_IMAGE_DATA');

  response = await api('PATCH', `/api/menu/dishes/${dish.id}`, {
    imageData: dataUrl('image/jpeg', PNG_1X1)
  });
  assertError(response, 400, 'IMAGE_TYPE_MISMATCH');

  response = await api('PATCH', `/api/menu/dishes/${dish.id}`, {
    imageData: dataUrl('image/png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))
  });
  assertError(response, 400, 'IMAGE_UNSUPPORTED');

  response = await api('PATCH', `/api/menu/dishes/${dish.id}`, {
    image: '/uploads/dishes/anything.png'
  });
  assertError(response, 400, 'IMAGE_FIELD_FORBIDDEN');

  response = await api('PATCH', `/api/menu/dishes/${dish.id}`, {
    imageData: dataUrl('image/png', PNG_1X1),
    removeImage: true
  });
  assertError(response, 400, 'IMAGE_CONTROL_CONFLICT');

  response = await api('PATCH', `/api/menu/dishes/${dish.id}`, { removeImage: 'yes' });
  assertError(response, 400, 'BAD_IMAGE_CONTROL');

  assert.deepEqual(await uploadFileNames(), filesBeforeRejected);
  let menu = await api('GET', '/api/menu');
  assert.equal(menu.body.dishes.find((item: any) => item.id === dish.id).image, webpUrl);

  // POST 接收图片；JPEG 真实内容 + 删除菜品清理文件。
  response = await api('POST', '/api/menu/dishes', {
    name: '带 JPEG 图片的菜',
    category: categoryId,
    imageData: dataUrl('image/jpeg', JPEG)
  });
  assert.equal(response.status, 201, response.text);
  const jpegDish = response.body.dishes.find((item: any) => item.name === '带 JPEG 图片的菜');
  assert.match(jpegDish.image, /^\/uploads\/dishes\/img_[0-9a-f-]{36}\.jpg$/);
  assert.deepEqual(await fs.readFile(fileForImage(jpegDish.image)), JPEG);
  imageResponse = await fetch(`${baseUrl}${jpegDish.image}`);
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), JPEG);

  response = await api('DELETE', `/api/menu/dishes/${jpegDish.id}`);
  assert.equal(response.status, 200, response.text);
  await assert.rejects(fs.access(fileForImage(jpegDish.image)));

  // 再次挂图，用于安全读取检查。
  response = await api('PATCH', `/api/menu/dishes/${dish.id}`, {
    imageData: dataUrl('image/png', PNG_1X1)
  });
  assert.equal(response.status, 200, response.text);
  dish = response.body.dishes.find((item: any) => item.id === dish.id);
  const safeImageUrl = dish.image;

  await fs.writeFile(path.join(uploadDir, 'secret.txt'), 'TOP_SECRET_OUTSIDE_DISHES', 'utf8');
  await fs.writeFile(path.join(uploadDir, 'dishes', 'secret.txt'), 'TOP_SECRET_TEXT_FILE', 'utf8');

  const listing = await rawGet('/uploads/dishes/');
  assert.equal(listing.status, 404);
  assert.ok(!listing.text.includes('TOP_SECRET'));
  assert.ok(!listing.text.includes('img_'));

  const blockedPaths = [
    '/uploads/dishes',
    '/uploads/dishes/secret.txt',
    '/uploads/dishes/../secret.txt',
    '/uploads/dishes/%2e%2e%2fsecret.txt',
    '/uploads/dishes/..%2fsecret.txt',
    '/uploads/dishes/%2e%2e%5csecret.txt',
    '/uploads/dishes/..%5csecret.txt'
  ];
  for (const blockedPath of blockedPaths) {
    const blocked = await rawGet(blockedPath);
    assert.ok([400, 404].includes(blocked.status), `${blockedPath} -> ${blocked.status}`);
    assert.ok(!blocked.text.includes('TOP_SECRET'));
  }

  imageResponse = await fetch(`${baseUrl}/uploads/dishes/missing-file.png`);
  assert.equal(imageResponse.status, 404);
  imageResponse = await fetch(`${baseUrl}${safeImageUrl}`);
  assert.equal(imageResponse.status, 200);
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), PNG_1X1);

  // 解码后超过 2.5 MB：请求在菜品接口的 8 MB 限额内，但图片校验必须拒绝。
  const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 1);
  PNG_1X1.copy(oversized);
  const filesBeforeLarge = await uploadFileNames();
  response = await api('POST', '/api/menu/dishes', {
    name: '超大图片菜',
    category: categoryId,
    imageData: dataUrl('image/png', oversized)
  });
  assertError(response, 413, 'IMAGE_TOO_LARGE');
  assert.deepEqual(await uploadFileNames(), filesBeforeLarge);
  menu = await api('GET', '/api/menu');
  assert.ok(!menu.body.dishes.some((item: any) => item.name === '超大图片菜'));

  // 普通接口仍限制 100 KB。
  response = await api('POST', '/api/menu/categories', { name: 'x'.repeat(110 * 1024) });
  assertError(response, 413, 'BODY_TOO_LARGE');

  // 菜品接口放宽到约 8 MB，超过仍要拒绝。
  const enormousDishBody = JSON.stringify({
    name: '超大请求菜',
    category: categoryId,
    padding: 'x'.repeat(8 * 1024 * 1024 + 100 * 1024)
  });
  response = await api('POST', '/api/menu/dishes', undefined, {
    rawBody: enormousDishBody,
    headers: { 'Content-Type': 'application/json' }
  });
  assertError(response, 413, 'BODY_TOO_LARGE');

  response = await api('PATCH', `/api/menu/dishes/${dish.id}`, { removeImage: true });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.dishes.find((item: any) => item.id === dish.id).image, null);
  await assert.rejects(fs.access(fileForImage(safeImageUrl)));
  imageResponse = await fetch(`${baseUrl}${safeImageUrl}`);
  assert.equal(imageResponse.status, 404);

  response = await api('DELETE', `/api/menu/dishes/${dish.id}`);
  assert.equal(response.status, 200, response.text);
  response = await api('DELETE', `/api/menu/categories/${categoryId}`);
  assert.equal(response.status, 200, response.text);

  await fs.unlink(path.join(uploadDir, 'secret.txt')).catch(() => undefined);
  await fs.unlink(path.join(uploadDir, 'dishes', 'secret.txt')).catch(() => undefined);
});

test('PushPlus：新单/加菜/接单/开做/开饭/两端取消的通知点与失败不阻塞主流程', { timeout: 30000 }, async () => {
  await ensureNoActiveOrder();
  await notifier.flush();
  pushRequests = [];
  logger.clear();

  let response = await api('POST', '/api/orders', {
    items: [{ id: 'legacy-beef', qty: 2 }],
    note: '不要葱',
    serveAfterMinutes: 30
  });
  assert.equal(response.status, 201, response.text);
  const order = response.body.order as Order;
  await notifier.flush();
  assert.equal(pushRequests.length, 1);
  assert.equal(pushRequests[0].body.token, 'test-kitchen-token');
  assert.equal(pushRequests[0].body.title, `🍚 新订单 #${order.number} · 小两口食堂`);
  assert.equal(pushRequests[0].body.template, 'markdown');
  assert.equal(pushRequests[0].body.channel, 'wechat');
  assert.match(String(pushRequests[0].body.content), /\*\*2 份 · 希望 .* 左右开饭\*\*/);
  assert.match(String(pushRequests[0].body.content), /旧数据牛腩 × 2/);
  assert.match(String(pushRequests[0].body.content), /备注/);
  assert.ok(String(pushRequests[0].body.content).includes('http://canteen.test/kitchen'));

  await clearPushRequests();
  response = await api('POST', `/api/orders/${order.id}/items`, {
    items: [{ id: 'legacy-soup', qty: 1 }]
  });
  assert.equal(response.status, 200, response.text);
  await notifier.flush();
  assert.equal(pushRequests.length, 1);
  assert.equal(pushRequests[0].body.token, 'test-kitchen-token');
  assert.equal(pushRequests[0].body.title, `🍽️ 加菜啦 #${order.number} · 小两口食堂`);
  assert.match(String(pushRequests[0].body.content), /\*\*新增：\*\* 🥣 旧数据汤 × 1/);
  assert.ok(String(pushRequests[0].body.content).includes('http://canteen.test/kitchen'));

  await clearPushRequests();
  response = await api('PATCH', `/api/orders/${order.id}`, { action: 'accept' });
  assert.equal(response.status, 200, response.text);
  await notifier.flush();
  assert.equal(pushRequests.length, 1);
  assert.equal(pushRequests[0].body.token, 'test-customer-token');
  assert.equal(pushRequests[0].body.title, `👨‍🍳 大厨接单啦 #${order.number}`);
  assert.ok(String(pushRequests[0].body.content).includes('http://canteen.test/'));

  await clearPushRequests();
  response = await api('PATCH', `/api/orders/${order.id}`, { action: 'start' });
  assert.equal(response.status, 200, response.text);
  await notifier.flush();
  assert.equal(pushRequests.length, 1);
  assert.equal(pushRequests[0].body.token, 'test-customer-token');
  assert.equal(pushRequests[0].body.title, `🔥 开始做饭啦 #${order.number}`);

  await clearPushRequests();
  response = await api('PATCH', `/api/orders/${order.id}`, { action: 'finish' });
  assert.equal(response.status, 200, response.text);
  await notifier.flush();
  assert.equal(pushRequests.length, 1);
  assert.equal(pushRequests[0].body.token, 'test-customer-token');
  assert.equal(pushRequests[0].body.title, `🍽️ 开饭啦！订单 #${order.number}`);
  assert.ok(String(pushRequests[0].body.content).includes('http://canteen.test/'));
  assert.ok(String(pushRequests[0].body.content).includes('打开 HelloKitchen'));

  await clearPushRequests();
  response = await api('POST', '/api/orders', {
    items: [{ id: 'legacy-soup', qty: 1 }]
  });
  assert.equal(response.status, 201, response.text);
  const customerCancelOrder = response.body.order as Order;
  await clearPushRequests();
  response = await api('PATCH', `/api/orders/${customerCancelOrder.id}`, {
    action: 'cancel',
    by: 'customer'
  });
  assert.equal(response.status, 200, response.text);
  await notifier.flush();
  assert.equal(pushRequests.length, 1);
  assert.equal(pushRequests[0].body.token, 'test-kitchen-token');
  assert.equal(pushRequests[0].body.title, `🙋 点餐方取消了订单 #${customerCancelOrder.number} · 小两口食堂`);
  assert.match(String(pushRequests[0].body.content), /这一单不用做啦/);

  await clearPushRequests();
  response = await api('POST', '/api/orders', {
    items: [{ id: 'legacy-beef', qty: 1 }]
  });
  assert.equal(response.status, 201, response.text);
  const chefCancelOrder = response.body.order as Order;
  await clearPushRequests();
  response = await api('PATCH', `/api/orders/${chefCancelOrder.id}`, {
    action: 'cancel',
    by: 'chef',
    reason: '临时加班'
  });
  assert.equal(response.status, 200, response.text);
  await notifier.flush();
  assert.equal(pushRequests.length, 1);
  assert.equal(pushRequests[0].body.token, 'test-customer-token');
  assert.equal(pushRequests[0].body.title, `😥 大厨取消了订单 #${chefCancelOrder.number}`);
  assert.match(String(pushRequests[0].body.content), /临时加班/);
  assert.ok(String(pushRequests[0].body.content).includes('http://canteen.test/'));

  // 通知上游失败时，主流程仍成功，仅记录日志；随后通知恢复。
  await clearPushRequests();
  logger.clear();
  pushShouldFail = true;
  try {
    response = await api('POST', '/api/orders', {
      items: [{ id: 'legacy-soup', qty: 1 }]
    });
    assert.equal(response.status, 201, response.text);
    const failedNotifyOrder = response.body.order as Order;
    await notifier.flush();
    pushShouldFail = false;

    assert.equal(pushRequests.length, 0);
    assert.ok(logger.messages.some((message) => message.includes('PushPlus HTTP 500（kitchen）')));
    assert.ok(!logger.messages.join('\n').includes('test-kitchen-token'));
    assert.ok(!logger.messages.join('\n').includes('test-customer-token'));

    response = await api('PATCH', `/api/orders/${failedNotifyOrder.id}`, {
      action: 'cancel',
      by: 'customer'
    });
    assert.equal(response.status, 200, response.text);
    await notifier.flush();
    assert.equal(pushRequests.length, 1);
    assert.equal(pushRequests[0].body.token, 'test-kitchen-token');
  } finally {
    pushShouldFail = false;
  }

  await notifier.flush();
  assert.equal(await activeOrderCount(), 0);
});

test('SSE：连接初始推送、菜单与订单广播、两个客户端同时接收、serverTime', { timeout: 20000 }, async () => {
  await ensureNoActiveOrder();
  await notifier.flush();
  const clientA = new SseClient(baseUrl);
  const clientB = new SseClient(baseUrl);
  let createdCategoryId: string | null = null;
  let activeOrderId: string | null = null;

  try {
    const initialOrdersA = await clientA.waitFor('orders', () => true);
    const initialMenuA = await clientA.waitFor('menu', () => true);
    const initialOrdersB = await clientB.waitFor('orders', () => true);
    const initialMenuB = await clientB.waitFor('menu', () => true);
    assert.ok(Array.isArray(initialOrdersA.orders));
    assert.ok(Array.isArray(initialOrdersB.orders));
    assert.ok(Array.isArray(initialMenuA.categories));
    assert.ok(Array.isArray(initialMenuB.categories));
    assert.ok(Array.isArray(initialMenuA.dishes));
    assert.ok(!Number.isNaN(Date.parse(initialOrdersA.serverTime)));
    assert.ok(!Number.isNaN(Date.parse(initialMenuA.serverTime)));

    const markMenuA = clientA.events.length;
    const markMenuB = clientB.events.length;
    const categoryResponse = await api('POST', '/api/menu/categories', { name: 'SSE 分类' });
    assert.equal(categoryResponse.status, 201, categoryResponse.text);
    createdCategoryId = categoryResponse.body.categories[categoryResponse.body.categories.length - 1].id;
    const menuEventA = await clientA.waitFor(
      'menu',
      (data) => data.categories.some((category: any) => category.id === createdCategoryId),
      markMenuA
    );
    const menuEventB = await clientB.waitFor(
      'menu',
      (data) => data.categories.some((category: any) => category.id === createdCategoryId),
      markMenuB
    );
    assert.ok(!Number.isNaN(Date.parse(menuEventA.serverTime)));
    assert.ok(!Number.isNaN(Date.parse(menuEventB.serverTime)));
    assert.ok(menuEventA.dishes.some((dish: any) => dish.id === 'legacy-beef'));

    const markOrdersA = clientA.events.length;
    const markOrdersB = clientB.events.length;
    const orderResponse = await api('POST', '/api/orders', {
      items: [{ id: 'legacy-beef', qty: 1 }]
    });
    assert.equal(orderResponse.status, 201, orderResponse.text);
    activeOrderId = orderResponse.body.order.id;
    const orderEventA = await clientA.waitFor(
      'orders',
      (data) => data.orders.some((order: any) => order.id === activeOrderId),
      markOrdersA
    );
    const orderEventB = await clientB.waitFor(
      'orders',
      (data) => data.orders.some((order: any) => order.id === activeOrderId),
      markOrdersB
    );
    assert.ok(!Number.isNaN(Date.parse(orderEventA.serverTime)));
    assert.ok(!Number.isNaN(Date.parse(orderEventB.serverTime)));
    assert.equal(orderEventA.orders.find((order: any) => order.id === activeOrderId).status, 'pending');

    const markCancelA = clientA.events.length;
    const cancelResponse = await api('PATCH', `/api/orders/${activeOrderId}`, {
      action: 'cancel',
      by: 'customer'
    });
    assert.equal(cancelResponse.status, 200, cancelResponse.text);
    const cancelEvent = await clientA.waitFor(
      'orders',
      (data) => data.orders.some((order: any) => order.id === activeOrderId && order.status === 'cancelled'),
      markCancelA
    );
    assert.ok(cancelEvent.serverTime);
    activeOrderId = null;

    if (createdCategoryId) {
      const deleteCategory = await api('DELETE', `/api/menu/categories/${createdCategoryId}`);
      assert.equal(deleteCategory.status, 200, deleteCategory.text);
      createdCategoryId = null;
    }
  } finally {
    clientA.close();
    clientB.close();
    if (activeOrderId) {
      await api('PATCH', `/api/orders/${activeOrderId}`, {
        action: 'cancel',
        by: 'customer'
      }).catch(() => undefined);
    }
    if (createdCategoryId) {
      await api('DELETE', `/api/menu/categories/${createdCategoryId}`).catch(() => undefined);
    }
  }

  assert.equal(await activeOrderCount(), 0);
});

test('订单历史：自动保留最多 400 条、清空历史保留活动单', { timeout: 20000 }, async () => {
  await ensureNoActiveOrder();
  assert.equal(await activeOrderCount(), 0);

  await pool.query(
    `INSERT INTO orders (id, number, note, serve_after_minutes, status, created_at, updated_at, done_at)
     SELECT 'bulk_' || g, 9000 + g, '', 0, 'done',
            now() - (g * interval '1 minute'),
            now() - (g * interval '1 minute'),
            now() - (g * interval '1 minute')
     FROM generate_series(1, 405) AS g
     ON CONFLICT DO NOTHING`
  );
  const beforeHistory = Number((await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM orders WHERE status IN ('done','cancelled')"
  )).rows[0].count);
  assert.ok(beforeHistory > 400);

  let response = await api('POST', '/api/orders', {
    items: [{ id: 'legacy-beef', qty: 1 }]
  });
  assert.equal(response.status, 201, response.text);
  const active = response.body.order as Order;

  const historyAfterTrim = Number((await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM orders WHERE status IN ('done','cancelled')"
  )).rows[0].count);
  assert.equal(historyAfterTrim, 400);
  assert.equal(await activeOrderCount(), 1);

  response = await api('DELETE', '/api/orders/history');
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.orders.length, 1);
  assert.equal(response.body.orders[0].id, active.id);
  assert.equal(response.body.orders[0].status, 'pending');

  const historyAfterClear = Number((await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM orders WHERE status IN ('done','cancelled')"
  )).rows[0].count);
  assert.equal(historyAfterClear, 0);
  assert.equal(await activeOrderCount(), 1);

  response = await api('PATCH', `/api/orders/${active.id}`, {
    action: 'cancel',
    by: 'customer'
  });
  assert.equal(response.status, 200, response.text);
  assert.equal(await activeOrderCount(), 0);
});

test('AI：状态、DeepSeek mock 成功/失败/超时/结构错误、限流以及未配置/未启用', { timeout: 45000 }, async () => {
  const aiStatus = await api('GET', '/api/ai/status');
  assert.equal(aiStatus.status, 200);
  assert.deepEqual(aiStatus.body, {
    ok: true,
    provider: 'deepseek',
    enabled: true,
    configured: true,
    model: 'deepseek-flash'
  });

  logger.clear();
  aiMode = 'success';
  let response = await api('POST', '/api/ai/dish-details', {
    name: '番茄牛腩',
    description: '酸甜浓郁',
    categoryName: '下饭菜',
    tag: '大厨拿手',
    difficulty: '进阶',
    minutes: 40
  });
  assert.equal(response.status, 200, response.text);
  assert.deepEqual(response.body.ingredients, [
    { name: '牛腩', amount: '300g' },
    { name: '番茄', amount: '2个' },
    { name: '盐', amount: '适量' }
  ]);
  assert.equal(response.body.calories, 520);
  assert.equal(response.body.description, '酸甜浓郁，牛腩软烂，很适合配米饭。');
  assert.deepEqual(response.body.steps, [
    '牛腩切块焯水',
    '番茄炒出汁后加水炖煮',
    '调味收汁'
  ]);
  assert.ok(!response.text.includes('test-ai-key-not-real'));
  assert.equal(aiRequests.length, 1);
  const upstreamRequest = aiRequests[0];
  assert.equal(upstreamRequest.path, '/chat/completions');
  assert.equal(upstreamRequest.headers.authorization, 'Bearer test-ai-key-not-real');
  assert.equal(upstreamRequest.body.model, 'deepseek-flash');
  assert.equal(upstreamRequest.body.stream, false);
  assert.equal(upstreamRequest.body.max_tokens, 2048);
  assert.deepEqual(upstreamRequest.body.thinking, { type: 'disabled' });
  assert.deepEqual(upstreamRequest.body.response_format, { type: 'json_object' });
  const upstreamMessages = upstreamRequest.body.messages as Array<{ role: string; content: string }>;
  assert.equal(upstreamMessages[0].role, 'system');
  assert.equal(upstreamMessages[1].role, 'user');
  assert.match(upstreamMessages[1].content, /番茄牛腩/);
  assert.match(upstreamMessages[1].content, /下饭菜/);
  assert.ok(!JSON.stringify(upstreamMessages).includes('test-ai-key-not-real'));

  logger.clear();
  aiMode = 'failure';
  response = await api('POST', '/api/ai/dish-details', { name: '失败测试菜' });
  assertError(response, 502, 'AI_UPSTREAM_ERROR');
  assert.ok(!response.text.includes('UPSTREAM_SECRET_SHOULD_NOT_LEAK'));
  assert.ok(!response.text.includes('test-ai-key-not-real'));
  assert.ok(!logger.messages.join('\n').includes('UPSTREAM_SECRET_SHOULD_NOT_LEAK'));
  assert.ok(!logger.messages.join('\n').includes('test-ai-key-not-real'));

  logger.clear();
  aiMode = 'timeout';
  const startedAt = Date.now();
  response = await api('POST', '/api/ai/dish-details', { name: '超时测试菜' });
  assertError(response, 504, 'AI_TIMEOUT');
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 200, `timeout returned too early: ${elapsed}ms`);
  assert.ok(elapsed < 3000, `timeout returned too late: ${elapsed}ms`);
  assert.ok(!logger.messages.join('\n').includes('test-ai-key-not-real'));

  aiMode = 'malformed';
  response = await api('POST', '/api/ai/dish-details', { name: '解析失败测试菜' });
  assertError(response, 502, 'AI_BAD_RESPONSE');

  aiMode = 'bad_schema';
  response = await api('POST', '/api/ai/dish-details', { name: '结构失败测试菜' });
  assertError(response, 502, 'AI_BAD_RESPONSE');

  aiMode = 'missing_description';
  response = await api('POST', '/api/ai/dish-details', { name: '缺少简介测试菜' });
  assertError(response, 502, 'AI_BAD_RESPONSE');

  aiMode = 'missing_steps';
  response = await api('POST', '/api/ai/dish-details', { name: '缺少做法测试菜' });
  assertError(response, 502, 'AI_BAD_RESPONSE');

  response = await api('POST', '/api/ai/dish-details', { description: '没有菜名' });
  assertError(response, 400, 'BAD_AI_REQUEST');

  // 前面的调用已经消耗配额；每 10 分钟 20 次，继续调用直到出现 429。
  aiMode = 'success';
  let hitRateLimit = false;
  let rateLimitedResponse: ApiResponse | null = null;
  for (let index = 0; index < 30; index += 1) {
    response = await api('POST', '/api/ai/dish-details', { name: `限流测试菜${index}` });
    if (response.status === 429) {
      hitRateLimit = true;
      rateLimitedResponse = response;
      break;
    }
    assert.equal(response.status, 200, response.text);
  }
  assert.equal(hitRateLimit, true);
  assertError(rateLimitedResponse!, 429, 'AI_RATE_LIMITED');
  const retryAfter = Number(rateLimitedResponse!.headers.get('retry-after'));
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0);
  const upstreamCountAtLimit = aiRequests.length;
  response = await api('POST', '/api/ai/dish-details', { name: '限流后不再请求上游' });
  assertError(response, 429, 'AI_RATE_LIMITED');
  assert.equal(aiRequests.length, upstreamCountAtLimit);

  const limiter = new InMemoryRateLimiter({ windowMs: 1000, maxRequests: 2 });
  assert.equal(limiter.consume('unit').allowed, true);
  assert.equal(limiter.consume('unit').allowed, true);
  assert.equal(limiter.consume('unit').allowed, false);

  // 未配置 AI 的独立实例。
  const missingAi = new AiService({
    configPath: path.join(tempRoot, 'missing-ai.json'),
    logger
  });
  const unconfigured = await startTemporaryApp(missingAi);
  try {
    let status = await api('GET', '/api/ai/status', undefined, { origin: unconfigured.origin });
    assert.equal(status.status, 200);
    assert.equal(status.body.enabled, false);
    assert.equal(status.body.configured, false);
    assert.equal(status.body.model, 'deepseek-flash');
    response = await api('POST', '/api/ai/dish-details', { name: '未配置测试菜' }, { origin: unconfigured.origin });
    assertError(response, 503, 'AI_NOT_CONFIGURED');
  } finally {
    await unconfigured.close();
  }

  // 配置了 Key 但 enabled=false。
  const disabledConfigPath = path.join(tempRoot, 'disabled-ai.json');
  await fs.writeFile(disabledConfigPath, JSON.stringify({
    provider: 'deepseek',
    enabled: false,
    baseUrl: 'http://127.0.0.1:1',
    model: 'deepseek-flash',
    apiKey: 'test-ai-key-not-real',
    timeoutMs: 300
  }), 'utf8');
  const disabledAi = new AiService({ configPath: disabledConfigPath, logger });
  const disabled = await startTemporaryApp(disabledAi);
  try {
    const status = await api('GET', '/api/ai/status', undefined, { origin: disabled.origin });
    assert.equal(status.status, 200);
    assert.equal(status.body.enabled, false);
    assert.equal(status.body.configured, true);
    response = await api(
      'POST',
      '/api/ai/dish-details',
      { name: '禁用测试菜' },
      { origin: disabled.origin }
    );
    assertError(response, 503, 'AI_DISABLED');
    assert.ok(!response.text.includes('test-ai-key-not-real'));
  } finally {
    await disabled.close();
  }
});

test('最后一个分类不可删（含并发保护），删除菜品不破坏历史订单快照', { timeout: 20000 }, async () => {
  const menuResponse = await api('GET', '/api/menu');
  assert.equal(menuResponse.status, 200, menuResponse.text);
  const historyBefore = await readState();
  const snapshotOrder = historyBefore.find((order) => order.items.length > 0);
  assert.ok(snapshotOrder, '删除菜品前应至少有一条历史订单快照');

  for (const dish of menuResponse.body.dishes) {
    const response = await api('DELETE', `/api/menu/dishes/${dish.id}`);
    assert.equal(response.status, 200, response.text);
  }

  const menuAfterDishes = await api('GET', '/api/menu');
  assert.equal(menuAfterDishes.body.dishes.length, 0);
  const categories: Array<{ id: string }> = [...menuAfterDishes.body.categories];
  assert.ok(categories.length >= 1);

  while (categories.length > 2) {
    const category = categories.shift()!;
    const response = await api('DELETE', `/api/menu/categories/${category.id}`);
    assert.equal(response.status, 200, response.text);
  }

  if (categories.length === 2) {
    const concurrentDeletes = await Promise.all([
      api('DELETE', `/api/menu/categories/${categories[0].id}`),
      api('DELETE', `/api/menu/categories/${categories[1].id}`)
    ]);
    assert.deepEqual(concurrentDeletes.map((item) => item.status).sort(), [200, 409]);
    assert.equal(concurrentDeletes.find((item) => item.status === 409)!.body.code, 'LAST_CATEGORY');
  }

  const lastMenu = await api('GET', '/api/menu');
  assert.equal(lastMenu.body.categories.length, 1);
  const lastCategoryId = lastMenu.body.categories[0].id;
  const lastDelete = await api('DELETE', `/api/menu/categories/${lastCategoryId}`);
  assertError(lastDelete, 409, 'LAST_CATEGORY');

  const finalMenu = await api('GET', '/api/menu');
  assert.equal(finalMenu.body.categories.length, 1);
  assert.equal(finalMenu.body.categories[0].id, lastCategoryId);
  assert.equal(finalMenu.body.dishes.length, 0);

  const historyAfter = await readState();
  const snapshotAfter = historyAfter.find((order) => order.id === snapshotOrder.id);
  assert.ok(snapshotAfter, '历史订单不应因删除菜品而消失');
  assert.ok(snapshotAfter.items.length > 0);
  assert.equal(snapshotAfter.items[0].id, snapshotOrder.items[0].id);
  assert.equal(snapshotAfter.items[0].name, snapshotOrder.items[0].name);
});

test('QA 回归：非法 Unicode、严格数字、AI 空热量、通知缺配置与菜单并发 SSE', { timeout: 60000 }, async () => {
  await ensureNoActiveOrder();
  const menuBefore = await api('GET', '/api/menu');
  assert.equal(menuBefore.status, 200, menuBefore.text);
  const categoryId = menuBefore.body.categories[0].id as string;

  const createdDish = await api('POST', '/api/menu/dishes', {
    name: '回归测试菜',
    emoji: '🍽️',
    category: categoryId,
    minutes: 10
  });
  assert.equal(createdDish.status, 201, createdDish.text);
  const dishId = createdDish.body.dishes.find((dish: any) => dish.name === '回归测试菜').id as string;

  assert.equal(isWellFormedText('正常'), true);
  assert.equal(isWellFormedText('正常😀'), true);
  assert.equal(isWellFormedText('末尾\ud800'), false);
  assert.equal(isWellFormedText('末尾\udc00'), false);
  assert.equal(isWellFormedIdentifier('末尾\ud800'), false);
  assert.equal(isWellFormedIdentifier('\ud800'), false);

  const sequenceState = async () =>
    (
      await pool.query<{ last_value: string; is_called: boolean }>(
        'SELECT last_value::text AS last_value, is_called FROM order_number_seq'
      )
    ).rows[0];
  const sequenceBefore = await sequenceState();

  assertError(
    await api('POST', '/api/orders', {
      items: [{ id: dishId, qty: 1 }],
      note: 'a\u0000b'
    }),
    400,
    'BAD_NOTE'
  );
  assertError(
    await api('POST', '/api/orders', {
      items: [{ id: dishId, qty: 1 }],
      note: 'a\ud800b'
    }),
    400,
    'BAD_NOTE'
  );
  assertError(
    await api('POST', '/api/orders', {
      items: [{ id: dishId, qty: 1 }],
      note: '末尾\ud800'
    }),
    400,
    'BAD_NOTE'
  );
  assertError(
    await api('POST', '/api/orders', { items: [{ id: dishId, qty: true }] }),
    400,
    'BAD_QUANTITY'
  );
  assertError(
    await api('POST', '/api/orders', {
      items: [{ id: dishId, qty: 1 }],
      serveAfterMinutes: [30]
    }),
    400,
    'BAD_SERVE_TIME'
  );
  assertError(
    await api('POST', '/api/orders', { items: [{ id: '\u0000', qty: 1 }] }),
    400,
    'BAD_ITEM'
  );
  assert.deepEqual(await sequenceState(), sequenceBefore, '失败的下单请求不应消耗订单号');

  const badMenuName = await api('PATCH', `/api/menu/dishes/${dishId}`, { name: '菜\u0000' });
  assert.equal(badMenuName.status, 400, badMenuName.text);
  assert.equal(badMenuName.body.ok, false);
  const badMenuTrailing = await api('PATCH', `/api/menu/dishes/${dishId}`, {
    name: '菜\ud800'
  });
  assert.equal(badMenuTrailing.status, 400, badMenuTrailing.text);

  const badCategory = await api('POST', '/api/menu/categories', { name: '分类\u0000' });
  assert.equal(badCategory.status, 400, badCategory.text);
  const badCategoryTrailing = await api('POST', '/api/menu/categories', {
    name: '分类\ud800'
  });
  assert.equal(badCategoryTrailing.status, 400, badCategoryTrailing.text);

  const missingNotifier = new Notifier({
    configPath: path.join(tempRoot, 'missing-notify.json'),
    logger
  });
  assert.equal(missingNotifier.getStatus().enabled, false);

  const previousAiMode = aiMode;
  const freshAi = new AiService({ configPath: aiConfigFile, logger, rateLimitMax: 5 });
  const freshApp = await startTemporaryApp(freshAi);
  aiMode = 'empty_calories';
  try {
    assertError(
      await api('POST', '/api/ai/dish-details', { name: '回归测试' }, { origin: freshApp.origin }),
      502,
      'AI_BAD_RESPONSE'
    );
    assertError(
      await api('POST', '/api/ai/dish-details', { name: '末尾\ud800' }, { origin: freshApp.origin }),
      400,
      'BAD_AI_REQUEST'
    );
    aiMode = 'bad_unicode';
    assertError(
      await api('POST', '/api/ai/dish-details', { name: '回归测试' }, { origin: freshApp.origin }),
      502,
      'AI_BAD_RESPONSE'
    );
  } finally {
    aiMode = previousAiMode;
    await freshApp.close();
  }

  const client = new SseClient(baseUrl);
  try {
    const initialMenu = await client.waitFor('menu', () => true);
    assert.ok(Array.isArray(initialMenu.dishes));
    const mark = client.events.length;
    const responses = await Promise.all(
      Array.from({ length: 18 }, (_, index) =>
        api('PATCH', `/api/menu/dishes/${dishId}`, { tag: `并发${index}` })
      )
    );
    for (const response of responses) {
      assert.equal(response.status, 200, response.text);
    }

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      const menuCount = client.events
        .slice(mark)
        .filter((entry) => entry.event === 'menu').length;
      if (menuCount >= 18) break;
      await sleep(20);
    }
    const menuEvents = client.events
      .slice(mark)
      .filter((entry) => entry.event === 'menu');
    assert.ok(menuEvents.length >= 18, `应收到 18 条并发菜单事件，实际 ${menuEvents.length}`);

    const finalMenu = await api('GET', '/api/menu');
    assert.equal(finalMenu.status, 200, finalMenu.text);
    const finalDish = finalMenu.body.dishes.find((dish: any) => dish.id === dishId);
    assert.ok(finalDish);
    const lastEventDish = menuEvents[menuEvents.length - 1].data.dishes.find(
      (dish: any) => dish.id === dishId
    );
    assert.ok(lastEventDish);
    assert.equal(lastEventDish.tag, finalDish.tag, '最后一条菜单事件应与数据库最终状态一致');
  } finally {
    client.close();
    await api('DELETE', `/api/menu/dishes/${dishId}`).catch(() => undefined);
  }

  await ensureNoActiveOrder();
});

test('访问码权限：长期码/临时码、默认时长、按餐桌隔离与角色限制', { timeout: 45000 }, async () => {
  await ensureNoActiveOrder();
  let menuResponse = await api('GET', '/api/menu');
  assert.equal(menuResponse.status, 200, menuResponse.text);
  let categoryId = menuResponse.body.categories[0]?.id as string | undefined;
  if (!categoryId) {
    const createdCategory = await api('POST', '/api/menu/categories', { name: '权限测试分类' });
    assert.equal(createdCategory.status, 201, createdCategory.text);
    categoryId = createdCategory.body.categories[0].id as string;
    menuResponse = await api('GET', '/api/menu');
  }
  const createdDish = await api('POST', '/api/menu/dishes', {
    name: '权限测试菜',
    category: categoryId
  });
  assert.equal(createdDish.status, 201, createdDish.text);
  const dishId = (createdDish.body.dishes.find((dish: any) => dish.name === '权限测试菜') as any).id as string;

  // 匿名访问必须被拒绝。
  assertError(await api('GET', '/api/state', undefined, { cookie: null }), 401, 'AUTH_REQUIRED');
  assertError(await api('GET', '/api/admin/state', undefined, { cookie: null }), 401, 'ADMIN_AUTH_REQUIRED');

  let overview = await api('GET', '/api/access/overview');
  assert.equal(overview.status, 200, overview.text);
  assert.equal(overview.body.settings.tempCodeDefaultHours, 24);
  assert.ok(overview.body.tables.some((table: any) => table.id === 'home'));

  const createdTable = await api('POST', '/api/access/tables', { name: 'QA 测试桌', emoji: '🍜' });
  assert.equal(createdTable.status, 201, createdTable.text);
  const tableId = createdTable.body.table.id as string;

  // 默认时长可调（12 小时），也有上下限校验。
  let settingsResponse = await api('PATCH', '/api/access/settings', { tempCodeDefaultHours: 12 });
  assert.equal(settingsResponse.status, 200, settingsResponse.text);
  assert.equal(settingsResponse.body.settings.tempCodeDefaultHours, 12);
  assertError(
    await api('PATCH', '/api/access/settings', { tempCodeDefaultHours: 0 }),
    400,
    'BAD_CODE_DURATION'
  );

  const defaultTemp = await api('POST', '/api/access/codes', {
    tableId,
    kind: 'temp',
    label: '默认时长'
  });
  assert.equal(defaultTemp.status, 201, defaultTemp.text);
  assert.match(String(defaultTemp.body.code.code), /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
  const defaultExpiry = new Date(defaultTemp.body.code.expiresAt).getTime();
  assert.ok(Math.abs(defaultExpiry - (Date.now() + 12 * 3600 * 1000)) < 60_000);

  const longResponse = await api('POST', '/api/access/codes', {
    tableId,
    kind: 'long',
    label: '家人长期码'
  });
  assert.equal(longResponse.status, 201, longResponse.text);
  const longCode = longResponse.body.code.code as string;
  assert.equal(longResponse.body.code.expiresAt, null);

  const tempResponse = await api('POST', '/api/access/codes', {
    tableId,
    kind: 'temp',
    label: '客人码',
    durationHours: 1
  });
  assert.equal(tempResponse.status, 201, tempResponse.text);
  const tempExpiry = new Date(tempResponse.body.code.expiresAt).getTime();
  assert.ok(Math.abs(tempExpiry - (Date.now() + 3600 * 1000)) < 60_000);

  // 码与餐桌必须匹配；输入允许带连字符和小写。
  assertError(
    await api('POST', '/api/auth/redeem', { tableId: 'home', code: longCode }, { cookie: null }),
    401,
    'INVALID_ACCESS_CODE'
  );
  const formatted = `${longCode.slice(0, 4).toLowerCase()}-${longCode.slice(4)}`;
  const redeem = await api('POST', '/api/auth/redeem', { tableId, code: formatted }, { cookie: null });
  assert.equal(redeem.status, 200, redeem.text);
  assert.equal(redeem.body.order.role, 'member');
  assert.equal(redeem.body.order.tableName, 'QA 测试桌');
  const memberCookie = cookieValue(redeem.headers, 'xlc_order');
  assert.ok(memberCookie.startsWith('xlc_order='));

  const session = await api('GET', '/api/auth/session', undefined, { cookie: memberCookie });
  assert.equal(session.status, 200, session.text);
  assert.equal(session.body.order.tableId, tableId);
  assert.equal(session.body.order.role, 'member');

  // 菜品做法只给后厨：点餐会话不能读取后厨菜品详情。
  assertError(
    await api('GET', `/api/menu/dishes/${dishId}`, undefined, { cookie: memberCookie }),
    401,
    'ADMIN_AUTH_REQUIRED'
  );

  // AI 帮我选：点餐会话可以调用，只返回当前菜单里的菜。
  aiRecommendMode = 'success';
  aiRecommendDishIds = [dishId];
  const aiRecommend = await api(
    'POST',
    '/api/ai/recommend',
    { requirements: '低卡的简餐' },
    { cookie: memberCookie }
  );
  assert.equal(aiRecommend.status, 200, aiRecommend.text);
  assert.equal(aiRecommend.body.ok, true);
  assert.equal(aiRecommend.body.summary, '低卡又适合简餐的一餐');
  assert.deepEqual(aiRecommend.body.recommendations, [
    { dishId, reason: '热量不高，适合简餐' }
  ]);
  assert.ok(!JSON.stringify(aiRecommend.body).includes('steps'));

  assertError(
    await api('POST', '/api/ai/recommend', { requirements: '低卡的简餐' }, { cookie: null }),
    401,
    'AUTH_REQUIRED'
  );
  assertError(
    await api('POST', '/api/ai/recommend', { requirements: '   ' }, { cookie: memberCookie }),
    400,
    'BAD_AI_REQUEST'
  );
  aiRecommendMode = 'invalid_id';
  assertError(
    await api('POST', '/api/ai/recommend', { requirements: '低卡的简餐' }, { cookie: memberCookie }),
    502,
    'AI_BAD_RESPONSE'
  );
  aiRecommendMode = 'success';

  // 长期码点餐，只看到自己餐桌的订单。
  const memberOrder = await api(
    'POST',
    '/api/orders',
    { items: [{ id: dishId, qty: 1 }] },
    { cookie: memberCookie }
  );
  assert.equal(memberOrder.status, 201, memberOrder.text);
  assert.equal(memberOrder.body.order.tableId, tableId);
  assert.ok(memberOrder.body.orders.every((order: any) => order.tableId === tableId));
  const tableOrderId = memberOrder.body.order.id as string;

  // 另一桌同时可以有活动单，管理端能看到全部。
  const homeOrder = await api('POST', '/api/orders', { items: [{ id: dishId, qty: 1 }], tableId: 'home' });
  assert.equal(homeOrder.status, 201, homeOrder.text);
  assert.equal(homeOrder.body.order.tableId, 'home');
  const homeOrderId = homeOrder.body.order.id as string;

  const adminState = await api('GET', '/api/admin/state');
  assert.ok(adminState.body.orders.some((order: any) => order.id === tableOrderId));
  assert.ok(adminState.body.orders.some((order: any) => order.id === homeOrderId));
  const memberState = await api('GET', '/api/state', undefined, { cookie: memberCookie });
  assert.ok(memberState.body.orders.length > 0);
  assert.ok(memberState.body.orders.every((order: any) => order.tableId === tableId));

  // 点餐方不能推进订单状态，也不能动别桌的订单；管理端可以。
  assertError(
    await api('PATCH', `/api/orders/${tableOrderId}`, { action: 'accept' }, { cookie: memberCookie }),
    403,
    'FORBIDDEN'
  );
  assertError(
    await api('PATCH', `/api/orders/${homeOrderId}`, { action: 'cancel' }, { cookie: memberCookie }),
    404,
    'ORDER_NOT_FOUND'
  );

  // 长期码持有人可以派出临时码，临时码持有人不行。
  const invite = await api(
    'POST',
    '/api/my/codes',
    { label: '朋友', durationHours: 2 },
    { cookie: memberCookie }
  );
  assert.equal(invite.status, 201, invite.text);
  assert.equal(invite.body.code.kind, 'temp');
  const inviteCode = invite.body.code.code as string;

  const myCodes = await api('GET', '/api/my/codes', undefined, { cookie: memberCookie });
  assert.equal(myCodes.status, 200, myCodes.text);
  assert.ok(myCodes.body.codes.every((code: any) => code.kind === 'temp'));
  assert.ok(!JSON.stringify(myCodes.body).includes(longCode));

  const guestRedeem = await api('POST', '/api/auth/redeem', { tableId, code: inviteCode }, { cookie: null });
  assert.equal(guestRedeem.status, 200, guestRedeem.text);
  assert.equal(guestRedeem.body.order.role, 'guest');
  const guestCookie = cookieValue(guestRedeem.headers, 'xlc_order');
  assertError(
    await api('POST', '/api/my/codes', { durationHours: 1 }, { cookie: guestCookie }),
    403,
    'FORBIDDEN'
  );

  // 临时码可以取消自己餐桌的待接订单，取消方固定为顾客。
  const guestCancel = await api(
    'PATCH',
    `/api/orders/${tableOrderId}`,
    { action: 'cancel', by: 'chef' },
    { cookie: guestCookie }
  );
  assert.equal(guestCancel.status, 200, guestCancel.text);
  assert.equal(guestCancel.body.order.cancelledBy, 'customer');

  // 点餐方 SSE 只收到自己餐桌的订单；管理端取消别桌订单不会泄露过去。
  const guestSse = new SseClient(baseUrl, '/api/events', guestCookie);
  try {
    const initialOrders = await guestSse.waitFor('orders', () => true);
    assert.ok(initialOrders.orders.every((order: any) => order.tableId === tableId));
    const mark = guestSse.events.length;
    const cancelHome = await api('PATCH', `/api/orders/${homeOrderId}`, {
      action: 'cancel',
      by: 'chef'
    });
    assert.equal(cancelHome.status, 200, cancelHome.text);
    const nextOrders = await guestSse.waitFor('orders', () => true, mark);
    assert.ok(nextOrders.orders.every((order: any) => order.tableId === tableId));
    assert.ok(!nextOrders.orders.some((order: any) => order.id === homeOrderId));
  } finally {
    guestSse.close();
  }

  // 撤销长期码后，该码签发的会话立即失效。
  const deleteLong = await api('DELETE', `/api/access/codes/${longResponse.body.code.id}`);
  assert.equal(deleteLong.status, 200, deleteLong.text);
  assertError(
    await api('GET', '/api/state', undefined, { cookie: memberCookie }),
    401,
    'AUTH_REQUIRED'
  );

  // 管理端退出/登录；退出后需重新登录。
  const logout = await api('POST', '/api/auth/logout', { scope: 'admin' });
  assert.equal(logout.status, 200, logout.text);
  assertError(await api('GET', '/api/admin/state'), 401, 'ADMIN_AUTH_REQUIRED');
  assertError(
    await api('POST', '/api/auth/admin/login', { password: 'wrong-password' }, { cookie: null }),
    401,
    'INVALID_ADMIN_PASSWORD'
  );
  const login = await api(
    'POST',
    '/api/auth/admin/login',
    { password: 'test-admin-password' },
    { cookie: null }
  );
  assert.equal(login.status, 200, login.text);
  adminCookie = cookieValue(login.headers, 'xlc_admin');
  assert.ok(adminCookie.startsWith('xlc_admin='));

  await api('PATCH', '/api/access/settings', { tempCodeDefaultHours: 24 });
  await ensureNoActiveOrder();
});

test('用餐记录：订单名称、评分、文字、照片权限与 AI 起名', { timeout: 30000 }, async () => {
  const createCustomer = async (name: string) => {
    const tableResponse = await api('POST', '/api/access/tables', {
      name,
      emoji: '🍽️'
    });
    assert.equal(tableResponse.status, 201, tableResponse.text);
    const tableId = tableResponse.body.table.id as string;
    const codeResponse = await api('POST', '/api/access/codes', {
      tableId,
      kind: 'long',
      label: '用餐记录测试'
    });
    assert.equal(codeResponse.status, 201, codeResponse.text);
    const code = codeResponse.body.code.code as string;
    const redeem = await api(
      'POST',
      '/api/auth/redeem',
      { tableId, code },
      { cookie: null }
    );
    assert.equal(redeem.status, 200, redeem.text);
    const cookie = cookieValue(redeem.headers, 'xlc_order');
    assert.ok(cookie.startsWith('xlc_order='));
    return { tableId, cookie };
  };

  const customerA = await createCustomer('记录测试桌A');
  const customerB = await createCustomer('记录测试桌B');

  const categoryResponse = await api('POST', '/api/menu/categories', {
    name: '记录测试分类',
    emoji: '🍽️'
  });
  assert.equal(categoryResponse.status, 201, categoryResponse.text);
  const categoryId = categoryResponse.body.categories.find(
    (category: any) => category.name === '记录测试分类'
  ).id as string;
  const dishResponse = await api('POST', '/api/menu/dishes', {
    name: '记录测试菜',
    category: categoryId,
    ingredients: [{ name: '盐', amount: '少许' }],
    steps: ['拌匀即可']
  });
  assert.equal(dishResponse.status, 201, dishResponse.text);
  const dishId = dishResponse.body.dishes.find(
    (dish: any) => dish.name === '记录测试菜'
  ).id as string;

  const orderResponse = await api(
    'POST',
    '/api/orders',
    { items: [{ id: dishId, qty: 1 }] },
    { cookie: customerA.cookie }
  );
  assert.equal(orderResponse.status, 201, orderResponse.text);
  const order = orderResponse.body.order as Order;
  assert.equal(order.title, '');
  assert.equal(order.rating, null);
  assert.equal(order.review, '');
  assert.deepEqual(order.photos, []);

  let response = await api(
    'PATCH',
    `/api/orders/${order.id}/record`,
    { title: '周末小聚', rating: 5, review: '吃得很开心' },
    { cookie: customerA.cookie }
  );
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.title, '周末小聚');
  assert.equal(response.body.order.rating, 5);
  assert.equal(response.body.order.review, '吃得很开心');

  const customerState = await api('GET', '/api/state', undefined, {
    cookie: customerA.cookie
  });
  assert.equal(customerState.status, 200, customerState.text);
  assert.equal(
    customerState.body.orders.find((item: any) => item.id === order.id).title,
    '周末小聚'
  );
  const adminState = await api('GET', '/api/admin/state');
  assert.equal(adminState.status, 200, adminState.text);
  assert.equal(
    adminState.body.orders.find((item: any) => item.id === order.id).rating,
    5
  );

  assertError(
    await api(
      'PATCH',
      `/api/orders/${order.id}/record`,
      { title: '后厨改名' }
    ),
    403,
    'FORBIDDEN'
  );
  assertError(
    await api(
      'PATCH',
      `/api/orders/${order.id}/record`,
      { title: '别的桌改名' },
      { cookie: customerB.cookie }
    ),
    404,
    'ORDER_NOT_FOUND'
  );
  assertError(
    await api(
      'PATCH',
      `/api/orders/${order.id}/record`,
      { title: 'x'.repeat(31) },
      { cookie: customerA.cookie }
    ),
    400,
    'BAD_ORDER_TITLE'
  );
  assertError(
    await api(
      'PATCH',
      `/api/orders/${order.id}/record`,
      { rating: 0 },
      { cookie: customerA.cookie }
    ),
    400,
    'BAD_ORDER_RATING'
  );
  assertError(
    await api(
      'PATCH',
      `/api/orders/${order.id}/record`,
      { review: 'x'.repeat(301) },
      { cookie: customerA.cookie }
    ),
    400,
    'BAD_ORDER_REVIEW'
  );
  assertError(
    await api(
      'PATCH',
      `/api/orders/${order.id}/record`,
      {},
      { cookie: customerA.cookie }
    ),
    400,
    'BAD_ORDER_RECORD'
  );

  aiMode = 'success';
  aiOrderTitleMode = 'success';
  aiRequests = [];
  response = await api(
    'POST',
    `/api/orders/${order.id}/title-suggestion`,
    undefined,
    { cookie: customerA.cookie }
  );
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.title, '周末番茄牛腩');
  assert.equal(aiRequests.length, 1);
  const titleMessages = aiRequests[0].body.messages as Array<{
    role: string;
    content: string;
  }>;
  assert.match(titleMessages[0].content, /起名助手/);
  assert.match(titleMessages[1].content, /记录测试菜/);
  const stateAfterTitleSuggestion = await api('GET', '/api/state', undefined, {
    cookie: customerA.cookie
  });
  assert.equal(
    stateAfterTitleSuggestion.body.orders.find(
      (item: any) => item.id === order.id
    ).title,
    '周末小聚'
  );

  assertError(
    await api(
      'POST',
      `/api/orders/${order.id}/title-suggestion`,
      undefined
    ),
    403,
    'FORBIDDEN'
  );
  assertError(
    await api(
      'POST',
      `/api/orders/${order.id}/title-suggestion`,
      undefined,
      { cookie: customerB.cookie }
    ),
    404,
    'ORDER_NOT_FOUND'
  );
  aiOrderTitleMode = 'missing_title';
  assertError(
    await api(
      'POST',
      `/api/orders/${order.id}/title-suggestion`,
      undefined,
      { cookie: customerA.cookie }
    ),
    502,
    'AI_BAD_RESPONSE'
  );
  aiOrderTitleMode = 'bad_unicode';
  assertError(
    await api(
      'POST',
      `/api/orders/${order.id}/title-suggestion`,
      undefined,
      { cookie: customerA.cookie }
    ),
    502,
    'AI_BAD_RESPONSE'
  );
  aiOrderTitleMode = 'success';

  const photoData = dataUrl('image/png', PNG_1X1);
  response = await api(
    'POST',
    `/api/orders/${order.id}/photos`,
    { imageData: photoData },
    { cookie: customerA.cookie }
  );
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.photos.length, 1);
  const firstPhoto = response.body.order.photos[0] as { id: string; url: string };
  assert.match(firstPhoto.url, /^\/api\/orders\/.+\/photos\/photo_/);

  const getPhoto = (cookie: string | null) =>
    fetch(`${baseUrl}${firstPhoto.url}`, {
      headers: cookie ? { Cookie: cookie } : {}
    });
  let photoResponse = await getPhoto(customerA.cookie);
  assert.equal(photoResponse.status, 200);
  assert.equal(photoResponse.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await photoResponse.arrayBuffer()), PNG_1X1);
  photoResponse = await getPhoto(null);
  assert.equal(photoResponse.status, 401);
  photoResponse = await getPhoto(customerB.cookie);
  assert.equal(photoResponse.status, 404);
  photoResponse = await getPhoto(adminCookie);
  assert.equal(photoResponse.status, 200);

  assertError(
    await api(
      'POST',
      `/api/orders/${order.id}/photos`,
      { imageData: 'not-an-image' },
      { cookie: customerA.cookie }
    ),
    400,
    'BAD_IMAGE_DATA'
  );

  for (let index = 0; index < 5; index += 1) {
    response = await api(
      'POST',
      `/api/orders/${order.id}/photos`,
      { imageData: photoData },
      { cookie: customerA.cookie }
    );
    assert.equal(response.status, 200, response.text);
  }
  assert.equal(response.body.order.photos.length, 6);
  assertError(
    await api(
      'POST',
      `/api/orders/${order.id}/photos`,
      { imageData: photoData },
      { cookie: customerA.cookie }
    ),
    409,
    'PHOTO_LIMIT'
  );

  response = await api(
    'DELETE',
    `/api/orders/${order.id}/photos/${firstPhoto.id}`,
    undefined,
    { cookie: customerA.cookie }
  );
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.photos.length, 5);
  photoResponse = await getPhoto(customerA.cookie);
  assert.equal(photoResponse.status, 404);
  assert.equal(
    (await fs.readdir(path.join(uploadDir, 'orders'))).length,
    5
  );

  assertError(
    await api(
      'DELETE',
      `/api/orders/${order.id}/photos/${response.body.order.photos[0].id}`,
      undefined
    ),
    403,
    'FORBIDDEN'
  );
  assertError(
    await api(
      'DELETE',
      `/api/orders/${order.id}/photos/${response.body.order.photos[0].id}`,
      undefined,
      { cookie: customerB.cookie }
    ),
    404,
    'ORDER_NOT_FOUND'
  );

  response = await api(
    'PATCH',
    `/api/orders/${order.id}`,
    { action: 'cancel' },
    { cookie: customerA.cookie }
  );
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.order.status, 'cancelled');

  assertError(
    await api(
      'PATCH',
      `/api/orders/${order.id}/record`,
      { title: '取消后再写' },
      { cookie: customerA.cookie }
    ),
    409,
    'ORDER_CANCELLED'
  );
  assertError(
    await api(
      'POST',
      `/api/orders/${order.id}/photos`,
      { imageData: photoData },
      { cookie: customerA.cookie }
    ),
    409,
    'ORDER_CANCELLED'
  );
  assertError(
    await api(
      'POST',
      `/api/orders/${order.id}/title-suggestion`,
      undefined,
      { cookie: customerA.cookie }
    ),
    409,
    'ORDER_CANCELLED'
  );

  response = await api('DELETE', '/api/orders/history');
  assert.equal(response.status, 200, response.text);
  assert.equal(
    (await fs.readdir(path.join(uploadDir, 'orders'))).length,
    0
  );
});

test('菜谱链接分享：生成草稿、后厨审核上架/退回、隔离与权限', { timeout: 60000 }, async () => {
  const tableName = `菜谱分享测试桌-${Date.now().toString(36)}`;
  const tableResponse = await api('POST', '/api/access/tables', {
    name: tableName.slice(0, 20),
    emoji: '🥘'
  });
  assert.equal(tableResponse.status, 201, tableResponse.text);
  const tableId = tableResponse.body.table.id as string;
  const codeResponse = await api('POST', '/api/access/codes', {
    tableId,
    kind: 'long',
    label: '分享测试码'
  });
  assert.equal(codeResponse.status, 201, codeResponse.text);
  const code = codeResponse.body.code.code as string;
  const redeem = await api(
    'POST',
    '/api/auth/redeem',
    { tableId, code },
    { cookie: null }
  );
  assert.equal(redeem.status, 200, redeem.text);
  const memberCookie = cookieValue(redeem.headers, 'xlc_order');

  const fixturePage = async (url: string): Promise<FetchedRecipePage> => ({
    finalUrl: url,
    site: '小红书',
    title: '番茄炒蛋',
    description: '酸甜开胃的家常菜',
    structuredRecipe: '菜名：番茄炒蛋\n食材：\n- 番茄 2 个\n- 鸡蛋 3 个',
    bodyText: '番茄切块，鸡蛋打散，先炒鸡蛋再炒番茄。',
    thinContent: false
  });

  aiRecipeImportMode = 'success';
  recipeFetchOverride = fixturePage;

  const source =
    '【番茄炒蛋】 https://www.xiaohongshu.com/explore/test-recipe 复制打开小红书';
  const created = await api(
    'POST',
    '/api/recipe-submissions',
    { source, note: '少油一点' },
    { cookie: memberCookie }
  );
  assert.equal(created.status, 201, created.text);
  const first = created.body.submission;
  assert.equal(first.status, 'pending_review');
  assert.equal(first.name, '番茄炒蛋');
  assert.equal(first.sourceSite, '小红书');
  assert.equal(first.importWarning, '');
  assert.equal(first.userNote, '少油一点');
  assert.equal(first.ingredients.length, 3);
  assert.equal(first.steps.length, 3);
  assert.ok(first.category);
  assert.equal('steps' in created.body.submission, true);

  const menuBefore = await api('GET', '/api/menu', undefined, { cookie: memberCookie });
  assert.equal(menuBefore.status, 200, menuBefore.text);

  // 未审核的草稿不能出现在点餐菜单里。
  assert.ok(
    !menuBefore.body.dishes.some((dish: any) => dish.name === '番茄炒蛋'),
    '待审核草稿不应进入菜单'
  );

  const userList = await api('GET', '/api/recipe-submissions', undefined, {
    cookie: memberCookie
  });
  assert.equal(userList.status, 200, userList.text);
  assert.ok(userList.body.submissions.some((item: any) => item.id === first.id));
  assert.ok(userList.body.submissions.every((item: any) => item.tableId === tableId));

  const adminList = await api('GET', '/api/admin/recipe-submissions');
  assert.equal(adminList.status, 200, adminList.text);
  assert.ok(adminList.body.submissions.some((item: any) => item.id === first.id));

  // 匿名、点餐会话与只有管理会话的调用方走各自的权限边界。
  assertError(
    await api('POST', '/api/recipe-submissions', { source }, { cookie: null }),
    401,
    'AUTH_REQUIRED'
  );
  assertError(
    await api('GET', '/api/admin/recipe-submissions', undefined, {
      cookie: memberCookie
    }),
    401,
    'ADMIN_AUTH_REQUIRED'
  );
  assertError(
    await api(
      'POST',
      '/api/recipe-submissions',
      { source },
      { cookie: adminCookie }
    ),
    403,
    'FORBIDDEN'
  );

  // 网页读取失败但分享文字/补充说明可用时，仍能生成带提示的草稿。
  recipeFetchOverride = async () => {
    throw httpError(422, '这个链接需要登录或暂时不允许自动读取。', 'SOURCE_BLOCKED');
  };
  const fallback = await api(
    'POST',
    '/api/recipe-submissions',
    {
      source: '【土豆炖牛肉】 https://www.xiaohongshu.com/explore/blocked',
      note: '家人爱吃'
    },
    { cookie: memberCookie }
  );
  assert.equal(fallback.status, 201, fallback.text);
  assert.match(fallback.body.submission.importWarning, /链接正文没有读取成功/);
  assert.equal(fallback.body.submission.sourceTitle, '土豆炖牛肉');
  recipeFetchOverride = fixturePage;

  // 完全没有可整理的标题/文字时，明确失败并提示补充分享文字。
  recipeFetchOverride = async () => {
    throw httpError(422, '这个链接需要登录或暂时不允许自动读取。', 'SOURCE_BLOCKED');
  };
  assertError(
    await api(
      'POST',
      '/api/recipe-submissions',
      { source: 'https://www.xiaohongshu.com/explore/unreadable' },
      { cookie: memberCookie }
    ),
    422,
    'SOURCE_UNREADABLE'
  );
  recipeFetchOverride = fixturePage;

  const rejectTarget = await api(
    'POST',
    '/api/recipe-submissions',
    { source: '【退回测试】 https://www.xiaohongshu.com/explore/reject-me' },
    { cookie: memberCookie }
  );
  assert.equal(rejectTarget.status, 201, rejectTarget.text);
  const rejectTargetId = rejectTarget.body.submission.id as string;
  const rejected = await api(
    'POST',
    `/api/admin/recipe-submissions/${rejectTargetId}/reject`,
    { note: '食材太少，先不上了' }
  );
  assert.equal(rejected.status, 200, rejected.text);
  assert.equal(rejected.body.submission.status, 'rejected');
  assert.equal(rejected.body.submission.reviewNote, '食材太少，先不上了');
  assertError(
    await api(
      'POST',
      `/api/admin/recipe-submissions/${rejectTargetId}/reject`,
      { note: '重复退回' }
    ),
    409,
    'RECIPE_SUBMISSION_REVIEWED'
  );

  const rejectedSubmission = rejected.body.submission;
  assertError(
    await api('POST', '/api/menu/dishes', {
      name: rejectedSubmission.name,
      category: rejectedSubmission.category,
      recipeSubmissionId: rejectedSubmission.id
    }),
    409,
    'RECIPE_SUBMISSION_REVIEWED'
  );

  const publish = await api('POST', '/api/menu/dishes', {
    name: first.name,
    emoji: first.emoji,
    category: first.category,
    description: first.description,
    tag: first.tag,
    minutes: first.minutes,
    difficulty: first.difficulty,
    colors: first.colors,
    ingredients: first.ingredients,
    calories: first.calories,
    steps: first.steps,
    recipeSubmissionId: first.id
  });
  assert.equal(publish.status, 201, publish.text);
  const createdDish = publish.body.dishes.find(
    (dish: any) =>
      dish.name === first.name &&
      dish.category === first.category &&
      Array.isArray(dish.ingredients) &&
      dish.ingredients.length === 3
  );
  assert.ok(createdDish, '上架后应能在菜单里找到新菜品');
  assert.ok(!('steps' in createdDish));

  const menuAfter = await api('GET', '/api/menu', undefined, { cookie: memberCookie });
  assert.equal(menuAfter.status, 200, menuAfter.text);
  assert.ok(menuAfter.body.dishes.some((dish: any) => dish.id === createdDish.id));

  const adminAfter = await api('GET', '/api/admin/recipe-submissions');
  assert.equal(adminAfter.status, 200, adminAfter.text);
  const publishedSubmission = adminAfter.body.submissions.find(
    (item: any) => item.id === first.id
  );
  assert.equal(publishedSubmission.status, 'published');
  assert.equal(publishedSubmission.publishedDishId, createdDish.id);
  assert.ok(publishedSubmission.reviewedAt);

  const userAfter = await api('GET', '/api/recipe-submissions', undefined, {
    cookie: memberCookie
  });
  assert.equal(userAfter.status, 200, userAfter.text);
  assert.equal(
    userAfter.body.submissions.find((item: any) => item.id === first.id).status,
    'published'
  );
  assert.equal(
    userAfter.body.submissions.find((item: any) => item.id === rejectTargetId).status,
    'rejected'
  );

  const kitchenDish = await api('GET', `/api/menu/dishes/${createdDish.id}`);
  assert.equal(kitchenDish.status, 200, kitchenDish.text);
  assert.deepEqual(kitchenDish.body.dish.steps, first.steps);

  // 同一份分享只能上架一次。
  assertError(
    await api('POST', '/api/menu/dishes', {
      name: first.name,
      category: first.category,
      recipeSubmissionId: first.id
    }),
    409,
    'RECIPE_SUBMISSION_REVIEWED'
  );

  recipeFetchOverride = null;
  aiRecipeImportMode = 'success';
});

test('成员账号：个人专属码、按地方的后厨身份、订单下单人与停用/重置/删除', async () => {
  const menuResponse = await api('GET', '/api/menu');
  assert.equal(menuResponse.status, 200, menuResponse.text);
  const dishId = menuResponse.body.dishes[0].id as string;

  const tableOneResponse = await api('POST', '/api/access/tables', {
    name: '成员测试桌一',
    emoji: '🧪'
  });
  assert.equal(tableOneResponse.status, 201, tableOneResponse.text);
  const tableOne = tableOneResponse.body.table.id as string;

  const tableTwoResponse = await api('POST', '/api/access/tables', {
    name: '成员测试桌二',
    emoji: '🧪'
  });
  assert.equal(tableTwoResponse.status, 201, tableTwoResponse.text);
  const tableTwo = tableTwoResponse.body.table.id as string;

  const managerResponse = await api('POST', '/api/admin/members', {
    name: '成员测试主理人',
    isAdmin: true,
    places: [{ tableId: tableOne, isChef: true }]
  });
  assert.equal(managerResponse.status, 201, managerResponse.text);
  const manager = managerResponse.body.member;
  assert.match(manager.code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
  assert.equal(manager.isAdmin, true);
  assert.equal(manager.places[0].tableId, tableOne);
  assert.equal(manager.places[0].isChef, true);

  const memberResponse = await api('POST', '/api/admin/members', {
    name: '成员测试顾客',
    isAdmin: false,
    places: [{ tableId: tableOne, isChef: false }]
  });
  assert.equal(memberResponse.status, 201, memberResponse.text);
  const member = memberResponse.body.member;
  assert.equal(member.isAdmin, false);
  assert.equal(member.places[0].isChef, false);

  assertError(
    await api('POST', '/api/admin/members', {
      name: '成员测试顾客',
      places: [{ tableId: tableOne, isChef: false }]
    }),
    409,
    'MEMBER_NAME_EXISTS'
  );
  assertError(
    await api('POST', '/api/admin/members', {
      name: '没有地方的成员',
      places: []
    }),
    400,
    'BAD_MEMBER_PLACES'
  );

  // 个人专属码进入：必须先加入所选的这个地方。
  const memberLogin = await api(
    'POST',
    '/api/auth/redeem',
    { tableId: tableOne, code: member.code },
    { cookie: null }
  );
  assert.equal(memberLogin.status, 200, memberLogin.text);
  const memberCookie = cookieValue(memberLogin.headers, 'xlc_order');
  assert.ok(memberCookie.startsWith('xlc_order='));
  assert.equal(memberLogin.body.order.codeKind, 'personal');
  assert.equal(memberLogin.body.order.codeId, null);
  assert.equal(memberLogin.body.order.userId, member.id);
  assert.equal(memberLogin.body.order.userName, '成员测试顾客');
  assert.equal(memberLogin.body.order.role, 'member');
  assert.equal(memberLogin.body.order.isChef, false);

  const memberSession = await api('GET', '/api/auth/session', undefined, {
    cookie: memberCookie
  });
  assert.equal(memberSession.status, 200, memberSession.text);
  assert.equal(memberSession.body.order.isAdmin, false);
  assert.equal(memberSession.body.order.kitchenAccess, false);
  assert.equal(memberSession.body.kitchen.allowed, false);
  assert.deepEqual(memberSession.body.kitchen.places, []);

  const memberOrder = await api(
    'POST',
    '/api/orders',
    { items: [{ id: dishId, qty: 1 }] },
    { cookie: memberCookie }
  );
  assert.equal(memberOrder.status, 201, memberOrder.text);
  const memberOrderId = memberOrder.body.order.id as string;
  assert.equal(memberOrder.body.order.orderedByName, '成员测试顾客');
  assert.equal(memberOrder.body.order.orderedByUserId, member.id);
  assert.ok(
    memberOrder.body.orders.every((order: any) => order.tableId === tableOne),
    '点餐方只能看到当前地方的订单'
  );

  // 普通顾客还不能进后厨。
  assertError(
    await api('GET', '/api/admin/state', undefined, { cookie: memberCookie }),
    401,
    'ADMIN_AUTH_REQUIRED'
  );
  assertError(
    await api('GET', '/api/admin/members', undefined, { cookie: memberCookie }),
    401,
    'ADMIN_AUTH_REQUIRED'
  );

  // 主理人用个人专属码进入后，同一套入口就能管理成员和查看所有地方。
  const managerLogin = await api(
    'POST',
    '/api/auth/redeem',
    { tableId: tableOne, code: manager.code },
    { cookie: null }
  );
  assert.equal(managerLogin.status, 200, managerLogin.text);
  const managerCookie = cookieValue(managerLogin.headers, 'xlc_order');
  assert.ok(managerCookie.startsWith('xlc_order='));
  assert.equal(managerLogin.body.order.isAdmin, true);
  assert.equal(managerLogin.body.order.kitchenAccess, true);

  const managerSession = await api('GET', '/api/auth/session', undefined, {
    cookie: managerCookie
  });
  assert.equal(managerSession.status, 200, managerSession.text);
  assert.equal(managerSession.body.kitchen.allowed, true);
  assert.equal(managerSession.body.kitchen.isAdmin, true);

  const memberList = await api('GET', '/api/admin/members', undefined, {
    cookie: managerCookie
  });
  assert.equal(memberList.status, 200, memberList.text);
  assert.ok(
    memberList.body.members.some((item: any) => item.id === member.id),
    '主理人应能看到成员列表'
  );
  const accessOverview = await api('GET', '/api/access/overview', undefined, {
    cookie: managerCookie
  });
  assert.equal(accessOverview.status, 200, accessOverview.text);

  // 另一个地方产生一张订单，用来验证后厨只处理自己负责的地方。
  const otherOrder = await api('POST', '/api/orders', {
    items: [{ id: dishId, qty: 1 }],
    tableId: tableTwo
  });
  assert.equal(otherOrder.status, 201, otherOrder.text);
  const otherOrderId = otherOrder.body.order.id as string;

  // 把顾客升级为“桌一大厨、桌二顾客”：地方身份可以不同。
  const promote = await api(
    'PATCH',
    `/api/admin/members/${member.id}`,
    {
      places: [
        { tableId: tableOne, isChef: true },
        { tableId: tableTwo, isChef: false }
      ]
    },
    { cookie: managerCookie }
  );
  assert.equal(promote.status, 200, promote.text);

  const chefSession = await api('GET', '/api/auth/session', undefined, {
    cookie: memberCookie
  });
  assert.equal(chefSession.status, 200, chefSession.text);
  assert.equal(chefSession.body.order.isChef, true);
  assert.equal(chefSession.body.order.kitchenAccess, true);
  assert.equal(chefSession.body.kitchen.allowed, true);
  assert.equal(chefSession.body.kitchen.isAdmin, false);
  assert.deepEqual(
    chefSession.body.kitchen.places.map((place: any) => place.id),
    [tableOne]
  );

  const chefState = await api('GET', '/api/admin/state', undefined, {
    cookie: memberCookie
  });
  assert.equal(chefState.status, 200, chefState.text);
  assert.ok(
    chefState.body.orders.some((order: any) => order.id === memberOrderId),
    '后厨应看到自己负责地方的订单'
  );
  assert.ok(
    chefState.body.orders.every((order: any) => order.tableId === tableOne),
    '后厨不应看到其他地方的订单'
  );

  const chefDish = await api('GET', `/api/menu/dishes/${dishId}`, undefined, {
    cookie: memberCookie
  });
  assert.equal(chefDish.status, 200, chefDish.text);
  assert.ok(Array.isArray(chefDish.body.dish.steps));

  assertError(
    await api(
      'PATCH',
      `/api/admin/orders/${otherOrderId}`,
      { action: 'accept' },
      { cookie: memberCookie }
    ),
    404,
    'ORDER_NOT_FOUND'
  );
  const chefAccept = await api(
    'PATCH',
    `/api/admin/orders/${memberOrderId}`,
    { action: 'accept' },
    { cookie: memberCookie }
  );
  assert.equal(chefAccept.status, 200, chefAccept.text);
  assert.equal(chefAccept.body.order.status, 'accepted');

  // 同一个账号在桌二只是顾客：会话里不是大厨，但账号在公司其他后厨仍有权限。
  const tableTwoLogin = await api(
    'POST',
    '/api/auth/redeem',
    { tableId: tableTwo, code: member.code },
    { cookie: null }
  );
  assert.equal(tableTwoLogin.status, 200, tableTwoLogin.text);
  const tableTwoCookie = cookieValue(tableTwoLogin.headers, 'xlc_order');
  assert.equal(tableTwoLogin.body.order.isChef, false);
  assert.equal(tableTwoLogin.body.order.kitchenAccess, true);

  const tableTwoSession = await api('GET', '/api/auth/session', undefined, {
    cookie: tableTwoCookie
  });
  assert.equal(tableTwoSession.body.order.isChef, false);
  assert.deepEqual(
    tableTwoSession.body.kitchen.places.map((place: any) => place.id),
    [tableOne]
  );

  // 后厨小票上的用餐照片由同一个登录态读取：主理人能看所有地方，
  // 只在桌一当大厨的人不能看桌二的照片。
  const photoUpload = await api(
    'POST',
    `/api/orders/${otherOrderId}/photos`,
    { imageData: dataUrl('image/png', PNG_1X1) },
    { cookie: tableTwoCookie }
  );
  assert.equal(photoUpload.status, 200, photoUpload.text);
  const otherPhotoUrl = photoUpload.body.order.photos[0].url as string;
  const managerPhoto = await fetch(`${baseUrl}${otherPhotoUrl}`, {
    headers: { Cookie: managerCookie }
  });
  assert.equal(managerPhoto.status, 200);
  assert.equal(managerPhoto.headers.get('content-type'), 'image/png');
  const chefOtherPhoto = await fetch(`${baseUrl}${otherPhotoUrl}`, {
    headers: { Cookie: memberCookie }
  });
  assert.equal(chefOtherPhoto.status, 404);

  // 把桌二从成员的地方里移除：那里的登录状态立刻失效。
  const removeMembership = await api(
    'PATCH',
    `/api/admin/members/${member.id}`,
    { places: [{ tableId: tableOne, isChef: true }] },
    { cookie: managerCookie }
  );
  assert.equal(removeMembership.status, 200, removeMembership.text);
  const removedSession = await api('GET', '/api/auth/session', undefined, {
    cookie: tableTwoCookie
  });
  assert.equal(removedSession.body.order, null);
  assertError(
    await api('GET', '/api/state', undefined, { cookie: tableTwoCookie }),
    401,
    'AUTH_REQUIRED'
  );

  // 没有加入的地方不能进。
  assertError(
    await api(
      'POST',
      '/api/auth/redeem',
      { tableId: 'home', code: member.code },
      { cookie: null }
    ),
    403,
    'NOT_A_MEMBER'
  );

  // 停用：旧会话立即失效，专属码也不能再进入。
  const disable = await api(
    'PATCH',
    `/api/admin/members/${member.id}`,
    { disabled: true },
    { cookie: managerCookie }
  );
  assert.equal(disable.status, 200, disable.text);
  assert.equal(disable.body.member.disabled, true);
  assertError(
    await api('GET', '/api/state', undefined, { cookie: memberCookie }),
    401,
    'AUTH_REQUIRED'
  );
  assertError(
    await api(
      'POST',
      '/api/auth/redeem',
      { tableId: tableOne, code: member.code },
      { cookie: null }
    ),
    401,
    'INVALID_ACCESS_CODE'
  );

  // 启用后恢复进入，重置专属码后旧码和旧会话都失效。
  const enable = await api(
    'PATCH',
    `/api/admin/members/${member.id}`,
    { disabled: false },
    { cookie: managerCookie }
  );
  assert.equal(enable.status, 200, enable.text);
  const reLogin = await api(
    'POST',
    '/api/auth/redeem',
    { tableId: tableOne, code: member.code },
    { cookie: null }
  );
  assert.equal(reLogin.status, 200, reLogin.text);
  const reLoginCookie = cookieValue(reLogin.headers, 'xlc_order');

  const reset = await api(
    'POST',
    `/api/admin/members/${member.id}/reset-code`,
    undefined,
    { cookie: managerCookie }
  );
  assert.equal(reset.status, 200, reset.text);
  assert.notEqual(reset.body.member.code, member.code);
  assertError(
    await api('GET', '/api/state', undefined, { cookie: reLoginCookie }),
    401,
    'AUTH_REQUIRED'
  );
  assertError(
    await api(
      'POST',
      '/api/auth/redeem',
      { tableId: tableOne, code: member.code },
      { cookie: null }
    ),
    401,
    'INVALID_ACCESS_CODE'
  );
  const newCodeLogin = await api(
    'POST',
    '/api/auth/redeem',
    { tableId: tableOne, code: reset.body.member.code },
    { cookie: null }
  );
  assert.equal(newCodeLogin.status, 200, newCodeLogin.text);

  // 删除成员后，不能再登录；历史订单仍保留当时的下单人名字。
  const remove = await api(
    'DELETE',
    `/api/admin/members/${member.id}`,
    undefined,
    { cookie: managerCookie }
  );
  assert.equal(remove.status, 200, remove.text);
  assertError(
    await api(
      'POST',
      '/api/auth/redeem',
      { tableId: tableOne, code: reset.body.member.code },
      { cookie: null }
    ),
    401,
    'INVALID_ACCESS_CODE'
  );

  const adminStateAfterDelete = await api('GET', '/api/admin/state');
  assert.equal(adminStateAfterDelete.status, 200, adminStateAfterDelete.text);
  const preserved = adminStateAfterDelete.body.orders.find(
    (order: any) => order.id === memberOrderId
  );
  assert.ok(preserved, '历史订单应保留');
  assert.equal(preserved.orderedByName, '成员测试顾客');
  assert.equal(preserved.orderedByUserId, undefined);

  const managerAfter = await api('GET', '/api/auth/session', undefined, {
    cookie: managerCookie
  });
  assert.equal(managerAfter.status, 200, managerAfter.text);
  assert.equal(managerAfter.body.order.userName, '成员测试主理人');
  assert.equal(managerAfter.body.kitchen.allowed, true);
});
