/**
 * 小两口食堂 v4 · 共享 SSE Hook
 *
 * 用法（点餐页 / 接单页相同）：
 *
 *   const connection = useServerEvents({
 *     onOrders: (payload) => setOrders(payload.orders),
 *     onMenu: (payload) => setMenu({ categories: payload.categories, dishes: payload.dishes })
 *   });
 *
 *   // connection: 'idle' | 'connecting' | 'online' | 'offline'
 *
 * 说明：
 * - 回调保存在 ref 中，页面传入内联箭头函数不会导致 SSE 反复重连。
 * - 连接 open 时服务端会立即推送当前 orders / menu，页面无需再额外轮询。
 * - 连接断开时浏览器会自动重连；若 EventSource 进入 CLOSED，会按退避手动重连。
 * - 组件卸载 / enabled 变 false 时自动关闭 EventSource 和重连定时器。
 * - onOpen 可用于需要额外全量同步（GET /api/menu、/api/state）的页面。
 * - eventSource 不可用时状态为 offline；页面可自行决定是否降级轮询。
 */

import { useEffect, useRef, useState } from 'react';
import { connectServerEvents } from '../lib/sse';
import type { EventRetryOptions } from '../lib/sse';
import type {
  MenuEventPayload,
  OrdersEventPayload,
  ServerConnectionState
} from '../types';

export interface UseServerEventsOptions {
  /** false 时不建立连接；默认 true。 */
  enabled?: boolean;
  /** 默认 /api/events。 */
  url?: string;
  onOrders?: (payload: OrdersEventPayload) => void;
  onMenu?: (payload: MenuEventPayload) => void;
  /** 每次连接成功打开时调用（包括重连成功后）。 */
  onOpen?: () => void;
  onStatusChange?: (status: ServerConnectionState) => void;
  onUnsupported?: () => void;
  retry?: EventRetryOptions;
}

interface CallbackRef {
  onOrders?: (payload: OrdersEventPayload) => void;
  onMenu?: (payload: MenuEventPayload) => void;
  onOpen?: () => void;
  onStatusChange?: (status: ServerConnectionState) => void;
  onUnsupported?: () => void;
}

export function useServerEvents(options: UseServerEventsOptions = {}): ServerConnectionState {
  const {
    enabled = true,
    url,
    onOrders,
    onMenu,
    onOpen,
    onStatusChange,
    onUnsupported,
    retry
  } = options;

  const [status, setStatus] = useState<ServerConnectionState>(
    enabled ? 'connecting' : 'idle'
  );

  const callbacksRef = useRef<CallbackRef>({});
  callbacksRef.current = { onOrders, onMenu, onOpen, onStatusChange, onUnsupported };

  const initialDelayMs = retry?.initialDelayMs;
  const maxDelayMs = retry?.maxDelayMs;
  const factor = retry?.factor;

  useEffect(() => {
    if (!enabled) {
      setStatus('idle');
      return undefined;
    }

    setStatus('connecting');

    const connection = connectServerEvents({
      url,
      handlers: {
        onOrders: (payload) => callbacksRef.current.onOrders?.(payload),
        onMenu: (payload) => callbacksRef.current.onMenu?.(payload)
      },
      onOpen: () => callbacksRef.current.onOpen?.(),
      onStatusChange: (next) => {
        setStatus(next);
        callbacksRef.current.onStatusChange?.(next);
      },
      onUnsupported: () => callbacksRef.current.onUnsupported?.(),
      retry: { initialDelayMs, maxDelayMs, factor }
    });

    return () => connection.close();
  }, [enabled, url, initialDelayMs, maxDelayMs, factor]);

  return status;
}
