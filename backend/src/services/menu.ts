import crypto from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { httpError } from '../errors';
import { assertWellFormedText, isWellFormedIdentifier } from '../validation';
import type { Logger } from '../logger';
import type { Dish, DishIngredient, KitchenDish, MenuCategory, MenuSnapshot } from '../types';
import { withTransaction } from '../db/transaction';
import {
  cleanupUnreferencedImage,
  parseImageDataUrl,
  removeImageUrlBestEffort,
  saveDishImage,
  type ParsedImage
} from './images';

const RESERVED_CATEGORY_ID = 'all';
const DEFAULT_EMOJI = '🍽️';
const DEFAULT_CATEGORY_EMOJI = '🍚';
const DEFAULT_COLORS = ['#FFE4D5', '#F4A983'];
const DEFAULT_DIFFICULTY = '简单';
// API 保持旧规则：新菜品未传 minutes 时为 10 分钟；数据库列默认值为 v4 架构规定的 30，
// 迁移脚本对缺失/非法旧 minutes 同样回退到旧默认值 10。
const DEFAULT_MINUTES = 10;

const MAX_DISH_NAME = 30;
const MAX_CATEGORY_NAME = 16;
const MAX_DESCRIPTION = 200;
const MAX_TAG = 20;
const MAX_EMOJI = 16;
const MAX_DIFFICULTY = 12;
const MAX_INGREDIENTS = 20;
const MAX_INGREDIENT_NAME = 30;
const MAX_INGREDIENT_AMOUNT = 30;
const MAX_STEPS = 20;
const MAX_STEP_LENGTH = 500;
const MAX_CALORIES = 5000;

const COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

type ImageInstruction =
  | { kind: 'none' }
  | { kind: 'remove' }
  | { kind: 'set'; image: ParsedImage };

interface BuildDishResult {
  dish: KitchenDish;
  image: ImageInstruction;
}

interface CategoryRow {
  id: string;
  name: string;
  emoji: string;
}

interface DishRow {
  id: string;
  name: string;
  emoji: string;
  category: string;
  description: string;
  tag: string;
  minutes: number;
  difficulty: string;
  colors: unknown;
  image: string | null;
  ingredients: unknown;
  calories: number | null;
  steps: unknown;
  position: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(object: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function readText(
  value: unknown,
  options: { label: string; max: number; required?: boolean; fallback?: string; code: string }
): string {
  if (value === undefined || value === null) {
    if (options.required) {
      throw httpError(400, `${options.label}不能为空。`, options.code);
    }
    return options.fallback ?? '';
  }
  if (typeof value !== 'string') {
    throw httpError(400, `${options.label}格式不正确。`, options.code);
  }
  const text = value.trim();
  assertWellFormedText(text, options.label, options.code);
  if (options.required && !text) {
    throw httpError(400, `${options.label}不能为空。`, options.code);
  }
  if (text.length > options.max) {
    throw httpError(400, `${options.label}最多 ${options.max} 个字。`, options.code);
  }
  return text;
}

function readMinutes(value: unknown): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN;
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 240) {
    throw httpError(400, '做菜时间需要是 1 到 240 之间的整数分钟。', 'BAD_MINUTES');
  }
  return numeric;
}

function readColors(value: unknown): string[] {
  if (!Array.isArray(value) || value.length !== 2) {
    throw httpError(400, '配色需要是两个合法的十六进制颜色。', 'BAD_COLORS');
  }
  return value.map((color) => {
    if (typeof color !== 'string' || !COLOR_PATTERN.test(color.trim())) {
      throw httpError(400, '配色需要是两个合法的十六进制颜色。', 'BAD_COLORS');
    }
    return color.trim();
  });
}

function readCategoryId(categoryIds: Set<string>, value: unknown): string {
  if (value === undefined || value === null) {
    throw httpError(400, '请选择分类。', 'CATEGORY_REQUIRED');
  }
  if (typeof value !== 'string') {
    throw httpError(400, '分类格式不正确。', 'BAD_CATEGORY');
  }
  const categoryId = value.trim();
  if (!categoryId) {
    throw httpError(400, '请选择分类。', 'CATEGORY_REQUIRED');
  }
  if (!categoryIds.has(categoryId)) {
    throw httpError(400, '分类不存在，请重新选择。', 'CATEGORY_NOT_FOUND');
  }
  return categoryId;
}

function readIngredients(value: unknown): DishIngredient[] {
  if (!Array.isArray(value)) {
    throw httpError(400, '配料格式不正确。', 'BAD_INGREDIENTS');
  }
  if (value.length > MAX_INGREDIENTS) {
    throw httpError(400, `配料最多 ${MAX_INGREDIENTS} 项。`, 'BAD_INGREDIENTS');
  }

  return value.map((raw) => {
    if (!isPlainObject(raw)) {
      throw httpError(400, '配料格式不正确。', 'BAD_INGREDIENTS');
    }
    const name = readText(raw.name, {
      label: '配料名称',
      max: MAX_INGREDIENT_NAME,
      required: true,
      code: 'BAD_INGREDIENTS'
    });
    const amount = readText(raw.amount, {
      label: '配料用量',
      max: MAX_INGREDIENT_AMOUNT,
      code: 'BAD_INGREDIENTS'
    });
    return { name, amount };
  });
}

function readCalories(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;

  const numeric = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > MAX_CALORIES) {
    throw httpError(400, `热量需要是 0 到 ${MAX_CALORIES} 之间的整数（千卡/份），未知请留空。`, 'BAD_CALORIES');
  }
  return numeric;
}

function readSteps(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw httpError(400, '做法格式不正确。', 'BAD_STEPS');
  }
  if (value.length > MAX_STEPS) {
    throw httpError(400, `做法最多 ${MAX_STEPS} 步。`, 'BAD_STEPS');
  }
  return value.map((step) => {
    if (typeof step !== 'string') {
      throw httpError(400, '做法格式不正确。', 'BAD_STEPS');
    }
    const text = step.trim();
    assertWellFormedText(text, '做法', 'BAD_STEPS');
    if (!text) {
      throw httpError(400, '每一步做法不能为空。', 'BAD_STEPS');
    }
    if (text.length > MAX_STEP_LENGTH) {
      throw httpError(400, `每一步做法最多 ${MAX_STEP_LENGTH} 个字。`, 'BAD_STEPS');
    }
    return text;
  });
}

function readRecipeSubmissionId(input: unknown): string | null {
  if (!isPlainObject(input) || !hasOwn(input, 'recipeSubmissionId')) return null;
  const value = input.recipeSubmissionId;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.trim()) {
    throw httpError(400, '菜谱分享 id 格式不正确。', 'BAD_RECIPE_SUBMISSION_ID');
  }
  const id = value.trim();
  if (!isWellFormedIdentifier(id)) {
    throw httpError(400, '菜谱分享 id 格式不正确。', 'BAD_RECIPE_SUBMISSION_ID');
  }
  return id;
}

function readImageInstruction(input: Record<string, unknown>): ImageInstruction {
  if (hasOwn(input, 'image')) {
    throw httpError(400, '图片只能通过 imageData 上传或 removeImage 移除，不能直接设置 image。', 'IMAGE_FIELD_FORBIDDEN');
  }

  const hasImageData = hasOwn(input, 'imageData');
  const hasRemoveImage = hasOwn(input, 'removeImage');
  if (hasImageData && hasRemoveImage) {
    throw httpError(400, 'imageData 与 removeImage 不能同时提交。', 'IMAGE_CONTROL_CONFLICT');
  }

  if (hasImageData) {
    return { kind: 'set', image: parseImageDataUrl(input.imageData) };
  }
  if (hasRemoveImage) {
    if (typeof input.removeImage !== 'boolean') {
      throw httpError(400, 'removeImage 必须是布尔值。', 'BAD_IMAGE_CONTROL');
    }
    return input.removeImage ? { kind: 'remove' } : { kind: 'none' };
  }
  return { kind: 'none' };
}

function buildDish(
  categories: Set<string>,
  input: unknown,
  existing: KitchenDish | null
): BuildDishResult {
  if (!isPlainObject(input)) {
    throw httpError(400, '菜品信息格式不正确。', 'BAD_DISH');
  }

  const dish: KitchenDish = existing
    ? {
        ...existing,
        colors: [...existing.colors],
        ingredients: existing.ingredients.map((item) => ({ ...item })),
        steps: [...existing.steps]
      }
    : {
        id: `dish_${crypto.randomUUID()}`,
        name: '',
        emoji: DEFAULT_EMOJI,
        category: '',
        description: '',
        tag: '',
        minutes: DEFAULT_MINUTES,
        difficulty: DEFAULT_DIFFICULTY,
        colors: [...DEFAULT_COLORS],
        image: null,
        ingredients: [],
        calories: null,
        steps: []
      };

  if (hasOwn(input, 'id') && input.id !== undefined && input.id !== null) {
    if (typeof input.id !== 'string') {
      throw httpError(400, '菜品 id 格式不正确。', 'BAD_DISH_ID');
    }
    if (existing && input.id.trim() !== existing.id) {
      throw httpError(400, '菜品 id 不能修改。', 'DISH_ID_IMMUTABLE');
    }
    // 新增时忽略客户端传入的 id，统一由服务端生成。
  }

  if (!existing || hasOwn(input, 'name')) {
    dish.name = readText(input.name, {
      label: '菜名',
      max: MAX_DISH_NAME,
      required: true,
      code: 'BAD_DISH_NAME'
    });
  }

  if (hasOwn(input, 'emoji')) {
    const emoji = readText(input.emoji, {
      label: '表情符号',
      max: MAX_EMOJI,
      fallback: DEFAULT_EMOJI,
      code: 'BAD_EMOJI'
    });
    dish.emoji = emoji || DEFAULT_EMOJI;
  }

  if (!existing || hasOwn(input, 'category')) {
    dish.category = readCategoryId(categories, input.category);
  }

  if (hasOwn(input, 'description')) {
    dish.description = readText(input.description, {
      label: '菜品描述',
      max: MAX_DESCRIPTION,
      fallback: '',
      code: 'BAD_DESCRIPTION'
    });
  }

  if (hasOwn(input, 'tag')) {
    dish.tag = readText(input.tag, {
      label: '菜品标签',
      max: MAX_TAG,
      fallback: '',
      code: 'BAD_TAG'
    });
  }

  if (hasOwn(input, 'minutes')) {
    dish.minutes = readMinutes(input.minutes);
  }

  if (hasOwn(input, 'difficulty')) {
    const difficulty = readText(input.difficulty, {
      label: '难度',
      max: MAX_DIFFICULTY,
      fallback: DEFAULT_DIFFICULTY,
      code: 'BAD_DIFFICULTY'
    });
    dish.difficulty = difficulty || DEFAULT_DIFFICULTY;
  }

  if (hasOwn(input, 'colors')) {
    dish.colors = readColors(input.colors);
  }

  if (hasOwn(input, 'ingredients')) {
    dish.ingredients = readIngredients(input.ingredients);
  }
  if (hasOwn(input, 'calories')) {
    dish.calories = readCalories(input.calories);
  }
  if (hasOwn(input, 'steps')) {
    dish.steps = readSteps(input.steps);
  }

  const imageInstruction = readImageInstruction(input);
  if (imageInstruction.kind === 'remove') {
    dish.image = null;
  }

  return { dish, image: imageInstruction };
}

function buildCategory(input: unknown, existing: MenuCategory | null): MenuCategory {
  if (!isPlainObject(input)) {
    throw httpError(400, '分类信息格式不正确。', 'BAD_CATEGORY');
  }

  const category: MenuCategory = existing
    ? { ...existing }
    : {
        id: `cat_${crypto.randomUUID()}`,
        name: '',
        emoji: DEFAULT_CATEGORY_EMOJI
      };

  if (hasOwn(input, 'id') && input.id !== undefined && input.id !== null) {
    if (typeof input.id !== 'string') {
      throw httpError(400, '分类 id 格式不正确。', 'BAD_CATEGORY_ID');
    }
    const requestedId = input.id.trim();
    if (requestedId === RESERVED_CATEGORY_ID) {
      throw httpError(400, '分类不能使用保留的 id「all」。', 'CATEGORY_ID_RESERVED');
    }
    if (existing && requestedId !== existing.id) {
      throw httpError(400, '分类 id 不能修改。', 'CATEGORY_ID_IMMUTABLE');
    }
  }

  if (!existing || hasOwn(input, 'name')) {
    category.name = readText(input.name, {
      label: '分类名',
      max: MAX_CATEGORY_NAME,
      required: true,
      code: 'BAD_CATEGORY_NAME'
    });
  }

  if (hasOwn(input, 'emoji')) {
    const emoji = readText(input.emoji, {
      label: '分类表情',
      max: MAX_EMOJI,
      fallback: DEFAULT_CATEGORY_EMOJI,
      code: 'BAD_CATEGORY_EMOJI'
    });
    category.emoji = emoji || DEFAULT_CATEGORY_EMOJI;
  }

  return category;
}

function asColors(value: unknown): string[] {
  if (!Array.isArray(value) || value.length !== 2 || !value.every((item) => typeof item === 'string')) {
    return [...DEFAULT_COLORS];
  }
  return value as string[];
}

function asIngredients(value: unknown): DishIngredient[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => isPlainObject(item) && typeof item.name === 'string')
    .map((item) => ({
      name: item.name as string,
      amount: typeof item.amount === 'string' ? item.amount : ''
    }));
}

function asSteps(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function mapDishRow(row: DishRow): Dish {
  return {
    id: row.id,
    name: row.name,
    emoji: row.emoji,
    category: row.category,
    description: row.description,
    tag: row.tag,
    minutes: row.minutes,
    difficulty: row.difficulty,
    colors: asColors(row.colors),
    image: row.image,
    ingredients: asIngredients(row.ingredients),
    calories: row.calories
  };
}

function mapKitchenDishRow(row: DishRow): KitchenDish {
  return {
    ...mapDishRow(row),
    steps: asSteps(row.steps)
  };
}

const DISH_COLUMNS = `
  id, name, emoji, category_id AS category, description, tag, minutes, difficulty,
  colors, image, ingredients, calories, position
`;

const KITCHEN_DISH_COLUMNS = `
  id, name, emoji, category_id AS category, description, tag, minutes, difficulty,
  colors, image, ingredients, calories, steps, position
`;

async function readMenu(client: PoolClient): Promise<MenuSnapshot> {
  const [categoriesResult, dishesResult] = await Promise.all([
    client.query<CategoryRow>(
      'SELECT id, name, emoji FROM categories ORDER BY position ASC, id ASC'
    ),
    client.query<DishRow>(
      `SELECT ${DISH_COLUMNS} FROM dishes ORDER BY position ASC, id ASC`
    )
  ]);

  return {
    categories: categoriesResult.rows.map((row) => ({ id: row.id, name: row.name, emoji: row.emoji })),
    dishes: dishesResult.rows.map(mapDishRow)
  };
}

async function loadCategoryIds(client: PoolClient, forShare = false): Promise<Set<string>> {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM categories ORDER BY position ASC, id ASC${forShare ? ' FOR SHARE' : ''}`
  );
  return new Set(result.rows.map((row) => row.id));
}

async function loadDishForUpdate(client: PoolClient, id: string): Promise<KitchenDish | null> {
  const result = await client.query<DishRow>(
    `SELECT ${KITCHEN_DISH_COLUMNS} FROM dishes WHERE id = $1 FOR UPDATE`,
    [id]
  );
  if (!result.rows[0]) return null;
  return mapKitchenDishRow(result.rows[0]);
}

export class MenuService {
  private readonly pool: Pool;
  private readonly uploadDir: string;
  private readonly logger: Logger;

  constructor(options: { pool: Pool; uploadDir: string; logger: Logger }) {
    this.pool = options.pool;
    this.uploadDir = options.uploadDir;
    this.logger = options.logger;
  }

  async getMenu(): Promise<MenuSnapshot> {
    return withTransaction(this.pool, (client) => readMenu(client));
  }

  /** 后厨菜品详情：包含做法步骤；只通过后厨会话接口返回。 */
  async getKitchenDish(id: string): Promise<KitchenDish | null> {
    if (!isWellFormedIdentifier(id)) return null;
    return withTransaction(this.pool, async (client) => {
      const result = await client.query<DishRow>(
        `SELECT ${KITCHEN_DISH_COLUMNS} FROM dishes WHERE id = $1`,
        [id]
      );
      if (!result.rows[0]) return null;
      return mapKitchenDishRow(result.rows[0]);
    });
  }

  async createCategory(input: unknown): Promise<MenuSnapshot> {
    return withTransaction(this.pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_menu_write')::bigint)");
      const category = buildCategory(input, null);
      const positionResult = await client.query<{ position: number }>(
        'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM categories'
      );
      await client.query(
        'INSERT INTO categories (id, name, emoji, position) VALUES ($1, $2, $3, $4)',
        [category.id, category.name, category.emoji, positionResult.rows[0].position]
      );
      return readMenu(client);
    });
  }

  async updateCategory(id: string, input: unknown): Promise<MenuSnapshot> {
    if (!isWellFormedIdentifier(id)) {
      throw httpError(404, '没有找到这个分类。', 'CATEGORY_NOT_FOUND');
    }
    return withTransaction(this.pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_menu_write')::bigint)");
      const existingResult = await client.query<CategoryRow>(
        'SELECT id, name, emoji FROM categories WHERE id = $1 FOR UPDATE',
        [id]
      );
      const existing = existingResult.rows[0];
      if (!existing) {
        throw httpError(404, '没有找到这个分类。', 'CATEGORY_NOT_FOUND');
      }
      const category = buildCategory(input, existing);
      await client.query(
        'UPDATE categories SET name = $2, emoji = $3, updated_at = now() WHERE id = $1',
        [category.id, category.name, category.emoji]
      );
      return readMenu(client);
    });
  }

  async deleteCategory(id: string): Promise<MenuSnapshot> {
    if (!isWellFormedIdentifier(id)) {
      throw httpError(404, '没有找到这个分类。', 'CATEGORY_NOT_FOUND');
    }
    return withTransaction(this.pool, async (client) => {
      // 与分类/菜品新增使用同一把事务锁，保证并发删除时“最后一个分类不可删”不会被绕过。
      await client.query("SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_menu_write')::bigint)");
      const existingResult = await client.query<{ id: string }>(
        'SELECT id FROM categories WHERE id = $1 FOR UPDATE',
        [id]
      );
      if (!existingResult.rows[0]) {
        throw httpError(404, '没有找到这个分类。', 'CATEGORY_NOT_FOUND');
      }

      const dishResult = await client.query(
        'SELECT 1 FROM dishes WHERE category_id = $1 LIMIT 1',
        [id]
      );
      if ((dishResult.rowCount ?? 0) > 0) {
        throw httpError(
          409,
          '这个分类下还有菜品，先把菜品移走或删除，再删分类。',
          'CATEGORY_IN_USE'
        );
      }

      const countResult = await client.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM categories');
      if (Number(countResult.rows[0].count) <= 1) {
        throw httpError(409, '至少要保留一个分类。', 'LAST_CATEGORY');
      }

      await client.query('DELETE FROM categories WHERE id = $1', [id]);
      return readMenu(client);
    });
  }

  async createDish(input: unknown): Promise<MenuSnapshot> {
    let newImageUrl: string | null = null;
    const recipeSubmissionId = readRecipeSubmissionId(input);
    try {
      return await withTransaction(this.pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_menu_write')::bigint)");
        const categoryIds = await loadCategoryIds(client, true);
        const built = buildDish(categoryIds, input, null);
        if (recipeSubmissionId) {
          const submission = await client.query<{ status: string }>(
            'SELECT status FROM recipe_submissions WHERE id = $1 FOR UPDATE',
            [recipeSubmissionId]
          );
          if (!submission.rows[0]) {
            throw httpError(404, '没有找到这次菜谱分享。', 'RECIPE_SUBMISSION_NOT_FOUND');
          }
          if (submission.rows[0].status !== 'pending_review') {
            throw httpError(409, '这次分享已经处理过了。', 'RECIPE_SUBMISSION_REVIEWED');
          }
        }
        if (built.image.kind === 'set') {
          newImageUrl = await saveDishImage(this.uploadDir, built.image.image);
          built.dish.image = newImageUrl;
        }

        const positionResult = await client.query<{ position: number }>(
          'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM dishes'
        );
        await client.query(
          `INSERT INTO dishes
            (id, name, emoji, category_id, description, tag, difficulty, minutes, colors,
             image, ingredients, calories, steps, position)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11::jsonb, $12, $13::jsonb, $14)`,
          [
            built.dish.id,
            built.dish.name,
            built.dish.emoji,
            built.dish.category,
            built.dish.description,
            built.dish.tag,
            built.dish.difficulty,
            built.dish.minutes,
            JSON.stringify(built.dish.colors),
            built.dish.image,
            JSON.stringify(built.dish.ingredients),
            built.dish.calories,
            JSON.stringify(built.dish.steps),
            positionResult.rows[0].position
          ]
        );
        if (recipeSubmissionId) {
          await client.query(
            `UPDATE recipe_submissions
             SET status = 'published', published_dish_id = $2, review_note = '',
                 reviewed_at = now(), updated_at = now()
             WHERE id = $1`,
            [recipeSubmissionId, built.dish.id]
          );
        }
        return readMenu(client);
      });
    } catch (error) {
      if (newImageUrl) {
        await removeImageUrlBestEffort(this.uploadDir, newImageUrl, this.logger, '新菜品保存失败，');
      }
      throw error;
    }
  }

  async updateDish(id: string, input: unknown): Promise<MenuSnapshot> {
    if (!isWellFormedIdentifier(id)) {
      throw httpError(404, '没有找到这道菜。', 'DISH_NOT_FOUND');
    }
    let newImageUrl: string | null = null;
    let oldImageToCleanup: string | null = null;
    try {
      const snapshot = await withTransaction(this.pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_menu_write')::bigint)");
        const existing = await loadDishForUpdate(client, id);
        if (!existing) {
          throw httpError(404, '没有找到这道菜。', 'DISH_NOT_FOUND');
        }

        const categoryIds = await loadCategoryIds(client, true);
        const built = buildDish(categoryIds, input, existing);
        if (built.image.kind === 'set') {
          newImageUrl = await saveDishImage(this.uploadDir, built.image.image);
          built.dish.image = newImageUrl;
        }

        await client.query(
          `UPDATE dishes SET
             name = $2,
             emoji = $3,
             category_id = $4,
             description = $5,
             tag = $6,
             difficulty = $7,
             minutes = $8,
             colors = $9::jsonb,
             image = $10,
             ingredients = $11::jsonb,
             calories = $12,
             steps = $13::jsonb,
             updated_at = now()
           WHERE id = $1`,
          [
            id,
            built.dish.name,
            built.dish.emoji,
            built.dish.category,
            built.dish.description,
            built.dish.tag,
            built.dish.difficulty,
            built.dish.minutes,
            JSON.stringify(built.dish.colors),
            built.dish.image,
            JSON.stringify(built.dish.ingredients),
            built.dish.calories,
            JSON.stringify(built.dish.steps)
          ]
        );

        oldImageToCleanup = existing.image && existing.image !== built.dish.image ? existing.image : null;
        return readMenu(client);
      });

      if (oldImageToCleanup) {
        await cleanupUnreferencedImage(
          this.pool,
          this.uploadDir,
          oldImageToCleanup,
          this.logger,
          '替换或移除菜品图片时，'
        );
      }
      return snapshot;
    } catch (error) {
      if (newImageUrl) {
        await removeImageUrlBestEffort(this.uploadDir, newImageUrl, this.logger, '菜品更新失败，');
      }
      throw error;
    }
  }

  async deleteDish(id: string): Promise<MenuSnapshot> {
    if (!isWellFormedIdentifier(id)) {
      throw httpError(404, '没有找到这道菜。', 'DISH_NOT_FOUND');
    }
    let imageToCleanup: string | null = null;
    const snapshot = await withTransaction(this.pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_menu_write')::bigint)");
      const existing = await client.query<{ image: string | null }>(
        'SELECT image FROM dishes WHERE id = $1 FOR UPDATE',
        [id]
      );
      if (!existing.rows[0]) {
        throw httpError(404, '没有找到这道菜。', 'DISH_NOT_FOUND');
      }
      imageToCleanup = existing.rows[0].image;
      await client.query('DELETE FROM dishes WHERE id = $1', [id]);
      return readMenu(client);
    });

    if (imageToCleanup) {
      await cleanupUnreferencedImage(this.pool, this.uploadDir, imageToCleanup, this.logger, '删除菜品时，');
    }
    return snapshot;
  }
}
