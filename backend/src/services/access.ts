import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { httpError } from '../errors';
import { withTransaction } from '../db/transaction';
import { assertWellFormedText, isWellFormedIdentifier, isWellFormedText } from '../validation';

export const ORDER_SESSION_COOKIE = 'xlc_order';
export const ADMIN_SESSION_COOKIE = 'xlc_admin';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_PATTERN = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;
const ORDER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_TEMP_HOURS = 24;
const MIN_TEMP_HOURS = 1;
const MAX_TEMP_HOURS = 24 * 30;
const TABLE_NAME_MAX = 20;
const TABLE_EMOJI_MAX = 8;
const CODE_LABEL_MAX = 30;
const PASSWORD_MIN = 6;
const PASSWORD_MAX = 128;
const ADMIN_AUTH_KEY = 'admin_auth';
const SETTINGS_KEY = 'access_settings';

export type AccessCodeKind = 'long' | 'temp';
export type OrderRole = 'member' | 'guest';
export type IdentityCodeKind = AccessCodeKind | 'personal';
type CodeCreator = 'admin' | 'member';

export interface AccessTable {
  id: string;
  name: string;
  emoji: string;
  position: number;
}

export interface AccessCodeInfo {
  id: string;
  tableId: string;
  tableName: string;
  code: string;
  label: string;
  kind: AccessCodeKind;
  expiresAt: string | null;
  createdAt: string;
  createdBy: CodeCreator;
  expired: boolean;
}

export interface OrderIdentity {
  tableId: string;
  tableName: string;
  tableEmoji: string;
  role: OrderRole;
  codeId: string | null;
  codeKind: IdentityCodeKind;
  codeLabel: string;
  /** 个人专属码登录时填写；旧访问码会话为 null。 */
  userId: string | null;
  userName: string | null;
  /** 全局“主理人”：能管理成员、菜单、访问码和所有地方。 */
  isAdmin: boolean;
  /** 在当前这个地方同时也是大厨。 */
  isChef: boolean;
  /** 这个账号在任意地方可进后厨（或本身是主理人）。 */
  kitchenAccess: boolean;
  expiresAt: string;
  codeExpiresAt: string | null;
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

export interface AccessSettings {
  tempCodeDefaultHours: number;
}

interface TableRow {
  id: string;
  name: string;
  emoji: string;
  position: number;
}

interface CodeRow {
  id: string;
  table_id: string;
  table_name: string;
  code: string;
  label: string;
  kind: AccessCodeKind;
  expires_at: Date | string | null;
  created_at: Date | string;
  created_by: CodeCreator;
}

interface IdentityRow {
  table_id: string;
  table_name: string;
  table_emoji: string;
  role: OrderRole;
  code_id: string | null;
  code_kind: AccessCodeKind | null;
  code_label: string | null;
  user_id: string | null;
  user_name: string | null;
  user_is_admin: boolean | null;
  member_is_chef: boolean | null;
  kitchen_access: boolean | null;
  session_expires_at: Date | string;
  code_expires_at: Date | string | null;
}

interface MemberRow {
  id: string;
  name: string;
  code: string;
  is_admin: boolean;
  disabled_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  table_id: string | null;
  table_name: string | null;
  table_emoji: string | null;
  is_chef: boolean | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function textLength(value: string): number {
  return Array.from(value).length;
}

function readText(
  value: unknown,
  options: { label: string; min: number; max: number; code: string; fallback?: string; required?: boolean }
): string {
  if (value === undefined || value === null) {
    if (options.fallback !== undefined) return options.fallback;
    if (options.required) throw httpError(400, `${options.label}不能为空。`, options.code);
    throw httpError(400, `${options.label}格式不正确。`, options.code);
  }
  if (typeof value !== 'string') {
    throw httpError(400, `${options.label}格式不正确。`, options.code);
  }
  const text = value.trim();
  assertWellFormedText(text, options.label, options.code);
  if (options.required && text.length === 0) {
    throw httpError(400, `${options.label}不能为空。`, options.code);
  }
  const length = textLength(text);
  if (length < options.min) throw httpError(400, `${options.label}不能为空。`, options.code);
  if (length > options.max) throw httpError(400, `${options.label}最多 ${options.max} 个字。`, options.code);
  return text;
}

function readDurationHours(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  if (!Number.isInteger(numeric) || numeric < MIN_TEMP_HOURS || numeric > MAX_TEMP_HOURS) {
    throw httpError(400, `临时码有效期需要是 ${MIN_TEMP_HOURS} 到 ${MAX_TEMP_HOURS} 之间的整数小时。`, 'BAD_CODE_DURATION');
  }
  return numeric;
}

function readPassword(value: unknown): string {
  if (typeof value !== 'string') {
    throw httpError(400, '管理密码格式不正确。', 'BAD_PASSWORD');
  }
  const length = textLength(value);
  if (length < PASSWORD_MIN || length > PASSWORD_MAX) {
    throw httpError(400, `管理密码需要 ${PASSWORD_MIN} 到 ${PASSWORD_MAX} 个字符。`, 'BAD_PASSWORD');
  }
  if (!isWellFormedText(value)) {
    throw httpError(400, '管理密码包含非法字符。', 'BAD_PASSWORD');
  }
  return value;
}

function randomCode(): string {
  let code = '';
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/** 去掉空格和连字符并转大写；格式不对时返回空串。 */
export function normalizeAccessCode(value: unknown): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/[\s-]+/g, '').toUpperCase();
  return CODE_PATTERN.test(normalized) ? normalized : '';
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function newToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === '23505');
}

function readBoolean(value: unknown, label: string, code: string): boolean {
  if (typeof value !== 'boolean') {
    throw httpError(400, `${label}格式不正确。`, code);
  }
  return value;
}

function groupMemberRows(rows: MemberRow[]): MemberInfo[] {
  const members = new Map<string, MemberInfo>();
  for (const row of rows) {
    let member = members.get(row.id);
    if (!member) {
      member = {
        id: row.id,
        name: row.name,
        code: row.code,
        isAdmin: row.is_admin,
        disabled: row.disabled_at !== null,
        createdAt: toIso(row.created_at) ?? new Date().toISOString(),
        updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
        places: []
      };
      members.set(row.id, member);
    }
    if (row.table_id && row.table_name) {
      member.places.push({
        tableId: row.table_id,
        tableName: row.table_name,
        tableEmoji: row.table_emoji ?? '🍚',
        isChef: row.is_chef === true
      });
    }
  }
  return [...members.values()];
}

const MEMBER_SELECT = `
  SELECT u.id, u.name, u.code, u.is_admin, u.disabled_at, u.created_at, u.updated_at,
         m.table_id, t.name AS table_name, t.emoji AS table_emoji, m.is_chef
  FROM users u
  LEFT JOIN memberships m ON m.user_id = u.id
  LEFT JOIN dining_tables t ON t.id = m.table_id
`;

function mapTable(row: TableRow): AccessTable {
  return { id: row.id, name: row.name, emoji: row.emoji, position: row.position };
}

function mapCode(row: CodeRow, now = new Date()): AccessCodeInfo {
  const expiresAt = toIso(row.expires_at);
  return {
    id: row.id,
    tableId: row.table_id,
    tableName: row.table_name,
    code: row.code,
    label: row.label,
    kind: row.kind,
    expiresAt,
    createdAt: toIso(row.created_at) ?? now.toISOString(),
    createdBy: row.created_by,
    expired: expiresAt !== null && new Date(expiresAt).getTime() <= now.getTime()
  };
}

function mapIdentity(row: IdentityRow): OrderIdentity {
  return {
    tableId: row.table_id,
    tableName: row.table_name,
    tableEmoji: row.table_emoji,
    role: row.role,
    codeId: row.code_id,
    codeKind: row.code_kind ?? 'personal',
    codeLabel: row.code_label ?? row.user_name ?? '',
    userId: row.user_id,
    userName: row.user_name,
    isAdmin: row.user_is_admin === true,
    isChef: row.member_is_chef === true,
    kitchenAccess: row.kitchen_access === true,
    expiresAt: toIso(row.session_expires_at) ?? new Date().toISOString(),
    codeExpiresAt: toIso(row.code_expires_at)
  };
}

const CODE_SELECT = `
  SELECT c.id, c.table_id, t.name AS table_name, c.code, c.label, c.kind,
         c.expires_at, c.created_at, c.created_by
  FROM access_codes c
  JOIN dining_tables t ON t.id = c.table_id
`;

const IDENTITY_SELECT = `
  SELECT s.table_id, t.name AS table_name, t.emoji AS table_emoji, s.role,
         s.code_id, c.kind AS code_kind, c.label AS code_label,
         s.user_id, u.name AS user_name,
         COALESCE(u.is_admin, false) AS user_is_admin,
         COALESCE(m.is_chef, false) AS member_is_chef,
         (COALESCE(u.is_admin, false) OR EXISTS (
           SELECT 1 FROM memberships mc
           WHERE mc.user_id = s.user_id AND mc.is_chef = true
         )) AS kitchen_access,
         s.expires_at AS session_expires_at, c.expires_at AS code_expires_at
  FROM order_sessions s
  JOIN dining_tables t ON t.id = s.table_id
  LEFT JOIN access_codes c ON c.id = s.code_id
  LEFT JOIN users u ON u.id = s.user_id
  LEFT JOIN memberships m ON m.user_id = s.user_id AND m.table_id = s.table_id
`;

export class AccessService {
  private readonly pool: Pool;

  constructor(options: { pool: Pool }) {
    this.pool = options.pool;
  }

  /* ---------------------------------------------------------------------- */
  /* 管理密码                                                                */
  /* ---------------------------------------------------------------------- */

  async adminConfigured(): Promise<boolean> {
    const result = await this.pool.query(
      'SELECT 1 FROM app_meta WHERE key = $1 AND value ? \'hash\'',
      [ADMIN_AUTH_KEY]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async setAdminPassword(value: unknown, options: { onlyIfAbsent?: boolean } = {}): Promise<boolean> {
    const password = readPassword(value);
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(password, salt);
    const payload = JSON.stringify({ salt, hash, updatedAt: new Date().toISOString() });

    return withTransaction(this.pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_admin_auth')::bigint)");
      const existing = await client.query('SELECT 1 FROM app_meta WHERE key = $1', [ADMIN_AUTH_KEY]);
      if ((existing.rowCount ?? 0) > 0) {
        if (options.onlyIfAbsent) return false;
        throw httpError(409, '管理密码已经设置过了。', 'ADMIN_ALREADY_CONFIGURED');
      }
      await client.query(
        'INSERT INTO app_meta(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [ADMIN_AUTH_KEY, payload]
      );
      return true;
    });
  }

  /** 环境变量提供的初始密码；已有管理密码时不覆盖。 */
  async seedAdminPassword(value: string | undefined): Promise<boolean> {
    if (!value) return false;
    return this.setAdminPassword(value, { onlyIfAbsent: true });
  }

  async verifyAdminPassword(value: unknown): Promise<boolean> {
    if (typeof value !== 'string' || value.length === 0) return false;
    const result = await this.pool.query<{ value: unknown }>(
      'SELECT value FROM app_meta WHERE key = $1',
      [ADMIN_AUTH_KEY]
    );
    const raw = result.rows[0]?.value;
    if (!isPlainObject(raw) || typeof raw.salt !== 'string' || typeof raw.hash !== 'string') return false;
    const actual = Buffer.from(hashPassword(value, raw.salt), 'hex');
    const expected = Buffer.from(raw.hash, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  }

  /* ---------------------------------------------------------------------- */
  /* 会话                                                                    */
  /* ---------------------------------------------------------------------- */

  async createAdminSession(): Promise<{ token: string; expiresAt: string }> {
    const token = newToken();
    const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_MS);
    await this.pool.query('DELETE FROM admin_sessions WHERE expires_at <= now()');
    await this.pool.query('INSERT INTO admin_sessions(token_hash, expires_at) VALUES ($1, $2)', [
      hashToken(token),
      expiresAt
    ]);
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async isAdminSession(token: string | undefined): Promise<boolean> {
    if (!token) return false;
    const result = await this.pool.query(
      'SELECT 1 FROM admin_sessions WHERE token_hash = $1 AND expires_at > now()',
      [hashToken(token)]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async deleteAdminSession(token: string | undefined): Promise<void> {
    if (!token) return;
    await this.pool.query('DELETE FROM admin_sessions WHERE token_hash = $1', [hashToken(token)]);
  }

  async redeemCode(tableId: unknown, rawCode: unknown): Promise<{ token: string; identity: OrderIdentity }> {
    if (typeof tableId !== 'string' || !isWellFormedIdentifier(tableId)) {
      throw httpError(400, '请选择要点餐的地方。', 'BAD_TABLE');
    }
    const code = normalizeAccessCode(rawCode);
    if (!code) {
      throw httpError(401, '专属码或访问码不对，或者已经失效。', 'INVALID_ACCESS_CODE');
    }

    return withTransaction(this.pool, async (client) => {
      // 先认人：个人专属码拥有多个地方的成员身份，具体能进哪里由 memberships 决定。
      const userResult = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM users WHERE code = $1 AND disabled_at IS NULL',
        [code]
      );
      const user = userResult.rows[0];
      if (user) {
        const membership = await client.query<{ is_chef: boolean }>(
          'SELECT is_chef FROM memberships WHERE user_id = $1 AND table_id = $2',
          [user.id, tableId]
        );
        if ((membership.rowCount ?? 0) === 0) {
          throw httpError(
            403,
            '这个专属码还没有加入这个地方，请换一个地方，或让主理人把你加进去。',
            'NOT_A_MEMBER'
          );
        }

        const now = new Date();
        const expiresAt = new Date(now.getTime() + ORDER_SESSION_TTL_MS);
        const token = newToken();
        await client.query('DELETE FROM order_sessions WHERE expires_at <= now()');
        await client.query(
          `INSERT INTO order_sessions(token_hash, code_id, table_id, role, expires_at, user_id)
           VALUES ($1, NULL, $2, 'member', $3, $4)`,
          [hashToken(token), tableId, expiresAt, user.id]
        );

        const identityResult = await client.query<IdentityRow>(
          `${IDENTITY_SELECT} WHERE s.token_hash = $1`,
          [hashToken(token)]
        );
        return { token, identity: mapIdentity(identityResult.rows[0]) };
      }

      const result = await client.query<CodeRow>(
        `SELECT c.id, c.table_id, t.name AS table_name, c.code, c.label, c.kind,
                c.expires_at, c.created_at, c.created_by
         FROM access_codes c
         JOIN dining_tables t ON t.id = c.table_id
         WHERE c.code = $1 AND c.table_id = $2
           AND (c.expires_at IS NULL OR c.expires_at > now())`,
        [code, tableId]
      );
      const row = result.rows[0];
      if (!row) {
        throw httpError(401, '专属码或访问码不对，或者已经失效。', 'INVALID_ACCESS_CODE');
      }

      const now = new Date();
      let expiresAt = new Date(now.getTime() + ORDER_SESSION_TTL_MS);
      if (row.kind === 'temp') {
        const codeExpiresAt = row.expires_at ? new Date(row.expires_at) : null;
        if (!codeExpiresAt || codeExpiresAt.getTime() <= now.getTime()) {
          throw httpError(401, '专属码或访问码不对，或者已经失效。', 'INVALID_ACCESS_CODE');
        }
        if (codeExpiresAt.getTime() < expiresAt.getTime()) expiresAt = codeExpiresAt;
      }

      const token = newToken();
      await client.query('DELETE FROM order_sessions WHERE expires_at <= now()');
      await client.query(
        `INSERT INTO order_sessions(token_hash, code_id, table_id, role, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [hashToken(token), row.id, row.table_id, row.kind === 'long' ? 'member' : 'guest', expiresAt]
      );

      const identityResult = await client.query<IdentityRow>(
        `${IDENTITY_SELECT} WHERE s.token_hash = $1`,
        [hashToken(token)]
      );

      return { token, identity: mapIdentity(identityResult.rows[0]) };
    });
  }

  async getOrderIdentity(token: string | undefined): Promise<OrderIdentity | null> {
    if (!token) return null;
    const result = await this.pool.query<IdentityRow>(
      `${IDENTITY_SELECT}
       WHERE s.token_hash = $1
         AND s.expires_at > now()
         AND (s.user_id IS NULL OR (
           u.id IS NOT NULL AND u.disabled_at IS NULL AND m.user_id IS NOT NULL
         ))
         AND (s.user_id IS NOT NULL OR c.expires_at IS NULL OR c.expires_at > now())`,
      [hashToken(token)]
    );
    const row = result.rows[0];
    return row ? mapIdentity(row) : null;
  }

  async deleteOrderSession(token: string | undefined): Promise<void> {
    if (!token) return;
    await this.pool.query('DELETE FROM order_sessions WHERE token_hash = $1', [hashToken(token)]);
  }

  /* ---------------------------------------------------------------------- */
  /* 餐桌                                                                    */
  /* ---------------------------------------------------------------------- */

  async listTables(): Promise<AccessTable[]> {
    const result = await this.pool.query<TableRow>(
      'SELECT id, name, emoji, position FROM dining_tables ORDER BY position ASC, created_at ASC, id ASC'
    );
    return result.rows.map(mapTable);
  }

  private async readTableName(client: PoolClient, name: unknown, excludeId?: string): Promise<string> {
    const text = readText(name, { label: '地方名称', min: 1, max: TABLE_NAME_MAX, code: 'BAD_TABLE_NAME', required: true });
    const duplicate = await client.query(
      `SELECT 1 FROM dining_tables
       WHERE lower(btrim(name)) = lower(btrim($1))
         AND ($2::text IS NULL OR id <> $2)`,
      [text, excludeId ?? null]
    );
    if ((duplicate.rowCount ?? 0) > 0) {
      throw httpError(409, `已经有一个叫「${text}」的地方了。`, 'TABLE_NAME_EXISTS');
    }
    return text;
  }

  private readTableEmoji(value: unknown): string {
    return readText(value, {
      label: '地方图标',
      min: 1,
      max: TABLE_EMOJI_MAX,
      code: 'BAD_TABLE_EMOJI',
      fallback: '🍚',
      required: true
    });
  }

  async createTable(input: unknown): Promise<AccessTable> {
    if (!isPlainObject(input)) throw httpError(400, '请求格式不正确。', 'BAD_JSON');
    return withTransaction(this.pool, async (client) => {
      const name = await this.readTableName(client, input.name);
      const emoji = this.readTableEmoji(input.emoji);
      const id = `tbl_${crypto.randomUUID()}`;
      const positionResult = await client.query<{ position: number }>(
        'SELECT COALESCE(MAX(position) + 1, 0)::int AS position FROM dining_tables'
      );
      await client.query(
        `INSERT INTO dining_tables(id, name, emoji, position)
         VALUES ($1, $2, $3, $4)`,
        [id, name, emoji, positionResult.rows[0].position]
      );
      return { id, name, emoji, position: positionResult.rows[0].position };
    });
  }

  async updateTable(tableId: unknown, input: unknown): Promise<AccessTable> {
    if (typeof tableId !== 'string' || !isWellFormedIdentifier(tableId)) {
      throw httpError(404, '没有找到这个地方。', 'TABLE_NOT_FOUND');
    }
    if (!isPlainObject(input)) throw httpError(400, '请求格式不正确。', 'BAD_JSON');
    return withTransaction(this.pool, async (client) => {
      const currentResult = await client.query<TableRow>(
        'SELECT id, name, emoji, position FROM dining_tables WHERE id = $1 FOR UPDATE',
        [tableId]
      );
      const current = currentResult.rows[0];
      if (!current) throw httpError(404, '没有找到这个地方。', 'TABLE_NOT_FOUND');

      let name = current.name;
      if (input.name !== undefined) {
        const nextName = await this.readTableName(client, input.name, tableId);
        if (nextName.toLowerCase() !== current.name.toLowerCase()) name = nextName;
      }
      const emoji = input.emoji !== undefined ? this.readTableEmoji(input.emoji) : current.emoji;

      await client.query(
        'UPDATE dining_tables SET name = $2, emoji = $3, updated_at = now() WHERE id = $1',
        [tableId, name, emoji]
      );
      return { ...mapTable(current), name, emoji };
    });
  }

  async deleteTable(tableId: unknown): Promise<void> {
    if (typeof tableId !== 'string' || !isWellFormedIdentifier(tableId)) {
      throw httpError(404, '没有找到这个地方。', 'TABLE_NOT_FOUND');
    }
    await withTransaction(this.pool, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_tables')::bigint)");
      const target = await client.query('SELECT id FROM dining_tables WHERE id = $1', [tableId]);
      if ((target.rowCount ?? 0) === 0) throw httpError(404, '没有找到这个地方。', 'TABLE_NOT_FOUND');
      const countResult = await client.query<{ count: number }>(
        'SELECT COUNT(*)::int AS count FROM dining_tables'
      );
      if ((countResult.rows[0]?.count ?? 0) <= 1) {
        throw httpError(409, '至少要保留一个点餐的地方。', 'LAST_TABLE');
      }
      const orders = await client.query('SELECT 1 FROM orders WHERE table_id = $1 LIMIT 1', [tableId]);
      if ((orders.rowCount ?? 0) > 0) {
        throw httpError(409, '这个地方已经有订单记录，不能删除。', 'TABLE_IN_USE');
      }
      await client.query('DELETE FROM dining_tables WHERE id = $1', [tableId]);
    });
  }

  /* ---------------------------------------------------------------------- */
  /* 访问码                                                                  */
  /* ---------------------------------------------------------------------- */

  async getSettings(): Promise<AccessSettings> {
    const result = await this.pool.query<{ value: unknown }>(
      'SELECT value FROM app_meta WHERE key = $1',
      [SETTINGS_KEY]
    );
    const raw = result.rows[0]?.value;
    let hours: number | null = null;
    if (isPlainObject(raw)) {
      try {
        hours = readDurationHours(raw.tempCodeDefaultHours);
      } catch {
        hours = null;
      }
    }
    return { tempCodeDefaultHours: hours ?? DEFAULT_TEMP_HOURS };
  }

  async updateSettings(input: unknown): Promise<AccessSettings> {
    if (!isPlainObject(input)) throw httpError(400, '请求格式不正确。', 'BAD_JSON');
    const hours = readDurationHours(input.tempCodeDefaultHours);
    if (hours === null) {
      throw httpError(400, '请填写临时码默认时长。', 'BAD_CODE_DURATION');
    }
    await this.pool.query(
      `INSERT INTO app_meta(key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [SETTINGS_KEY, JSON.stringify({ tempCodeDefaultHours: hours })]
    );
    return { tempCodeDefaultHours: hours };
  }

  private async generateUniqueCode(client: PoolClient): Promise<string> {
    // 个人专属码和旧访问码共用一个输入框，所以两边的码不能重复。
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_login_code')::bigint)"
    );
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const code = randomCode();
      const existing = await client.query(
        `SELECT 1 FROM access_codes WHERE code = $1
         UNION ALL
         SELECT 1 FROM users WHERE code = $1
         LIMIT 1`,
        [code]
      );
      if ((existing.rowCount ?? 0) === 0) return code;
    }
    throw httpError(500, '生成码失败，请稍后再试。', 'CODE_GENERATION_FAILED');
  }

  private async insertCode(
    client: PoolClient,
    options: {
      tableId: string;
      kind: AccessCodeKind;
      label: unknown;
      durationHours?: number | null;
      createdBy: CodeCreator;
    }
  ): Promise<AccessCodeInfo> {
    const tableResult = await client.query<{ id: string; name: string }>(
      'SELECT id, name FROM dining_tables WHERE id = $1',
      [options.tableId]
    );
    const table = tableResult.rows[0];
    if (!table) throw httpError(404, '没有找到这个地方。', 'TABLE_NOT_FOUND');

    const label = readText(options.label, {
      label: '访问码备注',
      min: 0,
      max: CODE_LABEL_MAX,
      code: 'BAD_CODE_LABEL',
      fallback: options.kind === 'long' ? '长期码' : '临时码'
    });

    let expiresAt: Date | null = null;
    if (options.kind === 'temp') {
      let hours = options.durationHours;
      if (hours === undefined || hours === null) {
        hours = (await this.getSettings()).tempCodeDefaultHours;
      }
      const validated = readDurationHours(hours);
      if (validated === null) throw httpError(400, '请填写临时码有效期。', 'BAD_CODE_DURATION');
      expiresAt = new Date(Date.now() + validated * 60 * 60 * 1000);
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const code = await this.generateUniqueCode(client);
      const id = `code_${crypto.randomUUID()}`;
      try {
        await client.query(
          `INSERT INTO access_codes(id, table_id, code, label, kind, expires_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id, options.tableId, code, label, options.kind, expiresAt, options.createdBy]
        );
        const row: CodeRow = {
          id,
          table_id: options.tableId,
          table_name: table.name,
          code,
          label,
          kind: options.kind,
          expires_at: expiresAt,
          created_at: new Date(),
          created_by: options.createdBy
        };
        return mapCode(row);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw httpError(500, '生成访问码失败，请稍后再试。', 'CODE_GENERATION_FAILED');
  }

  async createCode(
    input: unknown,
    createdBy: CodeCreator,
    options: { fixedTableId?: string } = {}
  ): Promise<AccessCodeInfo> {
    if (!isPlainObject(input)) throw httpError(400, '请求格式不正确。', 'BAD_JSON');
    const kindValue = input.kind;
    if (kindValue !== 'long' && kindValue !== 'temp') {
      throw httpError(400, '访问码类型不正确。', 'BAD_CODE_KIND');
    }
    const kind: AccessCodeKind = kindValue;
    const tableId = options.fixedTableId ?? input.tableId;
    if (typeof tableId !== 'string' || !isWellFormedIdentifier(tableId)) {
      throw httpError(400, '请选择要点餐的地方。', 'BAD_TABLE');
    }
    if (createdBy === 'member' && kind !== 'temp') {
      throw httpError(403, '只能派出临时码。', 'FORBIDDEN');
    }
    const durationHours = kind === 'temp' ? readDurationHours(input.durationHours) : null;

    return withTransaction(this.pool, (client) =>
      this.insertCode(client, {
        tableId,
        kind,
        label: input.label,
        durationHours,
        createdBy
      })
    );
  }

  async deleteCode(codeId: unknown): Promise<void> {
    if (typeof codeId !== 'string' || !isWellFormedIdentifier(codeId)) {
      throw httpError(404, '没有找到这个访问码。', 'CODE_NOT_FOUND');
    }
    const result = await this.pool.query('DELETE FROM access_codes WHERE id = $1 RETURNING id', [codeId]);
    if ((result.rowCount ?? 0) === 0) {
      throw httpError(404, '没有找到这个访问码。', 'CODE_NOT_FOUND');
    }
  }

  async deleteMemberTempCode(codeId: unknown, tableId: string): Promise<void> {
    if (typeof codeId !== 'string' || !isWellFormedIdentifier(codeId)) {
      throw httpError(404, '没有找到这个访问码。', 'CODE_NOT_FOUND');
    }
    const result = await this.pool.query(
      `DELETE FROM access_codes
       WHERE id = $1 AND table_id = $2 AND kind = 'temp'
       RETURNING id`,
      [codeId, tableId]
    );
    if ((result.rowCount ?? 0) === 0) {
      throw httpError(404, '没有找到这个访问码。', 'CODE_NOT_FOUND');
    }
  }

  private async listCodes(sqlSuffix: string, params: unknown[]): Promise<AccessCodeInfo[]> {
    const result = await this.pool.query<CodeRow>(`${CODE_SELECT} ${sqlSuffix}`, params);
    const now = new Date();
    return result.rows.map((row) => mapCode(row, now));
  }

  async listMemberTempCodes(tableId: string): Promise<AccessCodeInfo[]> {
    return this.listCodes(
      'WHERE c.table_id = $1 AND c.kind = \'temp\' ORDER BY c.created_at DESC, c.id DESC',
      [tableId]
    );
  }

  async adminOverview(): Promise<{
    tables: Array<AccessTable & { codes: AccessCodeInfo[] }>;
    settings: AccessSettings;
  }> {
    const [tables, codes, settings] = await Promise.all([
      this.listTables(),
      this.listCodes('ORDER BY c.table_id ASC, c.created_at DESC, c.id DESC', []),
      this.getSettings()
    ]);
    const codesByTable = new Map<string, AccessCodeInfo[]>();
    for (const code of codes) {
      const list = codesByTable.get(code.tableId) ?? [];
      list.push(code);
      codesByTable.set(code.tableId, list);
    }
    return {
      tables: tables.map((table) => ({ ...table, codes: codesByTable.get(table.id) ?? [] })),
      settings
    };
  }

  /* ---------------------------------------------------------------------- */
  /* 成员 / 个人专属码                                                       */
  /* ---------------------------------------------------------------------- */

  async listChefTables(userId: string): Promise<AccessTable[]> {
    if (!isWellFormedIdentifier(userId)) return [];
    const result = await this.pool.query<TableRow>(
      `SELECT t.id, t.name, t.emoji, t.position
       FROM memberships m
       JOIN dining_tables t ON t.id = m.table_id
       WHERE m.user_id = $1 AND m.is_chef = true
       ORDER BY t.position ASC, t.created_at ASC, t.id ASC`,
      [userId]
    );
    return result.rows.map(mapTable);
  }

  async memberOverview(): Promise<{ tables: AccessTable[]; members: MemberInfo[] }> {
    const [tables, members] = await Promise.all([
      this.listTables(),
      this.pool.query<MemberRow>(
        `${MEMBER_SELECT}
         ORDER BY u.is_admin DESC, u.created_at ASC, u.id ASC,
                  t.position ASC, t.id ASC`
      )
    ]);
    return { tables, members: groupMemberRows(members.rows) };
  }

  private async readMember(
    client: Pool | PoolClient,
    memberId: string
  ): Promise<MemberInfo> {
    const result = await client.query<MemberRow>(
      `${MEMBER_SELECT} WHERE u.id = $1
       ORDER BY t.position ASC, t.id ASC`,
      [memberId]
    );
    const member = groupMemberRows(result.rows)[0];
    if (!member) throw httpError(404, '没有找到这个成员。', 'MEMBER_NOT_FOUND');
    return member;
  }

  private readMemberPlaces(value: unknown): Array<{ tableId: string; isChef: boolean }> {
    if (!Array.isArray(value) || value.length === 0) {
      throw httpError(400, '至少给这个成员一个地方。', 'BAD_MEMBER_PLACES');
    }
    if (value.length > 200) {
      throw httpError(400, '成员的地方太多了。', 'BAD_MEMBER_PLACES');
    }
    const merged = new Map<string, boolean>();
    for (const raw of value) {
      if (!isPlainObject(raw)) {
        throw httpError(400, '成员的地方格式不正确。', 'BAD_MEMBER_PLACES');
      }
      if (typeof raw.tableId !== 'string' || !isWellFormedIdentifier(raw.tableId)) {
        throw httpError(400, '请选择要点餐的地方。', 'BAD_MEMBER_PLACES');
      }
      const isChef =
        raw.isChef === undefined
          ? false
          : readBoolean(raw.isChef, '后厨身份', 'BAD_MEMBER_PLACES');
      merged.set(raw.tableId, (merged.get(raw.tableId) ?? false) || isChef);
    }
    return [...merged.entries()].map(([tableId, isChef]) => ({ tableId, isChef }));
  }

  private async assertTablesExist(
    client: PoolClient,
    places: Array<{ tableId: string; isChef: boolean }>
  ): Promise<void> {
    const tableIds = places.map((place) => place.tableId);
    const result = await client.query<{ id: string }>(
      'SELECT id FROM dining_tables WHERE id = ANY($1::text[])',
      [tableIds]
    );
    const found = new Set(result.rows.map((row) => row.id));
    if (tableIds.some((tableId) => !found.has(tableId))) {
      throw httpError(400, '有一个地方不存在了，请刷新后再试。', 'BAD_MEMBER_PLACES');
    }
  }

  private async readMemberName(
    client: PoolClient,
    value: unknown,
    excludeId?: string
  ): Promise<string> {
    const name = readText(value, {
      label: '成员名字',
      min: 1,
      max: 20,
      code: 'BAD_MEMBER_NAME',
      required: true
    });
    const duplicate = await client.query(
      `SELECT 1 FROM users
       WHERE lower(btrim(name)) = lower(btrim($1))
         AND ($2::text IS NULL OR id <> $2)`,
      [name, excludeId ?? null]
    );
    if ((duplicate.rowCount ?? 0) > 0) {
      throw httpError(409, `已经有一个叫「${name}」的成员了。`, 'MEMBER_NAME_EXISTS');
    }
    return name;
  }

  async createMember(input: unknown): Promise<MemberInfo> {
    if (!isPlainObject(input)) throw httpError(400, '请求格式不正确。', 'BAD_JSON');
    const isAdmin =
      input.isAdmin === undefined
        ? false
        : readBoolean(input.isAdmin, '主理人身份', 'BAD_MEMBER_ADMIN');
    const places = this.readMemberPlaces(input.places);
    if (input.disabled !== undefined) {
      throw httpError(400, '新建成员不能直接停用。', 'BAD_MEMBER_DISABLED');
    }

    return withTransaction(this.pool, async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_member_names')::bigint)"
      );
      const name = await this.readMemberName(client, input.name);
      await this.assertTablesExist(client, places);
      const code = await this.generateUniqueCode(client);
      const id = `usr_${crypto.randomUUID()}`;
      await client.query(
        `INSERT INTO users(id, name, code, is_admin)
         VALUES ($1, $2, $3, $4)`,
        [id, name, code, isAdmin]
      );
      for (const place of places) {
        await client.query(
          'INSERT INTO memberships(user_id, table_id, is_chef) VALUES ($1, $2, $3)',
          [id, place.tableId, place.isChef]
        );
      }
      return this.readMember(client, id);
    });
  }

  async updateMember(memberId: unknown, input: unknown): Promise<MemberInfo> {
    if (typeof memberId !== 'string' || !isWellFormedIdentifier(memberId)) {
      throw httpError(404, '没有找到这个成员。', 'MEMBER_NOT_FOUND');
    }
    if (!isPlainObject(input)) throw httpError(400, '请求格式不正确。', 'BAD_JSON');

    const hasName = input.name !== undefined;
    const hasIsAdmin = input.isAdmin !== undefined;
    const hasPlaces = input.places !== undefined;
    const hasDisabled = input.disabled !== undefined;
    if (!hasName && !hasIsAdmin && !hasPlaces && !hasDisabled) {
      throw httpError(400, '没有要修改的内容。', 'BAD_JSON');
    }
    const isAdmin = hasIsAdmin
      ? readBoolean(input.isAdmin, '主理人身份', 'BAD_MEMBER_ADMIN')
      : undefined;
    const disabled = hasDisabled
      ? readBoolean(input.disabled, '停用状态', 'BAD_MEMBER_DISABLED')
      : undefined;
    const places = hasPlaces ? this.readMemberPlaces(input.places) : undefined;

    return withTransaction(this.pool, async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('xiaoliangkou_member_names')::bigint)"
      );
      const currentResult = await client.query<{
        id: string;
        name: string;
        is_admin: boolean;
        disabled_at: Date | string | null;
      }>(
        'SELECT id, name, is_admin, disabled_at FROM users WHERE id = $1 FOR UPDATE',
        [memberId]
      );
      const current = currentResult.rows[0];
      if (!current) throw httpError(404, '没有找到这个成员。', 'MEMBER_NOT_FOUND');

      const nextName = hasName
        ? await this.readMemberName(client, input.name, memberId)
        : current.name;
      const nextIsAdmin = isAdmin ?? current.is_admin;
      let disabledAt = current.disabled_at;
      if (disabled === true && !disabledAt) disabledAt = new Date();
      if (disabled === false) disabledAt = null;

      if (places) await this.assertTablesExist(client, places);

      await client.query(
        `UPDATE users
         SET name = $2, is_admin = $3, disabled_at = $4, updated_at = now()
         WHERE id = $1`,
        [memberId, nextName, nextIsAdmin, disabledAt]
      );

      if (places) {
        const existingResult = await client.query<{ table_id: string }>(
          'SELECT table_id FROM memberships WHERE user_id = $1',
          [memberId]
        );
        const nextIds = new Set(places.map((place) => place.tableId));
        const removed = existingResult.rows
          .map((row) => row.table_id)
          .filter((tableId) => !nextIds.has(tableId));
        for (const place of places) {
          await client.query(
            `INSERT INTO memberships(user_id, table_id, is_chef)
             VALUES ($1, $2, $3)
             ON CONFLICT (user_id, table_id)
             DO UPDATE SET is_chef = EXCLUDED.is_chef`,
            [memberId, place.tableId, place.isChef]
          );
        }
        if (removed.length > 0) {
          await client.query(
            'DELETE FROM memberships WHERE user_id = $1 AND table_id = ANY($2::text[])',
            [memberId, removed]
          );
          // 被移出某个地方后，这个人在那里的登录状态立即失效。
          await client.query(
            'DELETE FROM order_sessions WHERE user_id = $1 AND table_id = ANY($2::text[])',
            [memberId, removed]
          );
        }
      }

      if (disabled === true) {
        await client.query('DELETE FROM order_sessions WHERE user_id = $1', [memberId]);
      }

      return this.readMember(client, memberId);
    });
  }

  async resetMemberCode(memberId: unknown): Promise<MemberInfo> {
    if (typeof memberId !== 'string' || !isWellFormedIdentifier(memberId)) {
      throw httpError(404, '没有找到这个成员。', 'MEMBER_NOT_FOUND');
    }
    return withTransaction(this.pool, async (client) => {
      const current = await client.query(
        'SELECT id FROM users WHERE id = $1 FOR UPDATE',
        [memberId]
      );
      if ((current.rowCount ?? 0) === 0) {
        throw httpError(404, '没有找到这个成员。', 'MEMBER_NOT_FOUND');
      }
      const code = await this.generateUniqueCode(client);
      await client.query(
        'UPDATE users SET code = $2, updated_at = now() WHERE id = $1',
        [memberId, code]
      );
      // 旧专属码立即作废；已经登录的设备下次请求会回到入口页。
      await client.query('DELETE FROM order_sessions WHERE user_id = $1', [memberId]);
      return this.readMember(client, memberId);
    });
  }

  async deleteMember(memberId: unknown): Promise<void> {
    if (typeof memberId !== 'string' || !isWellFormedIdentifier(memberId)) {
      throw httpError(404, '没有找到这个成员。', 'MEMBER_NOT_FOUND');
    }
    const result = await this.pool.query('DELETE FROM users WHERE id = $1 RETURNING id', [
      memberId
    ]);
    if ((result.rowCount ?? 0) === 0) {
      throw httpError(404, '没有找到这个成员。', 'MEMBER_NOT_FOUND');
    }
  }
}
