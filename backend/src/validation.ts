import { httpError } from './errors';

/**
 * 返回 true 表示文本可以安全写入 PostgreSQL TEXT：
 * - 不含 NUL（\u0000），PostgreSQL 文本列不接受 NUL；
 * - 不含未配对的 UTF-16 代理项，避免驱动替换为 U+FFFD 后悄悄改值。
 */
export function isWellFormedText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0) return false;
    if (code >= 0xd800 && code <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export function assertWellFormedText(value: string, label: string, code: string): void {
  if (!isWellFormedText(value)) {
    throw httpError(400, `${label}包含非法字符。`, code);
  }
}

/**
 * 用于旧数据迁移：去掉会破坏 PostgreSQL 文本写入的字符，保留其余内容。
 * 旧数据迁移没有校验层可让用户修改，清理比整批失败更适合这里。
 */
export function sanitizeText(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0) continue;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        result += value[index] + value[index + 1];
        index += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    result += value[index];
  }
  return result;
}

/**
 * 只接受 number、非空字符串（如 "30"）或真正的数字字符串；
 * 布尔、数组、对象、空字符串一律返回 NaN。用于数量、分钟、开饭时间等。
 */
export function toStrictNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return Number.NaN;
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) ? numeric : Number.NaN;
  }
  return Number.NaN;
}

/** ID 参数只做与数据库字符安全相关的约束，不改变已有合法 ID 的接受范围。 */
export function isWellFormedIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && isWellFormedText(value);
}
