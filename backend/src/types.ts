export interface MenuCategory {
  id: string;
  name: string;
  emoji: string;
}

export interface DishIngredient {
  name: string;
  amount: string;
}

export interface Dish {
  id: string;
  name: string;
  emoji: string;
  category: string;
  description: string;
  tag: string;
  minutes: number;
  difficulty: string;
  colors: string[];
  image: string | null;
  ingredients: DishIngredient[];
  calories: number | null;
}

/** 后厨编辑/详情使用的菜品，包含做法步骤；点餐端菜单接口不返回 steps。 */
export interface KitchenDish extends Dish {
  steps: string[];
}

export interface MenuSnapshot {
  categories: MenuCategory[];
  dishes: Dish[];
}

export type OrderStatus = 'pending' | 'accepted' | 'cooking' | 'done' | 'cancelled';
export type CancelledBy = 'chef' | 'customer';

export interface OrderItem {
  id: string;
  name: string;
  emoji: string;
  minutes: number;
  qty: number;
}

export interface OrderPhoto {
  id: string;
  url: string;
}

export interface Order {
  id: string;
  number: number;
  tableId: string;
  tableName?: string;
  /** 下单人的名字快照；旧订单或无法识别时为 undefined。 */
  orderedByName?: string;
  orderedByUserId?: string;
  items: OrderItem[];
  note: string;
  title: string;
  rating: number | null;
  review: string;
  photos: OrderPhoto[];
  serveAfterMinutes: number;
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

export interface AiDishInput {
  name: string;
  description: string;
  categoryName: string;
  tag: string;
  difficulty: string;
  minutes?: number;
}

export interface AiDishDetails {
  description: string;
  ingredients: DishIngredient[];
  calories: number;
  steps: string[];
}

/** 从网页链接整理的菜谱草稿；categoryName 会映射到现有分类，不存在的分类不自动创建。 */
export interface AiRecipeDraft {
  name: string;
  emoji: string;
  description: string;
  categoryName: string;
  tag: string;
  difficulty: string;
  minutes: number;
  ingredients: DishIngredient[];
  calories: number | null;
  steps: string[];
}

export interface AiRecipeImportInput {
  title: string;
  description: string;
  body: string;
  shareText: string;
  note: string;
  categories: string[];
}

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
  colors: string[];
  ingredients: DishIngredient[];
  calories: number | null;
  steps: string[];
  reviewNote: string;
  publishedDishId: string | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
}

export interface AiRecommendation {
  dishId: string;
  reason: string;
}

export interface AiRecommendationsResult {
  summary: string;
  recommendations: AiRecommendation[];
}
