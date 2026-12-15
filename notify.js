'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_API_URL = 'https://www.pushplus.plus/send';
const TIME_ZONE = 'Asia/Shanghai';
const DEFAULT_CONFIG_PATH = path.join(__dirname, 'config', 'notify.json');

function normalizeBaseUrl(value) {
  const candidate = String(value || '').trim();
  if (!/^https?:\/\//i.test(candidate)) return '';
  return candidate.replace(/\/+$/, '');
}

function loadConfig() {
  const configPath = process.env.NOTIFY_CONFIG_FILE || DEFAULT_CONFIG_PATH;
  let raw = {};

  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error(`[通知] 配置文件读取失败：${error.message}`);
    }
  }

  const pushplus = raw && typeof raw.pushplus === 'object' && raw.pushplus ? raw.pushplus : {};
  const tokenSource = pushplus.tokens && typeof pushplus.tokens === 'object' ? pushplus.tokens : {};
  const kitchenToken = typeof tokenSource.kitchen === 'string' ? tokenSource.kitchen.trim() : '';
  const customerToken = typeof tokenSource.customer === 'string' ? tokenSource.customer.trim() : '';
  const requestedApiUrl = typeof pushplus.apiUrl === 'string' ? pushplus.apiUrl.trim() : '';

  return {
    enabled: pushplus.enabled !== false,
    apiUrl: /^https?:\/\//i.test(requestedApiUrl) ? requestedApiUrl : DEFAULT_API_URL,
    tokens: {
      kitchen: kitchenToken,
      customer: customerToken
    },
    publicBaseUrl:
      normalizeBaseUrl(raw.publicBaseUrl) ||
      normalizeBaseUrl(process.env.PUBLIC_BASE_URL) ||
      'http://localhost:8787'
  };
}

const config = loadConfig();
const queues = {
  kitchen: Promise.resolve(),
  customer: Promise.resolve()
};

const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

function sumQty(items) {
  return (items || []).reduce((total, item) => total + (Number(item.qty) || 0), 0);
}

function formatTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return timeFormatter.format(date);
}

function serveLabel(order) {
  if (!order.serveAfterMinutes) return '尽快开饭';
  const created = new Date(order.createdAt).getTime();
  if (Number.isNaN(created)) return `约 ${order.serveAfterMinutes} 分钟后开饭`;
  const target = new Date(created + Number(order.serveAfterMinutes) * 60000);
  return `希望 ${formatTime(target)} 左右开饭`;
}

function escapeMarkdown(value) {
  return String(value || '').replace(/([\\`*_{}\[\]()#+!|>])/g, '\\$1');
}

function itemLines(items) {
  return (items || [])
    .map((item) => `- ${item.emoji || '🍽️'} ${item.name} × ${item.qty}`)
    .join('\n');
}

function noteSection(order) {
  return order.note ? `\n\n**她的话：** ${escapeMarkdown(order.note)}` : '';
}

function appLink(path = '/') {
  return `${config.publicBaseUrl}${path}`;
}

async function sendPushPlus(role, token, title, content) {
  const body = JSON.stringify({
    token,
    title,
    content,
    template: 'markdown',
    channel: 'wechat'
  });

  try {
    const response = await fetch(config.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(8000)
    });

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      console.error(`[通知] PushPlus HTTP ${response.status}（${role}）`);
      return;
    }
    if (!payload || payload.code !== 200) {
      console.error(
        `[通知] PushPlus 发送失败（${role}）：code=${payload ? payload.code : 'unknown'}，msg=${payload ? payload.msg : '未知错误'}`
      );
      if (payload && payload.code === 905) {
        console.error('[通知] PushPlus 提示：发送账号需要完成实名认证后才能推送微信消息。');
      }
      return;
    }

    console.log(`[通知] 微信消息已提交（${role}）：${title}`);
  } catch (error) {
    const reason = error && error.name === 'TimeoutError' ? '请求超时' : (error && error.message) || '网络错误';
    console.error(`[通知] PushPlus 请求失败（${role}）：${reason}`);
  }
}

function enqueue(role, title, content) {
  if (!config.enabled) return;
  const token = config.tokens[role];
  if (!token) return;

  queues[role] = queues[role]
    .then(() => sendPushPlus(role, token, title, content))
    .catch((error) => {
      console.error(`[通知] 队列异常（${role}）：${error && error.message ? error.message : error}`);
    });
}

function orderCreated(order) {
  const content = [
    `**${sumQty(order.items)} 份 · ${serveLabel(order)}**`,
    `下单时间：${formatTime(order.createdAt)}`,
    '',
    itemLines(order.items),
    noteSection(order),
    '',
    `[打开厨房接单](${appLink('/kitchen')})`
  ].join('\n');

  enqueue('kitchen', `🍚 新订单 #${order.number}`, content);
}

function itemsAdded(order, addedItems) {
  const added = (addedItems || [])
    .map((item) => `${item.emoji || '🍽️'} ${item.name} × ${item.qty}`)
    .join('、');
  const content = [
    `**新增：** ${added}`,
    '',
    '**这一单现在有：**',
    itemLines(order.items),
    noteSection(order),
    '',
    `[打开厨房看看](${appLink('/kitchen')})`
  ].join('\n');

  enqueue('kitchen', `🍽️ 她又加菜啦 #${order.number}`, content);
}

function orderAccepted(order) {
  const content = [
    '大厨已经接下这一单，正在准备食材。',
    '',
    itemLines(order.items),
    '',
    serveLabel(order),
    '',
    `[查看进度](${appLink('/')})`
  ].join('\n');

  enqueue('customer', `👨‍🍳 大厨接单啦 #${order.number}`, content);
}

function orderStarted(order) {
  const content = [
    '厨房已经开火，很快就能开饭。',
    '',
    itemLines(order.items),
    '',
    `[查看进度](${appLink('/')})`
  ].join('\n');

  enqueue('customer', `🔥 开始做饭啦 #${order.number}`, content);
}

function orderFinished(order) {
  const content = [
    '这一单已经做好了：',
    '',
    itemLines(order.items),
    '',
    '趁热吃，辛苦啦。',
    '',
    `[打开小两口食堂](${appLink('/')})`
  ].join('\n');

  enqueue('customer', `🍽️ 开饭啦！订单 #${order.number}`, content);
}

function orderCancelled(order, by) {
  if (by === 'chef') {
    const reason = order.cancelReason ? `\n\n**原因：** ${escapeMarkdown(order.cancelReason)}` : '';
    enqueue(
      'customer',
      `😥 大厨取消了订单 #${order.number}`,
      `这一单被取消了。${reason}\n\n[重新点一份](${appLink('/')})`
    );
    return;
  }

  enqueue(
    'kitchen',
    `🙋 她取消了订单 #${order.number}`,
    `订单 #${order.number} 已经被她取消，这一单不用做啦。`
  );
}

function getStatus() {
  return {
    provider: 'pushplus',
    enabled: config.enabled,
    roles: {
      kitchen: { configured: Boolean(config.tokens.kitchen) },
      customer: { configured: Boolean(config.tokens.customer) }
    }
  };
}

function logStatus() {
  if (!config.enabled) {
    console.log('[通知] PushPlus 微信通知已禁用');
    return;
  }
  console.log(
    `[通知] PushPlus 微信通知：厨房${config.tokens.kitchen ? '已配置' : '未配置'}，点餐${config.tokens.customer ? '已配置' : '未配置'}`
  );
}

module.exports = {
  orderCreated,
  itemsAdded,
  orderAccepted,
  orderStarted,
  orderFinished,
  orderCancelled,
  getStatus,
  logStatus
};
