/**
 * 小两口食堂 v4 · SSE 订阅底层工具（不依赖 React）
 *
 * 服务端 GET /api/events 会在连接建立后立即推送 orders 和 menu 两个事件，
 * 之后订单/菜单每次变更都会再推送。本工具：
 * - 订阅 orders / menu 事件并安全解析 JSON；
 * - 暴露 idle/connecting/online/offline 连接状态；
 * - EventSource 处于 CONNECTING 时交给浏览器自动重连；
 *   处于 CLOSED 时由这里按指数退避手动重连；
 * - close() 会清理监听、定时器和底层连接，适合在 React 卸载或热更新时调用。
 *
 * React 页面请优先使用 ../hooks/useServerEvents，而不是直接调用本文件。
 */

import { DEFAULT_API_EVENTS_URL } from './api';
import type {
  MenuEventPayload,
  OrdersEventPayload,
  ServerConnectionState
} from '../types';

export interface EventRetryOptions {
  /** 第一次手动重连前的等待时间，默认 2000ms。 */
  initialDelayMs?: number;
  /** 手动重连的最大等待时间，默认 20000ms。 */
  maxDelayMs?: number;
  /** 退避倍数，默认 2。 */
  factor?: number;
}

export interface ServerEventConnectionOptions {
  /** 默认 /api/events。 */
  url?: string;
  handlers: {
    onOrders?: (payload: OrdersEventPayload) => void;
    onMenu?: (payload: MenuEventPayload) => void;
  };
  /** 连接成功打开时调用；服务端会在这之后推送初始 orders/menu。 */
  onOpen?: () => void;
  onStatusChange?: (status: ServerConnectionState) => void;
  /** 浏览器不支持 EventSource 时调用（此时状态会变为 offline）。 */
  onUnsupported?: () => void;
  retry?: EventRetryOptions;
}

export interface ServerEventConnection {
  /** 幂等关闭。 */
  close(): void;
  getStatus(): ServerConnectionState;
}

const DEFAULT_INITIAL_DELAY_MS = 2000;
const DEFAULT_MAX_DELAY_MS = 20000;
const DEFAULT_FACTOR = 2;

function parseEventData(event: Event): Record<string, unknown> | null {
  const data = (event as MessageEvent<string>).data;
  if (typeof data !== 'string' || !data) return null;
  try {
    const parsed: unknown = JSON.parse(data);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readOrdersPayload(event: Event): OrdersEventPayload | null {
  const payload = parseEventData(event);
  if (!payload || !Array.isArray(payload.orders)) return null;
  return payload as unknown as OrdersEventPayload;
}

function readMenuPayload(event: Event): MenuEventPayload | null {
  const payload = parseEventData(event);
  if (
    !payload ||
    !Array.isArray(payload.categories) ||
    !Array.isArray(payload.dishes)
  ) {
    return null;
  }
  return payload as unknown as MenuEventPayload;
}

export function connectServerEvents(
  options: ServerEventConnectionOptions
): ServerEventConnection {
  const {
    url = DEFAULT_API_EVENTS_URL,
    handlers,
    onOpen,
    onStatusChange,
    onUnsupported
  } = options;

  const initialDelayMs = Math.max(
    500,
    options.retry?.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS
  );
  const maxDelayMs = Math.max(
    initialDelayMs,
    options.retry?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS
  );
  const factor = Math.max(1, options.retry?.factor ?? DEFAULT_FACTOR);

  let source: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let status: ServerConnectionState = 'connecting';
  let closed = false;

  function setStatus(next: ServerConnectionState): void {
    if (status === next) return;
    status = next;
    onStatusChange?.(next);
  }

  function detachSource(): void {
    if (!source) return;
    const current = source;
    source = null;
    try {
      current.close();
    } catch {
      // 忽略关闭旧连接时的异常。
    }
  }

  function scheduleReconnect(): void {
    if (closed || reconnectTimer !== null) return;
    const delay = Math.min(
      maxDelayMs,
      initialDelayMs * Math.pow(factor, reconnectAttempt)
    );
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      attach();
    }, delay);
  }

  function attach(): void {
    if (closed) return;

    if (typeof EventSource === 'undefined') {
      setStatus('offline');
      onUnsupported?.();
      return;
    }

    setStatus('connecting');

    let current: EventSource;
    try {
      current = new EventSource(url);
    } catch {
      setStatus('offline');
      scheduleReconnect();
      return;
    }

    source = current;

    current.addEventListener('open', () => {
      if (closed || source !== current) return;
      reconnectAttempt = 0;
      setStatus('online');
      onOpen?.();
    });

    current.addEventListener('orders', (event) => {
      if (closed || source !== current) return;
      const payload = readOrdersPayload(event);
      if (!payload) return;
      setStatus('online');
      handlers.onOrders?.(payload);
    });

    current.addEventListener('menu', (event) => {
      if (closed || source !== current) return;
      const payload = readMenuPayload(event);
      if (!payload) return;
      setStatus('online');
      handlers.onMenu?.(payload);
    });

    current.addEventListener('error', () => {
      if (closed || source !== current) return;
      setStatus('offline');
      // 浏览器通常会让 EventSource 保持 CONNECTING 并自动重连；
      // 只有彻底 CLOSED 时才需要这里手动重建。
      if (current.readyState === EventSource.CLOSED) {
        detachSource();
        scheduleReconnect();
      }
    });
  }

  attach();

  return {
    close(): void {
      if (closed) return;
      closed = true;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      detachSource();
    },
    getStatus(): ServerConnectionState {
      return status;
    }
  };
}
