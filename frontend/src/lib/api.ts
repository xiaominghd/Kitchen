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
  AccessCodeKind,
  AccessCodeResponse,
  AccessOverviewResponse,
  AccessSettingsResponse,
  AddOrderItemsInput,
  AdminAuthResponse,
  AiDishDetailsResponse,
  AiDishInput,
  AiRecommendResponse,
  AiStatusResponse,
  CreateCategoryInput,
  CreateDishInput,
  CreateOrderInput,
  CreateRecipeSubmissionInput,
  EntryTablesResponse,
  HealthResponse,
  KitchenDishResponse,
  MemberListResponse,
  MemberPlaceInput,
  MemberResponse,
  MenuResponse,
  MyCodesResponse,
  OrderRecordUpdateInput,
  OrderResponse,
  OrdersResponse,
  OrderTitleSuggestionResponse,
  RecipeSubmissionListResponse,
  RecipeSubmissionResponse,
  RedeemResponse,
  SessionResponse,
  StateResponse,
  UpdateCategoryInput,
  UpdateDishInput,
  UpdateOrderInput
} from '../types';

export const API_BASE = '/api';

export const DEFAULT_API_EVENTS_URL = `${API_BASE}/events`;
export const ADMIN_API_EVENTS_URL = `${API_BASE}/admin/events`;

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

function invalidResponse(payload: unknown): never {
  throw new ApiError('服务返回的数据不完整，请刷新后再试。', {
    status: 200,
    code: 'BAD_RESPONSE',
    payload
  });
}

function isOrderLike(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.number === 'number' &&
    typeof value.status === 'string' &&
    Array.isArray(value.items)
  );
}

function hasServerTime(value: Record<string, unknown>): boolean {
  return typeof value.serverTime === 'string' && value.serverTime.length > 0;
}

function expectMenuResponse(payload: unknown): MenuResponse {
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    !Array.isArray(payload.categories) ||
    !Array.isArray(payload.dishes) ||
    !hasServerTime(payload)
  ) {
    invalidResponse(payload);
  }
  return payload as unknown as MenuResponse;
}

function expectKitchenDishResponse(payload: unknown): KitchenDishResponse {
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    !isRecord(payload.dish) ||
    typeof payload.dish.id !== 'string' ||
    typeof payload.dish.name !== 'string' ||
    !Array.isArray(payload.dish.steps)
  ) {
    invalidResponse(payload);
  }
  return payload as unknown as KitchenDishResponse;
}

function expectStateResponse(payload: unknown): StateResponse {
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    !Array.isArray(payload.orders) ||
    !payload.orders.every(isOrderLike) ||
    !hasServerTime(payload)
  ) {
    invalidResponse(payload);
  }
  return payload as unknown as StateResponse;
}

function expectOrderResponse(payload: unknown): OrderResponse {
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    !isOrderLike(payload.order) ||
    !Array.isArray(payload.orders) ||
    !payload.orders.every(isOrderLike) ||
    !hasServerTime(payload)
  ) {
    invalidResponse(payload);
  }
  return payload as unknown as OrderResponse;
}

function expectRecipeSubmission(payload: unknown): RecipeSubmissionResponse {
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    !isRecord(payload.submission) ||
    typeof payload.submission.id !== 'string' ||
    typeof payload.submission.name !== 'string' ||
    typeof payload.submission.status !== 'string'
  ) {
    invalidResponse(payload);
  }
  return payload as unknown as RecipeSubmissionResponse;
}

function expectRecipeSubmissionList(payload: unknown): RecipeSubmissionListResponse {
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    !Array.isArray(payload.submissions) ||
    !payload.submissions.every(
      (item) =>
        isRecord(item) &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.status === 'string'
    )
  ) {
    invalidResponse(payload);
  }
  return payload as unknown as RecipeSubmissionListResponse;
}

function expectOrdersResponse(payload: unknown): OrdersResponse {
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    !Array.isArray(payload.orders) ||
    !payload.orders.every(isOrderLike) ||
    !hasServerTime(payload)
  ) {
    invalidResponse(payload);
  }
  return payload as unknown as OrdersResponse;
}

function expectOrderTitleSuggestionResponse(
  payload: unknown
): OrderTitleSuggestionResponse {
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    typeof payload.title !== 'string' ||
    payload.title.trim() === ''
  ) {
    invalidResponse(payload);
  }
  return payload as unknown as OrderTitleSuggestionResponse;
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
      credentials: 'same-origin',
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
    if (
      response.status === 401 &&
      code !== 'INVALID_ACCESS_CODE' &&
      code !== 'INVALID_ADMIN_PASSWORD' &&
      typeof window !== 'undefined'
    ) {
      // 会话过期：让入口层重新检查身份，自动回到输入访问码 / 登录管理端。
      window.dispatchEvent(new Event('xlc:unauthorized'));
    }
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

  /* ---------------------------- 入口与权限 ---------------------------- */

  getSession(): Promise<SessionResponse> {
    return apiRequest<SessionResponse>('/api/auth/session');
  },

  getEntryTables(): Promise<EntryTablesResponse> {
    return apiRequest<EntryTablesResponse>('/api/entry/tables');
  },

  redeemCode(tableId: string, code: string): Promise<RedeemResponse> {
    return apiRequest<RedeemResponse>('/api/auth/redeem', {
      method: 'POST',
      body: { tableId, code }
    });
  },

  adminSetup(password: string): Promise<AdminAuthResponse> {
    return apiRequest<AdminAuthResponse>('/api/auth/admin/setup', {
      method: 'POST',
      body: { password }
    });
  },

  adminLogin(password: string): Promise<AdminAuthResponse> {
    return apiRequest<AdminAuthResponse>('/api/auth/admin/login', {
      method: 'POST',
      body: { password }
    });
  },

  logout(scope: 'order' | 'admin' | 'all'): Promise<{ ok: true }> {
    return apiRequest<{ ok: true }>('/api/auth/logout', {
      method: 'POST',
      body: { scope }
    });
  },

  /** 后厨管理端：不受点餐会话的餐桌范围限制。 */
  getAdminState(): Promise<StateResponse> {
    return apiRequest<StateResponse>('/api/admin/state').then(expectStateResponse);
  },

  /** 点餐端（点过的菜、菜单同步）。 */
  getMenu(): Promise<MenuResponse> {
    return apiRequest<MenuResponse>('/api/menu').then(expectMenuResponse);
  },

  /** 后厨：读取单个菜品详情（包含做法步骤）。 */
  getKitchenDish(
    dishId: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<KitchenDishResponse> {
    return apiRequest<KitchenDishResponse>(
      `/api/menu/dishes/${encodeURIComponent(dishId)}`,
      { signal: options.signal }
    ).then(expectKitchenDishResponse);
  },

  getState(): Promise<StateResponse> {
    return apiRequest<StateResponse>('/api/state').then(expectStateResponse);
  },

  createOrder(input: CreateOrderInput): Promise<OrderResponse> {
    return apiRequest<OrderResponse>('/api/orders', {
      method: 'POST',
      body: input
    }).then(expectOrderResponse);
  },

  addOrderItems(orderId: string, input: AddOrderItemsInput): Promise<OrderResponse> {
    return apiRequest<OrderResponse>(
      `/api/orders/${encodeURIComponent(orderId)}/items`,
      {
        method: 'POST',
        body: input
      }
    ).then(expectOrderResponse);
  },

  updateOrder(orderId: string, input: UpdateOrderInput): Promise<OrderResponse> {
    return apiRequest<OrderResponse>(`/api/orders/${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      body: input
    }).then(expectOrderResponse);
  },

  /** 点餐方填写/修改订单名称、评分和用餐记录。 */
  updateOrderRecord(
    orderId: string,
    input: OrderRecordUpdateInput
  ): Promise<OrderResponse> {
    return apiRequest<OrderResponse>(
      `/api/orders/${encodeURIComponent(orderId)}/record`,
      {
        method: 'PATCH',
        body: input
      }
    ).then(expectOrderResponse);
  },

  /** 点餐方添加一张用餐照片（已压缩的 data URL，一次一张）。 */
  addOrderPhoto(orderId: string, imageData: string): Promise<OrderResponse> {
    return apiRequest<OrderResponse>(
      `/api/orders/${encodeURIComponent(orderId)}/photos`,
      {
        method: 'POST',
        body: { imageData }
      }
    ).then(expectOrderResponse);
  },

  deleteOrderPhoto(orderId: string, photoId: string): Promise<OrderResponse> {
    return apiRequest<OrderResponse>(
      `/api/orders/${encodeURIComponent(orderId)}/photos/${encodeURIComponent(photoId)}`,
      { method: 'DELETE' }
    ).then(expectOrderResponse);
  },

  /** 让 AI 根据这一单的菜品起一个订单名称（只返回建议，不自动保存）。 */
  suggestOrderTitle(orderId: string): Promise<OrderTitleSuggestionResponse> {
    return apiRequest<OrderTitleSuggestionResponse>(
      `/api/orders/${encodeURIComponent(orderId)}/title-suggestion`,
      { method: 'POST' }
    ).then(expectOrderTitleSuggestionResponse);
  },

  /** 后厨管理端推进订单状态（接单 / 开始做饭 / 开饭 / 取消）。 */
  updateAdminOrder(orderId: string, input: UpdateOrderInput): Promise<OrderResponse> {
    return apiRequest<OrderResponse>(
      `/api/admin/orders/${encodeURIComponent(orderId)}`,
      {
        method: 'PATCH',
        body: input
      }
    ).then(expectOrderResponse);
  },

  clearOrderHistory(): Promise<OrdersResponse> {
    return apiRequest<OrdersResponse>('/api/orders/history', { method: 'DELETE' }).then(
      expectOrdersResponse
    );
  },

  /** 点餐端：我这一桌分享过的菜谱（含审核状态）。 */
  getRecipeSubmissions(): Promise<RecipeSubmissionListResponse> {
    return apiRequest<RecipeSubmissionListResponse>('/api/recipe-submissions').then(
      expectRecipeSubmissionList
    );
  },

  /** 点餐端：粘贴链接/分享文字，让服务端读取并生成菜谱草稿。 */
  createRecipeSubmission(
    input: CreateRecipeSubmissionInput,
    options: { signal?: AbortSignal } = {}
  ): Promise<RecipeSubmissionResponse> {
    return apiRequest<RecipeSubmissionResponse>('/api/recipe-submissions', {
      method: 'POST',
      body: input,
      signal: options.signal
    }).then(expectRecipeSubmission);
  },

  /** 后厨：所有分享菜谱，待审核排在前面。 */
  getAdminRecipeSubmissions(): Promise<RecipeSubmissionListResponse> {
    return apiRequest<RecipeSubmissionListResponse>(
      '/api/admin/recipe-submissions'
    ).then(expectRecipeSubmissionList);
  },

  /** 后厨：退回一条还没审核的分享。 */
  rejectRecipeSubmission(
    submissionId: string,
    note = ''
  ): Promise<RecipeSubmissionResponse> {
    return apiRequest<RecipeSubmissionResponse>(
      `/api/admin/recipe-submissions/${encodeURIComponent(submissionId)}/reject`,
      {
        method: 'POST',
        body: { note }
      }
    ).then(expectRecipeSubmission);
  },

  createDish(input: CreateDishInput): Promise<MenuResponse> {
    return apiRequest<MenuResponse>('/api/menu/dishes', {
      method: 'POST',
      body: input
    }).then(expectMenuResponse);
  },

  updateDish(dishId: string, input: UpdateDishInput): Promise<MenuResponse> {
    return apiRequest<MenuResponse>(
      `/api/menu/dishes/${encodeURIComponent(dishId)}`,
      {
        method: 'PATCH',
        body: input
      }
    ).then(expectMenuResponse);
  },

  deleteDish(dishId: string): Promise<MenuResponse> {
    return apiRequest<MenuResponse>(
      `/api/menu/dishes/${encodeURIComponent(dishId)}`,
      { method: 'DELETE' }
    ).then(expectMenuResponse);
  },

  createCategory(input: CreateCategoryInput): Promise<MenuResponse> {
    return apiRequest<MenuResponse>('/api/menu/categories', {
      method: 'POST',
      body: input
    }).then(expectMenuResponse);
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
    ).then(expectMenuResponse);
  },

  deleteCategory(categoryId: string): Promise<MenuResponse> {
    return apiRequest<MenuResponse>(
      `/api/menu/categories/${encodeURIComponent(categoryId)}`,
      { method: 'DELETE' }
    ).then(expectMenuResponse);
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
  },

  /** 点餐端：输入需求，让 AI 从当前菜单里推荐菜品。 */
  recommendDishes(
    requirements: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<AiRecommendResponse> {
    return apiRequest<AiRecommendResponse>('/api/ai/recommend', {
      method: 'POST',
      body: { requirements },
      signal: options.signal
    }).then((payload) => {
      if (
        !payload ||
        payload.ok !== true ||
        typeof payload.summary !== 'string' ||
        !Array.isArray(payload.recommendations)
      ) {
        invalidResponse(payload);
      }
      const recommendations = payload.recommendations.filter(
        (item) =>
          item &&
          typeof item.dishId === 'string' &&
          typeof item.reason === 'string'
      );
      if (recommendations.length === 0) invalidResponse(payload);
      return { ...payload, recommendations };
    });
  },

  /* ---------------------------- 管理端成员 ----------------------------- */

  getMembers(): Promise<MemberListResponse> {
    return apiRequest<MemberListResponse>('/api/admin/members');
  },

  createMember(input: {
    name: string;
    isAdmin?: boolean;
    places: MemberPlaceInput[];
  }): Promise<MemberResponse> {
    return apiRequest<MemberResponse>('/api/admin/members', {
      method: 'POST',
      body: input
    });
  },

  updateMember(
    memberId: string,
    input: {
      name?: string;
      isAdmin?: boolean;
      disabled?: boolean;
      places?: MemberPlaceInput[];
    }
  ): Promise<MemberResponse> {
    return apiRequest<MemberResponse>(
      `/api/admin/members/${encodeURIComponent(memberId)}`,
      { method: 'PATCH', body: input }
    );
  },

  resetMemberCode(memberId: string): Promise<MemberResponse> {
    return apiRequest<MemberResponse>(
      `/api/admin/members/${encodeURIComponent(memberId)}/reset-code`,
      { method: 'POST' }
    );
  },

  deleteMember(memberId: string): Promise<{ ok: true }> {
    return apiRequest(`/api/admin/members/${encodeURIComponent(memberId)}`, {
      method: 'DELETE'
    });
  },

  /* ---------------------------- 管理端访问码 --------------------------- */

  getAccessOverview(): Promise<AccessOverviewResponse> {
    return apiRequest<AccessOverviewResponse>('/api/access/overview');
  },

  createAccessTable(input: {
    name: string;
    emoji?: string;
  }): Promise<{ ok: true; table: { id: string; name: string; emoji: string } }> {
    return apiRequest('/api/access/tables', { method: 'POST', body: input });
  },

  updateAccessTable(
    tableId: string,
    input: { name?: string; emoji?: string }
  ): Promise<{ ok: true; table: { id: string; name: string; emoji: string } }> {
    return apiRequest(`/api/access/tables/${encodeURIComponent(tableId)}`, {
      method: 'PATCH',
      body: input
    });
  },

  deleteAccessTable(tableId: string): Promise<{ ok: true }> {
    return apiRequest(`/api/access/tables/${encodeURIComponent(tableId)}`, {
      method: 'DELETE'
    });
  },

  updateAccessSettings(hours: number): Promise<AccessSettingsResponse> {
    return apiRequest<AccessSettingsResponse>('/api/access/settings', {
      method: 'PATCH',
      body: { tempCodeDefaultHours: hours }
    });
  },

  createAccessCode(input: {
    tableId: string;
    kind: AccessCodeKind;
    label?: string;
    durationHours?: number;
  }): Promise<AccessCodeResponse> {
    return apiRequest<AccessCodeResponse>('/api/access/codes', {
      method: 'POST',
      body: input
    });
  },

  deleteAccessCode(codeId: string): Promise<{ ok: true }> {
    return apiRequest(`/api/access/codes/${encodeURIComponent(codeId)}`, {
      method: 'DELETE'
    });
  },

  /* ---------------------------- 点餐端邀请 ----------------------------- */

  getMyCodes(): Promise<MyCodesResponse> {
    return apiRequest<MyCodesResponse>('/api/my/codes');
  },

  createMyCode(input: {
    label?: string;
    durationHours?: number;
  }): Promise<AccessCodeResponse> {
    return apiRequest<AccessCodeResponse>('/api/my/codes', {
      method: 'POST',
      body: input
    });
  },

  deleteMyCode(codeId: string): Promise<{ ok: true }> {
    return apiRequest(`/api/my/codes/${encodeURIComponent(codeId)}`, {
      method: 'DELETE'
    });
  }
} as const;

/** 访问码展示格式：ABCD-EFGH。 */
export function formatAccessCode(code: string): string {
  const normalized = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (normalized.length !== 8) return normalized;
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}
