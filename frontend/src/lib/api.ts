/**
 * 小两口食堂 v4 · 共享 API 层
 *
 * 约定：
 * - 所有请求都以相对路径 /api/... 发出，由 Vite 开发代理或生产 Caddy 转发到后端。
 * - 不在这里拼接后端主机名，不使用任何远程 CDN / 远程 API 地址。
 * - 统一处理 JSON 序列化、错误载荷（{ ok:false, error, code }）和网络错误。
 * - SSE 不走本文件，见 src/hooks/useServerEvents.ts。
 */

import type {
  AddOrderItemsInput,
  AiDishDetailsResponse,
  AiDishInput,
  AiStatusResponse,
  CreateCategoryInput,
  CreateDishInput,
  CreateOrderInput,
  HealthResponse,
  MenuResponse,
  OrderResponse,
  OrdersResponse,
  StateResponse,
  UpdateCategoryInput,
  UpdateDishInput,
  UpdateOrderInput
} from '../types';

export const API_BASE = '/api';

export const DEFAULT_API_EVENTS_URL = `${API_BASE}/events`;

export interface ApiErrorOptions {
  status?: number;
  code?: string;
  payload?: unknown;
}

/** 统一的 API 错误：message 可直接展示给用户。 */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly payload?: unknown;

  constructor(message: string, options: ApiErrorOptions = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status ?? 0;
    this.code = options.code;
    this.payload = options.payload;
  }
}

export interface ApiRequestOptions extends Omit<RequestInit, 'body' | 'headers'> {
  /** 会被 JSON.stringify 后作为请求体；省略时不发送 body。 */
  body?: unknown;
  headers?: HeadersInit;
  signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function messageForStatus(status: number): string {
  if (status === 400) return '请求内容有问题，请检查后再试。';
  if (status === 401 || status === 403) return '没有访问权限。';
  if (status === 404) return '没有找到对应的内容。';
  if (status === 409) return '当前状态已经变了，请刷新后再试。';
  if (status === 413) return '提交的内容太大了，请精简后再试。';
  if (status === 415) return '提交的格式不支持。';
  if (status === 429) return '操作太频繁了，请稍后再试。';
  if (status >= 500) return '服务开小差了，请稍后再试。';
  return '请求没有成功，请再试一次吧。';
}

/**
 * 标准化 fetch 封装。
 *
 * @example
 * const data = await apiRequest<MenuResponse>('/api/menu');
 * const result = await apiRequest<OrderResponse>('/api/orders', {
 *   method: 'POST',
 *   body: { items: [{ id: 'tomato-beef', qty: 1 }], note: '', serveAfterMinutes: 30 }
 * });
 */
export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  const { body, headers, ...init } = options;
  const hasBody = body !== undefined;

  const requestHeaders = new Headers(headers);
  if (!requestHeaders.has('Accept')) requestHeaders.set('Accept', 'application/json');
  if (hasBody && !requestHeaders.has('Content-Type')) {
    requestHeaders.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(path, {
      cache: 'no-store',
      ...init,
      headers: requestHeaders,
      ...(hasBody ? { body: JSON.stringify(body) } : {})
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError('网络没有连上，请检查连接后再试一次。', {
      status: 0,
      code: 'NETWORK_ERROR'
    });
  }

  let text = '';
  try {
    text = await response.text();
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError('读取服务响应失败，请再试一次。', {
      status: response.status,
      code: 'NETWORK_ERROR'
    });
  }

  let payload: unknown;
  let parsed = true;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      parsed = false;
    }
  }

  if (!response.ok) {
    const errorPayload = isRecord(payload) ? payload : null;
    const message =
      typeof errorPayload?.error === 'string' && errorPayload.error.trim()
        ? errorPayload.error
        : messageForStatus(response.status);
    const code =
      typeof errorPayload?.code === 'string' ? errorPayload.code : undefined;
    throw new ApiError(message, {
      status: response.status,
      code,
      payload
    });
  }

  if (text && !parsed) {
    throw new ApiError('服务返回的数据格式不正确，请稍后再试。', {
      status: response.status,
      code: 'BAD_RESPONSE',
      payload: text
    });
  }

  // 204 / 空响应时返回 undefined，由具体端点类型负责约束。
  return (text ? payload : undefined) as T;
}

/**
 * 菜单、订单、AI 接口的集合。
 * 页面组件只需 `import { api } from '../lib/api'`，不要直接拼 fetch。
 */
export const api = {
  getHealth(): Promise<HealthResponse> {
    return apiRequest<HealthResponse>('/api/health');
  },

  getMenu(): Promise<MenuResponse> {
    return apiRequest<MenuResponse>('/api/menu');
  },

  getState(): Promise<StateResponse> {
    return apiRequest<StateResponse>('/api/state');
  },

  createOrder(input: CreateOrderInput): Promise<OrderResponse> {
    return apiRequest<OrderResponse>('/api/orders', {
      method: 'POST',
      body: input
    });
  },

  addOrderItems(orderId: string, input: AddOrderItemsInput): Promise<OrderResponse> {
    return apiRequest<OrderResponse>(
      `/api/orders/${encodeURIComponent(orderId)}/items`,
      {
        method: 'POST',
        body: input
      }
    );
  },

  updateOrder(orderId: string, input: UpdateOrderInput): Promise<OrderResponse> {
    return apiRequest<OrderResponse>(`/api/orders/${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      body: input
    });
  },

  clearOrderHistory(): Promise<OrdersResponse> {
    return apiRequest<OrdersResponse>('/api/orders/history', { method: 'DELETE' });
  },

  createDish(input: CreateDishInput): Promise<MenuResponse> {
    return apiRequest<MenuResponse>('/api/menu/dishes', {
      method: 'POST',
      body: input
    });
  },

  updateDish(dishId: string, input: UpdateDishInput): Promise<MenuResponse> {
    return apiRequest<MenuResponse>(
      `/api/menu/dishes/${encodeURIComponent(dishId)}`,
      {
        method: 'PATCH',
        body: input
      }
    );
  },

  deleteDish(dishId: string): Promise<MenuResponse> {
    return apiRequest<MenuResponse>(
      `/api/menu/dishes/${encodeURIComponent(dishId)}`,
      { method: 'DELETE' }
    );
  },

  createCategory(input: CreateCategoryInput): Promise<MenuResponse> {
    return apiRequest<MenuResponse>('/api/menu/categories', {
      method: 'POST',
      body: input
    });
  },

  updateCategory(
    categoryId: string,
    input: UpdateCategoryInput
  ): Promise<MenuResponse> {
    return apiRequest<MenuResponse>(
      `/api/menu/categories/${encodeURIComponent(categoryId)}`,
      {
        method: 'PATCH',
        body: input
      }
    );
  },

  deleteCategory(categoryId: string): Promise<MenuResponse> {
    return apiRequest<MenuResponse>(
      `/api/menu/categories/${encodeURIComponent(categoryId)}`,
      { method: 'DELETE' }
    );
  },

  getAiStatus(): Promise<AiStatusResponse> {
    return apiRequest<AiStatusResponse>('/api/ai/status');
  },

  generateDishDetails(
    input: AiDishInput,
    options: { signal?: AbortSignal } = {}
  ): Promise<AiDishDetailsResponse> {
    return apiRequest<AiDishDetailsResponse>('/api/ai/dish-details', {
      method: 'POST',
      body: input,
      signal: options.signal
    });
  }
} as const;
