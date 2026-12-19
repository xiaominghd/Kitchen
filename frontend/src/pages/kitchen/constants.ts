import type { OrderStatus } from '../../types';
import type { IconName } from './icons';

export const ACTIVE_STATUSES: readonly OrderStatus[] = ['pending', 'accepted', 'cooking'];

export function isActiveStatus(status: OrderStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

export const STATUS_LABEL: Record<OrderStatus, string> = {
  pending: '待接单',
  accepted: '已接单',
  cooking: '烹饪中',
  done: '已开饭',
  cancelled: '已取消'
};

/** 历史订单最多展示 30 条，与旧接单页一致。 */
export const HISTORY_LIMIT = 30;

export const MENU_CATEGORY_ALL = 'all';

export const HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** 旧接单页的 6 套配色。 */
export const COLOR_PRESETS: ReadonlyArray<{ name: string; colors: [string, string] }> = [
  { name: '番茄暖橙', colors: ['#FFE0D1', '#F3A27B'] },
  { name: '焦糖奶黄', colors: ['#FFE8C7', '#EDB35A'] },
  { name: '清爽青绿', colors: ['#E3F0D5', '#9DBB84'] },
  { name: '海盐薄荷', colors: ['#DDF0E8', '#86BFAE'] },
  { name: '莓果甜粉', colors: ['#FBE4E8', '#F2A9B7'] },
  { name: '紫薯暮色', colors: ['#E9E0F5', '#B69CD8'] }
];

export const QUICK_EMOJI = [
  '🍅',
  '🍗',
  '🥘',
  '🥦',
  '🍜',
  '🥟',
  '🍤',
  '🍲',
  '🍳',
  '🍓',
  '🥣',
  '🍚',
  '🍄',
  '🥕',
  '🥬',
  '🫑'
];

export const CATEGORY_EMOJI = ['🍚', '🥬', '🥣', '🍜', '🍓', '🍗', '🥘', '🍳', '🍲', '🥟'];

/* 表单字段上限，与 backend/src/services/menu.ts 的校验保持一致。 */
export const MAX_DISH_NAME = 30;
export const MAX_DISH_EMOJI = 16;
export const MAX_DESCRIPTION = 200;
export const MAX_TAG = 20;
export const MAX_DIFFICULTY = 12;
export const MAX_MINUTES = 240;
export const MAX_INGREDIENTS = 20;
export const MAX_INGREDIENT_NAME = 30;
export const MAX_INGREDIENT_AMOUNT = 30;
export const MAX_STEPS = 20;
export const MAX_STEP_LENGTH = 500;
export const MAX_CALORIES = 5000;
export const MAX_CATEGORY_NAME = 16;

export interface PrimaryAction {
  action: 'accept' | 'start' | 'finish';
  /** 与旧页面的 data-action 保持一致。 */
  dataAction: 'accept-order' | 'start-order' | 'finish-order';
  label: string;
  iconName: IconName;
}

export const PRIMARY_ACTIONS: Partial<Record<OrderStatus, PrimaryAction>> = {
  pending: { action: 'accept', dataAction: 'accept-order', label: '接单', iconName: 'check' },
  accepted: { action: 'start', dataAction: 'start-order', label: '开始做饭', iconName: 'flame' },
  cooking: { action: 'finish', dataAction: 'finish-order', label: '开饭', iconName: 'bell' }
};
