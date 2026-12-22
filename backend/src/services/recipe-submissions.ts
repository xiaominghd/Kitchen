import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { HttpError, httpError } from '../errors';
import type { Logger } from '../logger';
import type {
  DishIngredient,
  RecipeSubmission,
  RecipeSubmissionStatus
} from '../types';
import { withTransaction } from '../db/transaction';
import {
  assertWellFormedText,
  isWellFormedIdentifier,
  sanitizeText
} from '../validation';
import type { AiService } from './ai';
import {
  fetchRecipePage,
  parseRecipeSourceInput,
  shareTitleFromHint,
  siteLabel,
  type FetchedRecipePage
} from './recipe-source';

const DEFAULT_COLORS = ['#FFE4D5', '#F4A983'];
const MAX_SOURCE_EXCERPT = 4000;
const MAX_REVIEW_NOTE = 300;
const MAX_PENDING_PER_TABLE = 30;
const MAX_SOURCE_WARNING = 300;
const MAX_SOURCE_TITLE = 300;
const MAX_SOURCE_SITE = 60;
const MAX_SOURCE_DESCRIPTION = 1000;
const MAX_SOURCE_BODY = 9000;

interface SubmissionRow {
  id: string;
  table_id: string;
  table_name: string;
  source_url: string;
  source_site: string;
  source_title: string;
  source_excerpt: string;
  user_note: string;
  import_warning: string;
  status: RecipeSubmissionStatus;
  name: string;
  emoji: string;
  category_id: string | null;
  description: string;
  tag: string;
  difficulty: string;
  minutes: number;
  colors: unknown;
  ingredients: unknown;
  calories: number | null;
  steps: unknown;
  review_note: string;
  published_dish_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  reviewed_at: Date | string | null;
}

interface CategoryRow {
  id: string;
  name: string;
}

interface SubmissionContext {
  tableId: string;
  /** 个人专属码会话没有访问码，这里允许为 null。 */
  codeId: string | null;
}

const SUBMISSION_SELECT = `
  SELECT
    rs.id,
    rs.table_id,
    t.name AS table_name,
    rs.source_url,
    rs.source_site,
    rs.source_title,
    rs.source_excerpt,
    rs.user_note,
    rs.import_warning,
    rs.status,
    rs.name,
    rs.emoji,
    rs.category_id,
    rs.description,
    rs.tag,
    rs.difficulty,
    rs.minutes,
    rs.colors,
    rs.ingredients,
    rs.calories,
    rs.steps,
    rs.review_note,
    rs.published_dish_id,
    rs.created_at,
    rs.updated_at,
    rs.reviewed_at
  FROM recipe_submissions rs
  JOIN dining_tables t ON t.id = rs.table_id
`;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function asColors(value: unknown): string[] {
  if (!Array.isArray(value) || value.length !== 2 || !value.every((item) => typeof item === 'string')) {
    return [...DEFAULT_COLORS];
  }
  return [value[0], value[1]];
}

function asIngredients(value: unknown): DishIngredient[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is Record<string, unknown> =>
        isPlainObject(item) && typeof item.name === 'string'
    )
    .map((item) => ({
      name: item.name as string,
      amount: typeof item.amount === 'string' ? item.amount : ''
    }));
}

function asSteps(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function mapRow(row: SubmissionRow): RecipeSubmission {
  return {
    id: row.id,
    tableId: row.table_id,
    tableName: row.table_name,
    sourceUrl: row.source_url,
    sourceSite: row.source_site,
    sourceTitle: row.source_title,
    sourceExcerpt: row.source_excerpt,
    userNote: row.user_note,
    importWarning: row.import_warning,
    status: row.status,
    name: row.name,
    emoji: row.emoji,
    category: row.category_id,
    description: row.description,
    tag: row.tag,
    difficulty: row.difficulty,
    minutes: row.minutes,
    colors: asColors(row.colors),
    ingredients: asIngredients(row.ingredients),
    calories: row.calories,
    steps: asSteps(row.steps),
    reviewNote: row.review_note,
    publishedDishId: row.published_dish_id,
    createdAt: toIso(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date(0).toISOString(),
    reviewedAt: toIso(row.reviewed_at)
  };
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

function buildSourceExcerpt(
  page: FetchedRecipePage | null,
  shareHint: string,
  note: string
): string {
  const parts: string[] = [];
  if (page?.structuredRecipe) parts.push(`结构化菜谱：\n${page.structuredRecipe}`);
  if (page?.bodyText) parts.push(`网页正文：\n${page.bodyText}`);
  if (shareHint) parts.push(`分享文字：\n${shareHint}`);
  if (note) parts.push(`补充说明：\n${note}`);
  return truncate(sanitizeText(parts.join('\n\n')), MAX_SOURCE_EXCERPT);
}

function sourceWarningFor(page: FetchedRecipePage | null, shareHint: string, note: string): string {
  if (!page) {
    if (shareHint && note) {
      return '链接正文没有读取成功，已根据分享文字和补充说明生成草稿。';
    }
    if (shareHint) return '链接正文没有读取成功，已根据分享文字生成草稿。';
    if (note) return '链接正文没有读取成功，已根据补充说明生成草稿。';
    return '';
  }
  if (page.thinContent) {
    return shareHint
      ? '页面正文较少，已结合标题和分享文字生成草稿。'
      : '页面正文较少，已根据标题生成草稿。';
  }
  return '';
}

export class RecipeSubmissionService {
  private readonly pool: Pool;
  private readonly logger: Logger;
  private readonly ai: AiService;
  private readonly fetchPage: (url: string) => Promise<FetchedRecipePage>;

  constructor(options: {
    pool: Pool;
    logger: Logger;
    ai: AiService;
    fetchPage?: (url: string) => Promise<FetchedRecipePage>;
  }) {
    this.pool = options.pool;
    this.logger = options.logger;
    this.ai = options.ai;
    this.fetchPage = options.fetchPage ?? ((url) => fetchRecipePage(url));
  }

  private async listCategories(client: PoolClient | Pool): Promise<CategoryRow[]> {
    const result = await client.query<CategoryRow>(
      'SELECT id, name FROM categories ORDER BY position ASC, id ASC'
    );
    return result.rows;
  }

  async submit(input: unknown, context: SubmissionContext): Promise<RecipeSubmission> {
    const parsed = parseRecipeSourceInput(input);
    if (!isWellFormedIdentifier(context.tableId)) {
      throw httpError(400, '点餐的地方不正确。', 'BAD_RECIPE_SOURCE');
    }

    const aiStatus = this.ai.getStatus();
    if (!aiStatus.configured || !aiStatus.enabled) {
      throw httpError(
        503,
        '菜谱生成暂时不可用，请稍后再试。',
        aiStatus.configured ? 'AI_DISABLED' : 'AI_NOT_CONFIGURED'
      );
    }

    const pendingResult = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM recipe_submissions
       WHERE table_id = $1 AND status = 'pending_review'`,
      [context.tableId]
    );
    if (Number(pendingResult.rows[0]?.count ?? 0) >= MAX_PENDING_PER_TABLE) {
      throw httpError(
        409,
        '这一桌待审核的菜谱有点多，等大厨处理后再分享。',
        'TOO_MANY_PENDING_RECIPE_SUBMISSIONS'
      );
    }

    let page: FetchedRecipePage | null = null;
    try {
      page = await this.fetchPage(parsed.url);
    } catch (error) {
      if (error instanceof HttpError && error.status === 422) {
        this.logger.warn(`[菜谱导入] 页面读取失败：${error.code}（${siteLabel(parsed.url) || '未知站点'}）。`);
        page = null;
      } else {
        throw error;
      }
    }

    const fallbackText = [parsed.shareHint, parsed.note]
      .map((item) => item.trim())
      .filter(Boolean)
      .join('\n')
      .trim();
    if ((!page || page.thinContent) && !fallbackText) {
      throw httpError(
        422,
        '这个链接现在读不到菜谱正文。请把 App 里的整段分享文字一起粘贴，或补上菜名后再试。',
        'SOURCE_UNREADABLE'
      );
    }

    const safeTitle = sanitizeText(page?.title ?? '');
    const safeDescription = truncate(sanitizeText(page?.description ?? ''), MAX_SOURCE_DESCRIPTION);
    const safeBody = truncate(
      sanitizeText(
        [page?.structuredRecipe, page?.bodyText]
          .filter((item): item is string => Boolean(item))
          .join('\n\n')
      ),
      MAX_SOURCE_BODY
    );
    const shareTitle = sanitizeText(shareTitleFromHint(parsed.shareHint));
    const sourceSite = truncate(
      sanitizeText(page?.site || siteLabel(parsed.url) || '网页'),
      MAX_SOURCE_SITE
    );
    const pageTitleIsJustSite =
      !safeTitle ||
      safeTitle === sourceSite ||
      /^(小红书|抖音|哔哩哔哩|下厨房|美食天下|微信公众号)$/.test(safeTitle);
    const title =
      (pageTitleIsJustSite ? '' : safeTitle) ||
      shareTitle ||
      truncate(sanitizeText(parsed.note), MAX_SOURCE_TITLE);
    const sourceTitle = truncate(sanitizeText(title), MAX_SOURCE_TITLE);
    if (!sourceTitle && !safeDescription && !safeBody && !parsed.shareHint && !parsed.note) {
      throw httpError(
        422,
        '这个网页没有可供整理的菜谱内容。请把 App 里的分享文字一起粘贴，或补上菜名后再试。',
        'SOURCE_UNREADABLE'
      );
    }
    const sourceWarning = truncate(
      sourceWarningFor(page, parsed.shareHint, parsed.note),
      MAX_SOURCE_WARNING
    );
    const categories = await this.listCategories(this.pool);
    const categoryNames = categories.map((category) => category.name);

    const draft = await this.ai.generateRecipeDraft({
      title: sourceTitle,
      description: safeDescription,
      body: safeBody,
      shareText: parsed.shareHint,
      note: parsed.note,
      categories: categoryNames
    });

    const category = categories.find((item) => item.name === draft.categoryName);
    const sourceExcerpt = buildSourceExcerpt(page, parsed.shareHint, parsed.note);
    const id = `rec_${crypto.randomUUID()}`;

    const result = await withTransaction(this.pool, async (client) => {
      await client.query(
        `INSERT INTO recipe_submissions
          (id, table_id, code_id, source_url, source_site, source_title, source_excerpt,
           user_note, import_warning, status, name, emoji, category_id, description, tag,
           difficulty, minutes, colors, ingredients, calories, steps)
         VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending_review', $10, $11, $12, $13,
           $14, $15, $16, $17::jsonb, $18::jsonb, $19, $20::jsonb)`,
        [
          id,
          context.tableId,
          context.codeId,
          parsed.url,
          sourceSite,
          sourceTitle,
          sourceExcerpt,
          parsed.note,
          sourceWarning,
          draft.name,
          draft.emoji,
          category?.id ?? null,
          draft.description,
          draft.tag,
          draft.difficulty,
          draft.minutes,
          JSON.stringify(DEFAULT_COLORS),
          JSON.stringify(draft.ingredients),
          draft.calories,
          JSON.stringify(draft.steps)
        ]
      );
      return this.readById(client, id);
    });

    return result;
  }

  async listForTable(tableId: string): Promise<RecipeSubmission[]> {
    if (!isWellFormedIdentifier(tableId)) return [];
    const result = await this.pool.query<SubmissionRow>(
      `${SUBMISSION_SELECT}
       WHERE rs.table_id = $1
       ORDER BY rs.created_at DESC
       LIMIT 80`,
      [tableId]
    );
    return result.rows.map(mapRow);
  }

  async listAll(): Promise<RecipeSubmission[]> {
    const result = await this.pool.query<SubmissionRow>(
      `${SUBMISSION_SELECT}
       ORDER BY (rs.status = 'pending_review') DESC, rs.created_at DESC
       LIMIT 200`
    );
    return result.rows.map(mapRow);
  }

  async reject(id: string, input: unknown): Promise<RecipeSubmission> {
    if (!isWellFormedIdentifier(id)) {
      throw httpError(404, '没有找到这次菜谱分享。', 'RECIPE_SUBMISSION_NOT_FOUND');
    }
    if (!isPlainObject(input)) {
      throw httpError(400, '请求格式不正确。', 'BAD_RECIPE_REVIEW');
    }

    let note = '';
    if (input.note !== undefined && input.note !== null) {
      if (typeof input.note !== 'string') {
        throw httpError(400, '退回说明格式不正确。', 'BAD_RECIPE_REVIEW');
      }
      note = input.note.trim();
      assertWellFormedText(note, '退回说明', 'BAD_RECIPE_REVIEW');
      if (note.length > MAX_REVIEW_NOTE) {
        throw httpError(400, `退回说明最多 ${MAX_REVIEW_NOTE} 个字。`, 'BAD_RECIPE_REVIEW');
      }
    }

    return withTransaction(this.pool, async (client) => {
      const locked = await client.query<{ status: RecipeSubmissionStatus }>(
        'SELECT status FROM recipe_submissions WHERE id = $1 FOR UPDATE',
        [id]
      );
      if (!locked.rows[0]) {
        throw httpError(404, '没有找到这次菜谱分享。', 'RECIPE_SUBMISSION_NOT_FOUND');
      }
      if (locked.rows[0].status !== 'pending_review') {
        throw httpError(409, '这次分享已经处理过了。', 'RECIPE_SUBMISSION_REVIEWED');
      }
      await client.query(
        `UPDATE recipe_submissions
         SET status = 'rejected', review_note = $2, reviewed_at = now(), updated_at = now()
         WHERE id = $1`,
        [id, note]
      );
      return this.readById(client, id);
    });
  }

  private async readById(client: PoolClient | Pool, id: string): Promise<RecipeSubmission> {
    const result = await client.query<SubmissionRow>(
      `${SUBMISSION_SELECT} WHERE rs.id = $1`,
      [id]
    );
    if (!result.rows[0]) {
      throw httpError(404, '没有找到这次菜谱分享。', 'RECIPE_SUBMISSION_NOT_FOUND');
    }
    return mapRow(result.rows[0]);
  }
}
