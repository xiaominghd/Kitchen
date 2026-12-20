import fs from 'node:fs';
import type { Logger } from '../logger';
import type { Order, OrderItem } from '../types';

const DEFAULT_API_URL = 'https://www.pushplus.plus/send';
const TIME_ZONE = 'Asia/Shanghai';

type NotifyRole = 'kitchen' | 'customer';

interface NotifyConfig {
  enabled: boolean;
  apiUrl: string;
  tokens: Record<NotifyRole, string>;
  publicBaseUrl: string;
}

interface PushPlusResponse {
  code?: unknown;
  msg?: unknown;
}

function normalizeBaseUrl(value: unknown): string {
  const candidate = String(value ?? '').trim();
  if (!/^https?:\/\//i.test(candidate)) return '';
  return candidate.replace(/\/+$/, '');
}

function normalizeApiUrl(value: unknown): string {
  const candidate = String(value ?? '').trim();
  if (!/^https?:\/\//i.test(candidate)) return DEFAULT_API_URL;
  return candidate;
}

function loadConfig(configPath: string, logger: Logger): NotifyConfig {
  let raw: Record<string, unknown> = {};
  let present = false;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      raw = parsed as Record<string, unknown>;
      present = true;
    } else {
      logger.error('[通知] 配置文件格式不正确，PushPlus 将按未启用处理。');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.error('[通知] 配置文件读取失败，PushPlus 将按未启用处理。');
    }
  }

  const pushplus = raw.pushplus && typeof raw.pushplus === 'object' && !Array.isArray(raw.pushplus)
    ? (raw.pushplus as Record<string, unknown>)
    : {};
  const tokenSource = pushplus.tokens && typeof pushplus.tokens === 'object' && !Array.isArray(pushplus.tokens)
    ? (pushplus.tokens as Record<string, unknown>)
    : {};
  const kitchenToken = typeof tokenSource.kitchen === 'string' ? tokenSource.kitchen.trim() : '';
  const customerToken = typeof tokenSource.customer === 'string' ? tokenSource.customer.trim() : '';

  return {
    enabled: present && pushplus.enabled !== false,
    apiUrl: normalizeApiUrl(pushplus.apiUrl),
    tokens: { kitchen: kitchenToken, customer: customerToken },
    publicBaseUrl:
      normalizeBaseUrl(raw.publicBaseUrl) ||
      normalizeBaseUrl(process.env.PUBLIC_BASE_URL) ||
      'http://localhost:8787'
  };
}

function sumQty(items: OrderItem[]): number {
  return items.reduce((total, item) => total + (Number(item.qty) || 0), 0);
}

const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return timeFormatter.format(date);
}

function serveLabel(order: Order): string {
  if (!order.serveAfterMinutes) return '尽快开饭';
  const created = new Date(order.createdAt).getTime();
  if (Number.isNaN(created)) return `约 ${order.serveAfterMinutes} 分钟后开饭`;
  const target = new Date(created + Number(order.serveAfterMinutes) * 60000);
  return `希望 ${formatTime(target.toISOString())} 左右开饭`;
}

function escapeMarkdown(value: unknown): string {
  return String(value ?? '').replace(/([\\`*_{}\[\]()#+!|>])/g, '\\$1');
}

function itemLines(items: OrderItem[]): string {
  return items
    .map((item) => `- ${item.emoji || '🍽️'} ${item.name} × ${item.qty}`)
    .join('\n');
}

function tableSuffix(order: Order): string {
  return order.tableName ? ` · ${order.tableName}` : '';
}

function noteSection(order: Order): string {
  return order.note ? `\n\n**备注：** ${escapeMarkdown(order.note)}` : '';
}

export class Notifier {
  private readonly logger: Logger;
  private readonly config: NotifyConfig;
  private readonly queues: Record<NotifyRole, Promise<void>> = {
    kitchen: Promise.resolve(),
    customer: Promise.resolve()
  };

  constructor(options: { configPath: string; logger: Logger }) {
    this.logger = options.logger;
    this.config = loadConfig(options.configPath, options.logger);
  }

  private appLink(path = '/'): string {
    return `${this.config.publicBaseUrl}${path}`;
  }

  private enqueue(role: NotifyRole, title: string, content: string): void {
    if (!this.config.enabled) return;
    const token = this.config.tokens[role];
    if (!token) return;

    this.queues[role] = this.queues[role]
      .then(() => this.sendPushPlus(role, token, title, content))
      .catch((error: unknown) => {
        const name = error instanceof Error ? error.name : 'UnknownError';
        this.logger.error(`[通知] 队列异常（${role}）：${name}`);
      });
  }

  private async sendPushPlus(role: NotifyRole, token: string, title: string, content: string): Promise<void> {
    const body = JSON.stringify({
      token,
      title,
      content,
      template: 'markdown',
      channel: 'wechat'
    });

    try {
      const response = await fetch(this.config.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(8000)
      });

      let payload: PushPlusResponse | null = null;
      try {
        payload = (await response.json()) as PushPlusResponse;
      } catch {
        payload = null;
      }

      if (!response.ok) {
        this.logger.error(`[通知] PushPlus HTTP ${response.status}（${role}）`);
        return;
      }
      if (!payload || payload.code !== 200) {
        const code = payload ? String(payload.code) : 'unknown';
        const msg = payload && payload.msg !== undefined ? String(payload.msg) : '未知错误';
        this.logger.error(`[通知] PushPlus 发送失败（${role}）：code=${code}，msg=${msg}`);
        if (payload && payload.code === 905) {
          this.logger.error('[通知] PushPlus 提示：发送账号需要完成实名认证后才能推送微信消息。');
        }
        return;
      }

      this.logger.info(`[通知] 微信消息已提交（${role}）：${title}`);
    } catch (error) {
      const reason = error instanceof Error && error.name === 'TimeoutError' ? '请求超时' : error instanceof Error ? error.name : '网络错误';
      this.logger.error(`[通知] PushPlus 请求失败（${role}）：${reason}`);
    }
  }

  orderCreated(order: Order): void {
    const content = [
      `**${sumQty(order.items)} 份 · ${serveLabel(order)}**`,
      `下单时间：${formatTime(order.createdAt)}`,
      '',
      itemLines(order.items),
      noteSection(order),
      '',
      `[打开厨房接单](${this.appLink('/kitchen')})`
    ].join('\n');

    this.enqueue('kitchen', `🍚 新订单 #${order.number}${tableSuffix(order)}`, content);
  }

  itemsAdded(order: Order, addedItems: OrderItem[]): void {
    const added = addedItems
      .map((item) => `${item.emoji || '🍽️'} ${item.name} × ${item.qty}`)
      .join('、');
    const content = [
      `**新增：** ${added}`,
      '',
      '**这一单现在有：**',
      itemLines(order.items),
      noteSection(order),
      '',
      `[打开厨房看看](${this.appLink('/kitchen')})`
    ].join('\n');

    this.enqueue('kitchen', `🍽️ 加菜啦 #${order.number}${tableSuffix(order)}`, content);
  }

  orderAccepted(order: Order): void {
    const content = [
      '大厨已经接下这一单，正在准备食材。',
      '',
      itemLines(order.items),
      '',
      serveLabel(order),
      '',
      `[查看进度](${this.appLink('/')})`
    ].join('\n');

    this.enqueue('customer', `👨‍🍳 大厨接单啦 #${order.number}`, content);
  }

  orderStarted(order: Order): void {
    const content = [
      '厨房已经开火，很快就能开饭。',
      '',
      itemLines(order.items),
      '',
      `[查看进度](${this.appLink('/')})`
    ].join('\n');

    this.enqueue('customer', `🔥 开始做饭啦 #${order.number}`, content);
  }

  orderFinished(order: Order): void {
    const content = [
      '这一单已经做好了：',
      '',
      itemLines(order.items),
      '',
      '趁热吃，辛苦啦。',
      '',
      `[打开 HelloKitchen](${this.appLink('/')})`
    ].join('\n');

    this.enqueue('customer', `🍽️ 开饭啦！订单 #${order.number}`, content);
  }

  orderCancelled(order: Order, by: 'chef' | 'customer'): void {
    if (by === 'chef') {
      const reason = order.cancelReason ? `\n\n**原因：** ${escapeMarkdown(order.cancelReason)}` : '';
      this.enqueue(
        'customer',
        `😥 大厨取消了订单 #${order.number}`,
        `这一单被取消了。${reason}\n\n[重新点一份](${this.appLink('/')})`
      );
      return;
    }

    this.enqueue(
      'kitchen',
      `🙋 点餐方取消了订单 #${order.number}${tableSuffix(order)}`,
      `订单 #${order.number} 已经被点餐方取消，这一单不用做啦。`
    );
  }

  getStatus(): {
    provider: 'pushplus';
    enabled: boolean;
    roles: { kitchen: { configured: boolean }; customer: { configured: boolean } };
  } {
    return {
      provider: 'pushplus',
      enabled: this.config.enabled,
      roles: {
        kitchen: { configured: Boolean(this.config.tokens.kitchen) },
        customer: { configured: Boolean(this.config.tokens.customer) }
      }
    };
  }

  logStatus(): void {
    if (!this.config.enabled) {
      this.logger.info('[通知] PushPlus 微信通知已禁用');
      return;
    }
    this.logger.info(
      `[通知] PushPlus 微信通知：厨房${this.config.tokens.kitchen ? '已配置' : '未配置'}，点餐${this.config.tokens.customer ? '已配置' : '未配置'}`
    );
  }

  /** 供进程优雅关闭和测试等待队列；生产路径不依赖此方法。 */
  async flush(): Promise<void> {
    await Promise.all([this.queues.kitchen, this.queues.customer]);
  }
}
