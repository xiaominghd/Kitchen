'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const notifications = require('./notify');
const { createMenuStore } = require('./menu-store');

const PORT_START = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const AUTO_OPEN = !process.argv.includes('--no-open') && process.env.NO_OPEN !== '1';

const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'orders.json');
const MENU_SEED_FILE = path.join(PUBLIC_DIR, 'menu.json');

const ACTIVE_STATUSES = new Set(['pending', 'accepted', 'cooking']);
const ALL_STATUSES = new Set(['pending', 'accepted', 'cooking', 'done', 'cancelled']);
const SERVE_OPTIONS = new Set([0, 30, 60, 90, 120]);
const TRANSITIONS = {
  accept: { from: ['pending'], to: 'accepted', stamp: 'acceptedAt' },
  start: { from: ['accepted'], to: 'cooking', stamp: 'cookingAt' },
  finish: { from: ['cooking'], to: 'done', stamp: 'doneAt' },
  cancel: { from: ['pending', 'accepted'], to: 'cancelled', stamp: 'cancelledAt' }
};

const menuStore = createMenuStore({
  dataDir: DATA_DIR,
  seedFile: MENU_SEED_FILE
});

let state = loadState();
const sseClients = new Set();

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function httpError(status, message, code = '') {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function nowIso() {
  return new Date().toISOString();
}

function freshState() {
  return { version: 1, nextNumber: 1001, orders: [] };
}

function sortedOrders() {
  return [...state.orders].sort((a, b) => {
    const delta = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    return delta !== 0 ? delta : (b.number || 0) - (a.number || 0);
  });
}

function normalizeStoredOrders(orders) {
  if (!Array.isArray(orders)) return [];
  return orders
    .map((order) => {
      if (!order || typeof order.id !== 'string' || !Number.isFinite(order.number)) return null;
      if (!ALL_STATUSES.has(order.status) || !Array.isArray(order.items)) return null;
      const items = order.items
        .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string')
        .map((item) => ({
          id: item.id,
          name: item.name,
          emoji: typeof item.emoji === 'string' ? item.emoji : '🍽️',
          minutes: Number.isFinite(item.minutes) ? item.minutes : 10,
          qty: Math.min(9, Math.max(1, Number(item.qty) || 1))
        }));
      if (!items.length) return null;
      return {
        ...order,
        items,
        note: typeof order.note === 'string' ? order.note : '',
        serveAfterMinutes: SERVE_OPTIONS.has(order.serveAfterMinutes) ? order.serveAfterMinutes : 0
      };
    })
    .filter(Boolean);
}

function loadState() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    const initial = freshState();
    writeState(initial);
    return initial;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const orders = normalizeStoredOrders(raw.orders);
    const highestNumber = orders.reduce((max, order) => Math.max(max, order.number), 1000);
    const nextNumber = Number.isInteger(raw.nextNumber)
      ? Math.max(raw.nextNumber, highestNumber + 1)
      : highestNumber + 1;
    return { version: 1, nextNumber, orders };
  } catch (error) {
    const backup = `${DATA_FILE}.broken-${Date.now()}`;
    try {
      fs.copyFileSync(DATA_FILE, backup);
    } catch {
      // 备份失败也不影响启动，下面会使用空数据。
    }
    console.error(`[数据] orders.json 读取失败，已备份为 ${path.basename(backup)}，使用空数据启动。`);
    const initial = freshState();
    writeState(initial);
    return initial;
  }
}

function writeState(nextState = state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const serialized = `${JSON.stringify(nextState, null, 2)}\n`;
  const tempFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tempFile, serialized, 'utf8');
  try {
    fs.renameSync(tempFile, DATA_FILE);
  } catch {
    // Windows 上个别杀毒软件会短暂占用目标文件，兜底为直接覆盖。
    fs.writeFileSync(DATA_FILE, serialized, 'utf8');
    try {
      fs.unlinkSync(tempFile);
    } catch {
      // 忽略清理失败。
    }
  }
}

function trimHistory(limit = 400) {
  const history = state.orders.filter((order) => !ACTIVE_STATUSES.has(order.status));
  if (history.length <= limit) return;
  history.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const keep = new Set(history.slice(0, limit).map((order) => order.id));
  state.orders = state.orders.filter(
    (order) => ACTIVE_STATUSES.has(order.status) || keep.has(order.id)
  );
}

function commitChange() {
  trimHistory();
  writeState();
  broadcastOrders();
}

// ---------------------------------------------------------------------------
// Order rules
// ---------------------------------------------------------------------------

function resolveItems(input) {
  if (!Array.isArray(input) || input.length === 0) {
    throw httpError(400, '至少要点一道菜。', 'EMPTY_ORDER');
  }
  if (input.length > 20) {
    throw httpError(400, '一次最多点 20 道菜。', 'TOO_MANY_ITEMS');
  }

  const merged = new Map();
  for (const raw of input) {
    if (!raw || typeof raw.id !== 'string') {
      throw httpError(400, '菜品信息不完整。', 'BAD_ITEM');
    }
    const dish = menuStore.getDish(raw.id);
    if (!dish) {
      throw httpError(400, `菜单里没有这道菜：${raw.id}`, 'UNKNOWN_DISH');
    }
    const qty = Number(raw.qty);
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

function cleanNote(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw httpError(400, '备注格式不正确。', 'BAD_NOTE');
  }
  const note = value.replace(/\r\n/g, '\n').trim();
  if (note.length > 200) {
    throw httpError(400, '给大厨的话最多 200 个字。', 'NOTE_TOO_LONG');
  }
  return note;
}

function normalizeServeAfter(value) {
  if (value === undefined || value === null) return 0;
  const minutes = Number(value);
  if (!SERVE_OPTIONS.has(minutes)) {
    throw httpError(400, '开饭时间选项不正确。', 'BAD_SERVE_TIME');
  }
  return minutes;
}

function findOrder(orderId) {
  return state.orders.find((order) => order.id === orderId);
}

function getActiveOrder() {
  return state.orders.find((order) => ACTIVE_STATUSES.has(order.status));
}

function createOrder(body) {
  const items = resolveItems(body.items);
  const note = cleanNote(body.note);
  const serveAfterMinutes = normalizeServeAfter(body.serveAfterMinutes);

  if (getActiveOrder()) {
    throw httpError(
      409,
      '已经有一单在进行中，可以加到那一单里。',
      'ACTIVE_ORDER_EXISTS'
    );
  }

  const timestamp = nowIso();
  const order = {
    id: `ord_${crypto.randomUUID()}`,
    number: state.nextNumber,
    items,
    note,
    serveAfterMinutes,
    status: 'pending',
    createdAt: timestamp,
    updatedAt: timestamp
  };
  state.nextNumber += 1;
  state.orders.push(order);
  commitChange();
  notifications.orderCreated(order);
  return order;
}

function addItemsToOrder(orderId, body) {
  const order = findOrder(orderId);
  if (!order) throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');
  if (!ACTIVE_STATUSES.has(order.status)) {
    throw httpError(409, '这一单已经结束了，重新下一单吧。', 'ORDER_NOT_ACTIVE');
  }

  const incoming = resolveItems(body.items);
  for (const item of incoming) {
    const existing = order.items.find((line) => line.id === item.id);
    if (existing) {
      if (existing.qty + item.qty > 9) {
        throw httpError(400, `${item.name} 最多点 9 份。`, 'TOO_MANY_OF_ONE');
      }
      existing.qty += item.qty;
    } else {
      order.items.push(item);
    }
  }
  if (order.items.length > 20) {
    throw httpError(400, '一单最多 20 道菜。', 'TOO_MANY_ITEMS');
  }

  order.lastAddedAt = nowIso();
  order.updatedAt = order.lastAddedAt;
  commitChange();
  notifications.itemsAdded(order, incoming);
  return order;
}

function updateOrder(orderId, body) {
  const order = findOrder(orderId);
  if (!order) throw httpError(404, '没有找到这一单。', 'ORDER_NOT_FOUND');

  const action = body.action;
  if (typeof action !== 'string') {
    throw httpError(400, '缺少订单操作。', 'BAD_ACTION');
  }

  if (action === 'cancel') {
    const transition = TRANSITIONS.cancel;
    if (!transition.from.includes(order.status)) {
      throw httpError(409, '这一单已经在做了，取消不了啦。', 'INVALID_TRANSITION');
    }
    order.status = 'cancelled';
    order.cancelledAt = nowIso();
    order.updatedAt = order.cancelledAt;
    if (body.by === 'chef' || body.by === 'customer') {
      order.cancelledBy = body.by;
    }
    const reason = cleanNote(body.reason);
    if (reason) order.cancelReason = reason;
    commitChange();
    notifications.orderCancelled(order, body.by === 'chef' ? 'chef' : 'customer');
    return order;
  }

  const transition = TRANSITIONS[action];
  if (!transition) {
    throw httpError(400, '不认识的订单操作。', 'BAD_ACTION');
  }
  if (!transition.from.includes(order.status)) {
    throw httpError(409, '订单状态已经变了，请刷新后再试。', 'INVALID_TRANSITION');
  }

  const timestamp = nowIso();
  order.status = transition.to;
  order[transition.stamp] = timestamp;
  order.updatedAt = timestamp;
  commitChange();

  if (action === 'accept') {
    notifications.orderAccepted(order);
  } else if (action === 'start') {
    notifications.orderStarted(order);
  } else if (action === 'finish') {
    notifications.orderFinished(order);
  }

  return order;
}

function clearHistory() {
  state.orders = state.orders.filter((order) => ACTIVE_STATUSES.has(order.status));
  commitChange();
  return sortedOrders();
}

// ---------------------------------------------------------------------------
// Realtime sync
// ---------------------------------------------------------------------------

function sendSse(res, eventName, payload) {
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  } catch {
    sseClients.delete(res);
  }
}

function ordersPayload() {
  return { orders: sortedOrders(), serverTime: nowIso() };
}

function menuPayload(menuSnapshot = menuStore.getMenu()) {
  return {
    categories: menuSnapshot.categories,
    dishes: menuSnapshot.dishes,
    serverTime: nowIso()
  };
}

function broadcastOrders() {
  const payload = ordersPayload();
  for (const client of sseClients) {
    sendSse(client, 'orders', payload);
  }
}

function broadcastMenu(menuSnapshot) {
  const payload = menuPayload(menuSnapshot);
  for (const client of sseClients) {
    sendSse(client, 'menu', payload);
  }
}

function openSse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff'
  });
  res.write('retry: 2000\n\n');
  sseClients.add(res);
  sendSse(res, 'orders', ordersPayload());
  sendSse(res, 'menu', menuPayload());

  const heartbeat = setInterval(() => {
    try {
      res.write(': keep-alive\n\n');
    } catch {
      // 连接断开后由 close 事件清理。
    }
  }, 25000);

  const cleanup = () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  };
  req.on('close', cleanup);
  req.on('error', cleanup);
}

// ---------------------------------------------------------------------------
// HTTP plumbing
// ---------------------------------------------------------------------------

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100 * 1024) {
      throw httpError(413, '请求内容太大了。', 'BODY_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw httpError(400, '请求格式不正确。', 'BAD_JSON');
  }
}

function pathParts(pathname) {
  return pathname.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
}

async function handleApi(req, res, url) {
  const method = req.method;
  const pathname = url.pathname;
  const parts = pathParts(pathname);

  if (method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, serverTime: nowIso() });
    return;
  }

  if (method === 'GET' && pathname === '/api/state') {
    sendJson(res, 200, { ok: true, orders: sortedOrders(), serverTime: nowIso() });
    return;
  }

  if (method === 'GET' && pathname === '/api/menu') {
    const snapshot = menuStore.getMenu();
    sendJson(res, 200, { ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
    return;
  }

  if (parts[0] === 'api' && parts[1] === 'menu' && parts[2] === 'dishes') {
    if (method === 'POST' && parts.length === 3) {
      const body = await readJson(req);
      const snapshot = menuStore.createDish(body);
      broadcastMenu(snapshot);
      sendJson(res, 201, { ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
      return;
    }
    if (method === 'PATCH' && parts.length === 4) {
      const body = await readJson(req);
      const snapshot = menuStore.updateDish(parts[3], body);
      broadcastMenu(snapshot);
      sendJson(res, 200, { ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
      return;
    }
    if (method === 'DELETE' && parts.length === 4) {
      const snapshot = menuStore.deleteDish(parts[3]);
      broadcastMenu(snapshot);
      sendJson(res, 200, { ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
      return;
    }
  }

  if (parts[0] === 'api' && parts[1] === 'menu' && parts[2] === 'categories') {
    if (method === 'POST' && parts.length === 3) {
      const body = await readJson(req);
      const snapshot = menuStore.createCategory(body);
      broadcastMenu(snapshot);
      sendJson(res, 201, { ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
      return;
    }
    if (method === 'PATCH' && parts.length === 4) {
      const body = await readJson(req);
      const snapshot = menuStore.updateCategory(parts[3], body);
      broadcastMenu(snapshot);
      sendJson(res, 200, { ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
      return;
    }
    if (method === 'DELETE' && parts.length === 4) {
      const snapshot = menuStore.deleteCategory(parts[3]);
      broadcastMenu(snapshot);
      sendJson(res, 200, { ok: true, categories: snapshot.categories, dishes: snapshot.dishes });
      return;
    }
  }

  if (method === 'GET' && pathname === '/api/notify/status') {
    sendJson(res, 200, { ok: true, ...notifications.getStatus() });
    return;
  }

  if (method === 'GET' && pathname === '/api/events') {
    openSse(req, res);
    return;
  }

  if (method === 'POST' && pathname === '/api/orders') {
    const body = await readJson(req);
    const order = createOrder(body);
    sendJson(res, 201, { ok: true, order, orders: sortedOrders() });
    return;
  }

  if (parts[0] === 'api' && parts[1] === 'orders' && parts[3] === 'items' && method === 'POST') {
    const body = await readJson(req);
    const order = addItemsToOrder(parts[2], body);
    sendJson(res, 200, { ok: true, order, orders: sortedOrders() });
    return;
  }

  if (parts[0] === 'api' && parts[1] === 'orders' && parts[2] === 'history' && parts.length === 3 && method === 'DELETE') {
    const orders = clearHistory();
    sendJson(res, 200, { ok: true, orders });
    return;
  }

  if (parts[0] === 'api' && parts[1] === 'orders' && parts.length === 3 && method === 'PATCH') {
    const body = await readJson(req);
    const order = updateOrder(parts[2], body);
    sendJson(res, 200, { ok: true, order, orders: sortedOrders() });
    return;
  }

  throw httpError(404, '接口不存在。', 'NOT_FOUND');
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2'
};

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  let relativePath;
  if (pathname === '/') {
    relativePath = 'index.html';
  } else if (pathname === '/kitchen' || pathname === '/kitchen/') {
    relativePath = 'kitchen.html';
  } else if (pathname === '/test' || pathname === '/test/') {
    relativePath = 'test.html';
  } else {
    relativePath = pathname.replace(/^\/+/, '');
  }

  let decoded;
  try {
    decoded = decodeURIComponent(relativePath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const filePath = path.resolve(PUBLIC_DIR, decoded);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

  const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    res.destroy();
  });
  stream.pipe(res);
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    await handleApi(req, res, url);
    return;
  }
  serveStatic(req, res, url.pathname);
}

// ---------------------------------------------------------------------------
// Start up
// ---------------------------------------------------------------------------

function isPrivateIPv4(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  const [a, b] = parts;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function getLanAddresses() {
  const all = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal || entry.address.startsWith('169.254.')) continue;
      all.push({ name, address: entry.address });
    }
  }

  // 优先展示真正的家庭 Wi-Fi / 内网地址，避免把 VPN、虚拟网卡地址当成手机入口。
  const privateAddresses = all.filter((item) => isPrivateIPv4(item.address));
  const chosen = privateAddresses.length > 0 ? privateAddresses : all;
  const unique = new Map();
  for (const item of chosen) {
    if (!unique.has(item.address)) unique.set(item.address, item);
  }
  const rank = (address) => {
    if (address.startsWith('192.168.')) return 0;
    if (address.startsWith('10.')) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 2;
    return 3;
  };
  return [...unique.values()].sort((a, b) => rank(a.address) - rank(b.address));
}

function openBrowser(url) {
  let command;
  let args;
  if (process.platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', url];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }
  try {
    const child = spawn(command, args, {
      stdio: 'ignore',
      detached: true,
      windowsHide: true
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    // 打不开浏览器时，终端里的地址仍然可以手动复制。
  }
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        // 响应已经结束。
      }
      return;
    }
    const status = error.status || 500;
    if (status >= 500) {
      console.error('[服务] 请求处理失败：', error);
    }
    sendJson(res, status, {
      ok: false,
      error: error.status ? error.message : '服务器开小差了，请稍后再试。',
      code: error.code || 'INTERNAL_ERROR'
    });
  });
});

function listen(port, attemptsLeft = 6) {
  const onError = (error) => {
    if (error.code === 'EADDRINUSE' && attemptsLeft > 0) {
      console.log(`端口 ${port} 被占用了，自动换到 ${port + 1}…`);
      server.removeListener('error', onError);
      listen(port + 1, attemptsLeft - 1);
      return;
    }
    console.error('小食堂启动失败：', error.message);
    process.exit(1);
  };

  server.once('error', onError);
  server.listen(port, HOST, () => {
    server.removeListener('error', onError);
    const actualPort = server.address().port;
    const localUrl = `http://localhost:${actualPort}`;
    const lanAddresses = getLanAddresses();

    console.log('');
    console.log('  🍚 小两口食堂 · 已开张');
    console.log('');
    console.log(`  本机打开：${localUrl}`);
    if (lanAddresses.length > 0) {
      console.log('  手机打开（和电脑连同一个 Wi-Fi）：');
      for (const item of lanAddresses) {
        console.log(`    ${item.name}：http://${item.address}:${actualPort}`);
      }
    } else {
      console.log('  没有找到局域网地址，手机暂时无法访问。');
    }
    console.log('');
    console.log(`  点餐：${localUrl}/`);
    console.log(`  厨房：${localUrl}/kitchen`);
    console.log(`  数据目录：${DATA_DIR}（订单 orders.json、菜单 menu.json），关闭这个窗口就停止食堂。`);
    notifications.logStatus();
    console.log('');

    if (AUTO_OPEN) openBrowser(localUrl);
  });
}

listen(PORT_START);
