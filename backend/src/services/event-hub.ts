import type { Request, Response } from 'express';

type SseEventName = 'orders' | 'menu';

interface QueuedEvent {
  event: SseEventName;
  payload: unknown;
}

export interface SseInitialEvent {
  event: SseEventName;
  payload: unknown;
}

class SseConnection {
  private readonly req: Request;
  private readonly res: Response;
  private readonly hub: EventHub;
  private readonly heartbeatMs: number;
  /** 只接收这些地方的订单；null 表示全部（主理人/旧管理密码）。 */
  private readonly tableIds: string[] | null;
  private readonly queue: QueuedEvent[] = [];
  private ready = false;
  private closed = false;
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(
    req: Request,
    res: Response,
    hub: EventHub,
    heartbeatMs: number,
    tableIds: string[] | null
  ) {
    this.req = req;
    this.res = res;
    this.hub = hub;
    this.heartbeatMs = heartbeatMs;
    this.tableIds = tableIds;

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.flushHeaders();
    res.write('retry: 2000\n\n');

    req.on('close', () => this.close());
    res.on('close', () => this.close());
  }

  markReady(events: SseInitialEvent[]): void {
    if (this.closed) return;
    for (const initial of events) {
      this.write(initial.event, initial.payload);
    }
    this.ready = true;
    for (const queued of this.queue.splice(0)) {
      this.write(queued.event, queued.payload);
    }
    this.startHeartbeat();
  }

  fail(): void {
    this.close();
  }

  offer(event: SseEventName, payload: unknown): void {
    if (this.closed) return;
    if (!this.ready) {
      this.queue.push({ event, payload });
      return;
    }
    this.write(event, payload);
  }

  private write(event: SseEventName, payload: unknown): void {
    if (this.closed) return;
    try {
      this.res.write(`event: ${event}\ndata: ${JSON.stringify(this.scopePayload(event, payload))}\n\n`);
    } catch {
      this.close();
    }
  }

  private scopePayload(event: SseEventName, payload: unknown): unknown {
    if (this.tableIds === null || event !== 'orders') return payload;
    if (!payload || typeof payload !== 'object' || !('orders' in payload)) return payload;
    const data = payload as { orders?: unknown; serverTime?: unknown };
    if (!Array.isArray(data.orders)) return payload;
    return {
      ...data,
      orders: data.orders.filter(
        (order) =>
          Boolean(order) &&
          typeof order === 'object' &&
          this.tableIds!.includes(String((order as { tableId?: unknown }).tableId ?? ''))
      )
    };
  }

  private startHeartbeat(): void {
    if (this.heartbeat || this.closed) return;
    this.heartbeat = setInterval(() => {
      if (this.closed) return;
      try {
        this.res.write(': keep-alive\n\n');
      } catch {
        this.close();
      }
    }, this.heartbeatMs);
    this.heartbeat.unref();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    this.hub.remove(this);
    try {
      if (!this.res.writableEnded) this.res.end();
    } catch {
      // 连接可能已经断开。
    }
  }
}

export class EventHub {
  private readonly clients = new Set<SseConnection>();
  private readonly heartbeatMs: number;

  constructor(options: { heartbeatMs?: number } = {}) {
    this.heartbeatMs = options.heartbeatMs ?? 25000;
  }

  register(
    req: Request,
    res: Response,
    scope: { tableIds?: string[] | null } = {}
  ): SseConnection {
    const connection = new SseConnection(
      req,
      res,
      this,
      this.heartbeatMs,
      Array.isArray(scope.tableIds) ? scope.tableIds : null
    );
    this.clients.add(connection);
    return connection;
  }

  remove(connection: SseConnection): void {
    this.clients.delete(connection);
  }

  broadcast(event: SseEventName, payload: unknown): void {
    for (const client of this.clients) {
      client.offer(event, payload);
    }
  }

  broadcastOrders(payload: unknown): void {
    this.broadcast('orders', payload);
  }

  broadcastMenu(payload: unknown): void {
    this.broadcast('menu', payload);
  }

  closeAll(): void {
    for (const client of this.clients) {
      client.close();
    }
    this.clients.clear();
  }
}
