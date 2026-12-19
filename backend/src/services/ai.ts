import fs from 'node:fs';
import { z } from 'zod';
import { httpError } from '../errors';
import { assertWellFormedText, isWellFormedText, toStrictNumber } from '../validation';
import type { Logger } from '../logger';
import type { AiDishDetails, AiDishInput, DishIngredient } from '../types';
import { InMemoryRateLimiter, type RateLimitResult } from './rate-limit';

const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-flash';
const DEFAULT_TIMEOUT_MS = 20000;
const MAX_CALORIES = 5000;
const MAX_INGREDIENTS = 20;
const MAX_INGREDIENT_NAME = 30;
const MAX_INGREDIENT_AMOUNT = 30;
const MAX_STEPS = 20;
const MAX_STEP_LENGTH = 500;

const DEFAULT_RATE_LIMIT_MAX = 20;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

const ingredientOutputSchema = z.object({
  name: z.string(),
  amount: z.union([z.string(), z.number()]).nullable().optional()
});

const outputSchema = z.object({
  ingredients: z.array(ingredientOutputSchema).min(1).max(MAX_INGREDIENTS),
  calories: z.union([z.number(), z.string()]),
  steps: z.array(z.string()).min(1).max(MAX_STEPS)
});

interface AiConfig {
  enabled: boolean;
  configured: boolean;
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function loadConfig(configPath: string, logger: Logger, timeoutMsOverride?: number): AiConfig {
  let raw: Record<string, unknown> = {};
  let present = false;

  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (isPlainObject(parsed)) {
      raw = parsed;
      present = true;
    } else {
      logger.error('[AI] 配置文件格式不正确，AI 功能按未启用处理。');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.error('[AI] 配置文件读取失败，AI 功能按未启用处理。');
    }
  }

  const provider = typeof raw.provider === 'string' ? raw.provider.trim().toLowerCase() : 'deepseek';
  const supportedProvider = !provider || provider === 'deepseek';
  const baseUrlRaw = typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
    ? raw.baseUrl.trim().replace(/\/+$/, '')
    : DEFAULT_BASE_URL;
  const baseUrlValid = isHttpUrl(baseUrlRaw);
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
  const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : DEFAULT_MODEL;
  const configuredTimeout = Number(raw.timeoutMs);
  const timeoutMs =
    timeoutMsOverride ??
    (Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? Math.min(Math.floor(configuredTimeout), 120000)
      : DEFAULT_TIMEOUT_MS);

  return {
    enabled: present && raw.enabled !== false && supportedProvider && baseUrlValid,
    configured: Boolean(apiKey),
    baseUrl: baseUrlRaw,
    model,
    apiKey,
    timeoutMs
  };
}

function readOptionalText(value: unknown, max: number): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw httpError(400, '菜品资料格式不正确。', 'BAD_AI_REQUEST');
  }
  const text = value.trim();
  assertWellFormedText(text, '菜品资料', 'BAD_AI_REQUEST');
  if (text.length > max) {
    throw httpError(400, '菜品资料字段过长。', 'BAD_AI_REQUEST');
  }
  return text;
}

export function parseAiDishInput(input: unknown): AiDishInput {
  if (!isPlainObject(input)) {
    throw httpError(400, '请求格式不正确。', 'BAD_AI_REQUEST');
  }

  const name = readOptionalText(input.name, 30);
  if (!name) {
    throw httpError(400, '至少需要填写菜名才能生成菜品资料。', 'BAD_AI_REQUEST');
  }

  const description = readOptionalText(input.description, 200);
  const categoryName = readOptionalText(input.categoryName, 16);
  const tag = readOptionalText(input.tag, 20);
  const difficulty = readOptionalText(input.difficulty, 12);

  let minutes: number | undefined;
  if (input.minutes !== undefined && input.minutes !== null && input.minutes !== '') {
    const numeric = toStrictNumber(input.minutes);
    if (!Number.isInteger(numeric) || numeric < 1 || numeric > 240) {
      throw httpError(400, '做菜时间需要是 1 到 240 之间的整数分钟。', 'BAD_AI_REQUEST');
    }
    minutes = numeric;
  }

  const parsed: AiDishInput = {
    name,
    description,
    categoryName,
    tag,
    difficulty
  };
  if (minutes !== undefined) parsed.minutes = minutes;
  return parsed;
}

function parseAiOutput(content: string): AiDishDetails {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(content);
  } catch {
    throw httpError(502, 'AI 返回内容无法解析，请稍后重试。', 'AI_BAD_RESPONSE');
  }

  const parsed = outputSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw httpError(502, 'AI 返回内容格式不正确，请稍后重试。', 'AI_BAD_RESPONSE');
  }

  const ingredients: DishIngredient[] = [];
  for (const item of parsed.data.ingredients) {
    const name = item.name.trim();
    if (!name || name.length > MAX_INGREDIENT_NAME || !isWellFormedText(name)) {
      throw httpError(502, 'AI 返回内容格式不正确，请稍后重试。', 'AI_BAD_RESPONSE');
    }
    const amountRaw = item.amount === undefined || item.amount === null ? '' : String(item.amount).trim();
    if (amountRaw.length > MAX_INGREDIENT_AMOUNT || !isWellFormedText(amountRaw)) {
      throw httpError(502, 'AI 返回内容格式不正确，请稍后重试。', 'AI_BAD_RESPONSE');
    }
    ingredients.push({ name, amount: amountRaw });
  }

  let rawCalories: number;
  if (typeof parsed.data.calories === 'string') {
    const trimmed = parsed.data.calories.trim();
    if (!trimmed) {
      throw httpError(502, 'AI 返回内容格式不正确，请稍后重试。', 'AI_BAD_RESPONSE');
    }
    rawCalories = Number(trimmed);
  } else {
    rawCalories = parsed.data.calories;
  }
  if (!Number.isInteger(rawCalories) || rawCalories < 0 || rawCalories > MAX_CALORIES) {
    throw httpError(502, 'AI 返回内容格式不正确，请稍后重试。', 'AI_BAD_RESPONSE');
  }

  const steps: string[] = [];
  for (const step of parsed.data.steps) {
    const text = step.trim();
    if (!text || text.length > MAX_STEP_LENGTH || !isWellFormedText(text)) {
      throw httpError(502, 'AI 返回内容格式不正确，请稍后重试。', 'AI_BAD_RESPONSE');
    }
    steps.push(text);
  }

  return { ingredients, calories: rawCalories, steps };
}

function systemPrompt(): string {
  return [
    '你是一名细心、务实的家庭菜谱助手。',
    '请根据用户给出的菜品文字资料，生成配料、每份热量估算和制作步骤。',
    '只输出一个 JSON 对象，不要输出 Markdown 代码块、解释或任何额外文字。',
    'JSON 结构必须严格为：',
    '{"ingredients":[{"name":"食材名","amount":"用量"}],"calories":0,"steps":["步骤一"]}',
    '要求：',
    '- ingredients 为 3 到 10 项中文配料，name 必填，amount 尽量给出用量；',
    '- calories 是每份约多少千卡的整数，范围 0 到 5000；',
    '- steps 为 3 到 12 个中文步骤，按烹饪顺序排列；',
    '- 不要编造无法从菜名判断的昂贵或罕见食材，不要输出医疗或营养建议。'
  ].join('\n');
}

function userPrompt(input: AiDishInput): string {
  return [
    `菜名：${input.name}`,
    `描述：${input.description || '（未填写）'}`,
    `分类：${input.categoryName || '（未填写）'}`,
    `标签：${input.tag || '（未填写）'}`,
    `难度：${input.difficulty || '（未填写）'}`,
    `时间：${input.minutes === undefined ? '（未填写）' : `${input.minutes} 分钟`}`,
    '',
    '请生成这道菜的配料、热量和制作方法，返回约定格式的 JSON。'
  ].join('\n');
}

export class AiService {
  private readonly logger: Logger;
  private readonly config: AiConfig;
  private readonly limiter: InMemoryRateLimiter;

  constructor(options: {
    configPath: string;
    logger: Logger;
    rateLimitMax?: number;
    rateLimitWindowMs?: number;
    timeoutMs?: number;
  }) {
    this.logger = options.logger;
    this.config = loadConfig(options.configPath, options.logger, options.timeoutMs);
    this.limiter = new InMemoryRateLimiter({
      windowMs: options.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS,
      maxRequests: options.rateLimitMax ?? DEFAULT_RATE_LIMIT_MAX
    });
  }

  getStatus(): {
    provider: 'deepseek';
    enabled: boolean;
    configured: boolean;
    model: string;
  } {
    return {
      provider: 'deepseek',
      enabled: this.config.enabled,
      configured: this.config.configured,
      model: this.config.model
    };
  }

  consumeRateLimit(clientKey: string): RateLimitResult {
    return this.limiter.consume(clientKey);
  }

  ensureAvailable(): void {
    if (!this.config.configured) {
      throw httpError(503, 'AI 暂不可用，请手动填写。', 'AI_NOT_CONFIGURED');
    }
    if (!this.config.enabled) {
      throw httpError(503, 'AI 功能未启用，请手动填写。', 'AI_DISABLED');
    }
  }

  async generateDishDetails(input: AiDishInput): Promise<AiDishDetails> {
    this.ensureAvailable();

    const baseUrl = this.config.baseUrl.replace(/\/+$/, '');
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`
        },
        body: JSON.stringify({
          model: this.config.model,
          messages: [
            { role: 'system', content: systemPrompt() },
            { role: 'user', content: userPrompt(input) }
          ],
          thinking: { type: 'disabled' },
          response_format: { type: 'json_object' },
          max_tokens: 2048,
          stream: false
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs)
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        this.logger.error('[AI] DeepSeek 请求超时。');
        throw httpError(504, 'AI 生成超时，请稍后重试。', 'AI_TIMEOUT');
      }
      this.logger.error(`[AI] DeepSeek 请求失败：${name || 'NetworkError'}`);
      throw httpError(502, 'AI 服务暂时不可用，请稍后重试。', 'AI_UPSTREAM_ERROR');
    }

    if (!response.ok) {
      this.logger.error(`[AI] DeepSeek 返回 HTTP ${response.status}。`);
      throw httpError(502, 'AI 服务暂时不可用，请稍后重试。', 'AI_UPSTREAM_ERROR');
    }

    let payload: ChatCompletionResponse;
    try {
      payload = (await response.json()) as ChatCompletionResponse;
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        this.logger.error('[AI] DeepSeek 响应超时。');
        throw httpError(504, 'AI 生成超时，请稍后重试。', 'AI_TIMEOUT');
      }
      this.logger.error('[AI] DeepSeek 响应不是合法 JSON。');
      throw httpError(502, 'AI 返回内容无法解析，请稍后重试。', 'AI_BAD_RESPONSE');
    }

    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      this.logger.error('[AI] DeepSeek 响应缺少消息内容。');
      throw httpError(502, 'AI 返回内容无法解析，请稍后重试。', 'AI_BAD_RESPONSE');
    }

    try {
      return parseAiOutput(content);
    } catch (error) {
      this.logger.error('[AI] DeepSeek 返回内容不符合约定结构。');
      throw error;
    }
  }
}
