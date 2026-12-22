/**
 * 小两口食堂 v4 · 共享 API 类型
 *
 * 契约来源：docs/v4-fullstack-architecture.md（第 4 节 API 契约）
 * 前端只通过 /api 与 /uploads 和后端通信，不直接读取 JSON，也不连接数据库。
 *
 * 如果后端契约调整，请优先更新本文件；页面组件只从本文件导入类型。
 */

/* -------------------------------------------------------------------------- */
/* 菜单                                                                        */
/* -------------------------------------------------------------------------- */

export interface Category {
  id: string;
  name: string;
  emoji: string;
}

/** 菜品配料；amount 可以为空字符串（没有用量）。 */
export interface DishIngredient {
  name: string;
  amount: string;
}

/** 提交表单时可省略 amount，后端会规范化为字符串。 */
export interface DishIngredientInput {
  name: string;
  amount?: string;
}

export interface Dish {
  id: string;
  name: string;
  emoji: string;
  /** 所属分类 id（对应 Category.id）。 */
  category: string;
  description: string;
  tag: string;
  minutes: number;
  difficulty: string;
  /** 两个十六进制颜色，用于列表封面/默认 Logo 背景。 */
  colors: [string, string];
  /** 上传图片路径（/uploads/dishes/<文件名>）；null 表示使用前端默认 Logo 封面。 */
  image: string | null;
  ingredients: DishIngredient[];
  /** 每份大约多少千卡；未知为 null（不要显示成 0）。 */
  calories: number | null;
}

/** 后厨详情/编辑使用的菜品，包含做法步骤；点餐端菜单接口不返回 steps。 */
export interface KitchenDish extends Dish {
  steps: string[];
}

export interface MenuSnapshot {
  categories: Category[];
  dishes: Dish[];
}

/** 菜品新增/编辑的请求体（PATCH 时可只传要修改的字段）。 */
export interface DishFieldsInput {
  name?: string;
  emoji?: string;
  category?: string;
  description?: string;
  tag?: string;
  minutes?: number;
  difficulty?: string;
  colors?: [string, string];
  ingredients?: DishIngredientInput[];
  calories?: number | null;
  /** 后厨做法步骤；点餐端不展示。 */
  steps?: string[];
  /**
   * 上传/替换图片：data URL（image/jpeg、image/png、image/webp）。
   * 不要直接提交 image 字段，服务端只接受 imageData / removeImage。
   */
  imageData?: string;
  /** 移除当前图片（恢复默认 Logo）。imageData 与 removeImage 不能同时提交。 */
  removeImage?: boolean;
}

export interface CreateDishInput extends DishFieldsInput {
  name: string;
  category: string;
  /** 从分享菜谱上架时携带；服务端会创建菜品并把分享记录标记为已上架。 */
  recipeSubmissionId?: string;
}

export type UpdateDishInput = DishFieldsInput;

export interface CategoryFieldsInput {
  name?: string;
  emoji?: string;
}

export interface CreateCategoryInput extends CategoryFieldsInput {
  name: string;
}

export type UpdateCategoryInput = CategoryFieldsInput;

/* -------------------------------------------------------------------------- */
/* 订单                                                                        */
/* -------------------------------------------------------------------------- */

export type OrderStatus = 'pending' | 'accepted' | 'cooking' | 'done' | 'cancelled';
export type CancelledBy = 'chef' | 'customer';
export type ServeAfterMinutes = 0 | 30 | 60 | 90 | 120;

export interface OrderItem {
  /** 菜品 id（下单时的快照 id）。 */
  id: string;
  name: string;
  emoji: string;
  minutes: number;
  /** 1–9 份。 */
  qty: number;
}

export interface OrderPhoto {
  id: string;
  /** 需要点餐会话或后厨会话才能读取的图片地址。 */
  url: string;
}

export interface Order {
  id: string;
  number: number;
  /** 这一单属于哪个点餐的地方。 */
  tableId: string;
  tableName?: string;
  /** 下单人的名字快照；旧订单可能没有。 */
  orderedByName?: string;
  orderedByUserId?: string;
  items: OrderItem[];
  note: string;
  /** 订单名称，可为空；可由 AI 起名后保存。 */
  title: string;
  /** 1–5 星；没有评分为 null。 */
  rating: number | null;
  /** 简短用餐记录。 */
  review: string;
  photos: OrderPhoto[];
  serveAfterMinutes: ServeAfterMinutes;
  status: OrderStatus;
  createdAt: string;
  updatedAt: string;
  acceptedAt?: string;
  cookingAt?: string;
  doneAt?: string;
  cancelledAt?: string;
  cancelledBy?: CancelledBy;
  cancelReason?: string;
  lastAddedAt?: string;
}

/** 创建订单/加菜时的商品项。 */
export interface OrderItemInput {
  id: string;
  qty: number;
}

export interface CreateOrderInput {
  items: OrderItemInput[];
  /** 最多 200 字；省略时后端按空字符串处理。 */
  note?: string;
  /** 省略时后端按 0 处理。 */
  serveAfterMinutes?: ServeAfterMinutes;
}

export interface AddOrderItemsInput {
  items: OrderItemInput[];
}

export type OrderAction = 'accept' | 'start' | 'finish' | 'cancel';

export type UpdateOrderInput =
  | { action: 'accept' | 'start' | 'finish' }
  | {
      action: 'cancel';
      /** 取消原因，最多 200 字。 */
      reason?: string;
      /** 取消方；点餐页传 customer，接单页传 chef。 */
      by?: CancelledBy;
    };

export interface OrderRecordUpdateInput {
  title?: string;
  rating?: number | null;
  review?: string;
}

/* -------------------------------------------------------------------------- */
/* AI                                                                          */
/* -------------------------------------------------------------------------- */

export interface AiDishInput {
  name: string;
  description?: string;
  categoryName?: string;
  tag?: string;
  difficulty?: string;
  minutes?: number;
}

export interface AiDishDetails {
  description: string;
  ingredients: DishIngredient[];
  calories: number;
  steps: string[];
}

export interface OrderTitleSuggestionResponse extends ApiSuccess {
  title: string;
}

export interface AiRecommendation {
  dishId: string;
  reason: string;
}

export interface AiRecommendResponse extends ApiSuccess {
  summary: string;
  recommendations: AiRecommendation[];
}

/* -------------------------------------------------------------------------- */
/* API 响应                                                                    */
/* -------------------------------------------------------------------------- */

export interface ApiSuccess {
  ok: true;
}

export interface ApiErrorPayload {
  ok: false;
  error: string;
  code?: string;
}

export interface MenuResponse extends ApiSuccess, MenuSnapshot {
  serverTime: string;
}

/** 后厨单个菜品详情（包含做法）。 */
export interface KitchenDishResponse extends ApiSuccess {
  dish: KitchenDish;
}

export interface StateResponse extends ApiSuccess {
  orders: Order[];
  serverTime: string;
}

export interface HealthResponse extends ApiSuccess {
  serverTime: string;
  db?: {
    status: 'up' | 'down';
  };
}

/** POST /api/orders、POST /api/orders/:id/items、PATCH /api/orders/:id 的成功响应。 */
export interface OrderResponse extends ApiSuccess {
  order: Order;
  orders: Order[];
  serverTime: string;
}

/** DELETE /api/orders/history 的成功响应。 */
export interface OrdersResponse extends ApiSuccess {
  orders: Order[];
  serverTime: string;
}

export interface AiStatusResponse extends ApiSuccess {
  provider: 'deepseek';
  enabled: boolean;
  configured: boolean;
  model: string;
}

export interface AiDishDetailsResponse extends ApiSuccess, AiDishDetails {}

/* -------------------------------------------------------------------------- */
/* 用户分享的菜谱与后厨审核                                                     */
/* -------------------------------------------------------------------------- */

export type RecipeSubmissionStatus = 'pending_review' | 'published' | 'rejected';

export interface RecipeSubmission {
  id: string;
  tableId: string;
  tableName: string;
  sourceUrl: string;
  sourceSite: string;
  sourceTitle: string;
  sourceExcerpt: string;
  userNote: string;
  importWarning: string;
  status: RecipeSubmissionStatus;
  name: string;
  emoji: string;
  category: string | null;
  description: string;
  tag: string;
  difficulty: string;
  minutes: number;
  colors: [string, string];
  ingredients: DishIngredient[];
  calories: number | null;
  steps: string[];
  reviewNote: string;
  publishedDishId: string | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
}

export interface CreateRecipeSubmissionInput {
  /** 网页链接，或 App 里复制出来的整段分享文字。 */
  source: string;
  /** 给大厨的一句话补充说明。 */
  note?: string;
}

export interface RecipeSubmissionResponse extends ApiSuccess {
  submission: RecipeSubmission;
}

export interface RecipeSubmissionListResponse extends ApiSuccess {
  submissions: RecipeSubmission[];
}

/* -------------------------------------------------------------------------- */
/* 入口、访问码与权限                                                           */
/* -------------------------------------------------------------------------- */

export interface AccessTable {
  id: string;
  name: string;
  emoji: string;
  position?: number;
}

export type AccessCodeKind = 'long' | 'temp';
export type IdentityCodeKind = AccessCodeKind | 'personal';
export type OrderRole = 'member' | 'guest';

export interface AccessCodeInfo {
  id: string;
  tableId: string;
  tableName: string;
  /** 8 位访问码（服务端不带连字符，展示时格式化）。 */
  code: string;
  label: string;
  kind: AccessCodeKind;
  /** 长期码为 null；临时码为过期时间。 */
  expiresAt: string | null;
  createdAt: string;
  createdBy: 'admin' | 'member';
  expired: boolean;
}

export interface AccessSettings {
  tempCodeDefaultHours: number;
}

export interface OrderIdentity {
  tableId: string;
  tableName: string;
  tableEmoji: string;
  role: OrderRole;
  codeId: string | null;
  codeKind: IdentityCodeKind;
  codeLabel: string;
  userId: string | null;
  userName: string | null;
  /** 全局主理人：能管理成员、菜单、访问码和所有地方。 */
  isAdmin: boolean;
  /** 在当前这个地方同时也是大厨。 */
  isChef: boolean;
  /** 这个账号在任意地方可进后厨（或本身是主理人）。 */
  kitchenAccess: boolean;
  expiresAt: string;
  codeExpiresAt: string | null;
}

export interface AdminAuthState {
  configured: boolean;
  authenticated: boolean;
}

export interface KitchenSession {
  /** 当前账号能不能进入后厨工作台（主理人、旧管理密码或任一地方的大厨）。 */
  allowed: boolean;
  /** 是否拥有主理人级别的管理权限。 */
  isAdmin: boolean;
  /** 可处理的地方；主理人为全部，大厨仅自己负责的地方。 */
  places: AccessTable[];
}

export interface SessionResponse extends ApiSuccess {
  admin: AdminAuthState;
  order: OrderIdentity | null;
  kitchen: KitchenSession;
}

export interface MemberPlace {
  tableId: string;
  tableName: string;
  tableEmoji: string;
  isChef: boolean;
}

export interface MemberInfo {
  id: string;
  name: string;
  code: string;
  isAdmin: boolean;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
  places: MemberPlace[];
}

export interface MemberListResponse extends ApiSuccess {
  tables: AccessTable[];
  members: MemberInfo[];
}

export interface MemberResponse extends ApiSuccess {
  member: MemberInfo;
}

export interface MemberPlaceInput {
  tableId: string;
  isChef: boolean;
}

/** 入口页可公开看到的地方列表。 */
export interface EntryTablesResponse extends ApiSuccess {
  tables: AccessTable[];
}

export interface RedeemResponse extends ApiSuccess {
  order: OrderIdentity;
}

export interface AdminAuthResponse extends ApiSuccess {
  admin: AdminAuthState;
}

export interface AccessOverviewResponse extends ApiSuccess {
  tables: Array<AccessTable & { codes: AccessCodeInfo[] }>;
  settings: AccessSettings;
}

export interface AccessCodeResponse extends ApiSuccess {
  code: AccessCodeInfo;
}

export interface AccessSettingsResponse extends ApiSuccess {
  settings: AccessSettings;
}

export interface MyCodesResponse extends ApiSuccess {
  codes: AccessCodeInfo[];
  settings: AccessSettings;
}

/* -------------------------------------------------------------------------- */
/* SSE                                                                         */
/* -------------------------------------------------------------------------- */

export type ServerEventName = 'orders' | 'menu';

/** SSE event: orders */
export interface OrdersEventPayload {
  orders: Order[];
  serverTime: string;
}

/** SSE event: menu */
export interface MenuEventPayload extends MenuSnapshot {
  serverTime: string;
}

export interface ServerEventPayloadMap {
  orders: OrdersEventPayload;
  menu: MenuEventPayload;
}

export type ServerEventPayload<K extends ServerEventName = ServerEventName> =
  ServerEventPayloadMap[K];

export type ServerEventHandlers = {
  [K in ServerEventName]?: (payload: ServerEventPayloadMap[K]) => void;
};

/** idle 表示尚未启用订阅；connecting/online/offline 对应当前 EventSource 连接状态。 */
export type ServerConnectionState = 'idle' | 'connecting' | 'online' | 'offline';
