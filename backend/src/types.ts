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

export interface Order {
  id: string;
  number: number;
  tableId: string;
  tableName?: string;
  items: OrderItem[];
  note: string;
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
  ingredients: DishIngredient[];
  calories: number;
  steps: string[];
}
