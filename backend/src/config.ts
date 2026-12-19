import fs from 'node:fs';
import path from 'node:path';

export type TrustProxySetting = boolean | number | string;

export interface StartupConfig {
  port: number;
  databaseUrl: string;
  uploadDir: string;
  notifyConfigFile: string;
  aiConfigFile: string;
  trustProxy: TrustProxySetting;
}

function firstExisting(candidates: string[]): string {
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

/**
 * 默认读取当前工作目录下的 config/<name>。
 * 本地从 backend 启动时，如果后端目录下没有配置，则回退到仓库根目录的 config/，
 * 这样现有的 config/notify.json、config/ai.json 无需复制。Docker 中 cwd=/app，
 * 会自然落到 /app/config/<name>。
 */
export function resolveConfigFile(
  envKey: 'NOTIFY_CONFIG_FILE' | 'AI_CONFIG_FILE',
  name: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const envValue = env[envKey];
  const configured = typeof envValue === 'string' ? envValue.trim() : '';
  if (configured) return path.resolve(configured);

  const cwd = process.cwd();
  return firstExisting([
    path.join(cwd, 'config', name),
    path.resolve(cwd, '..', 'config', name)
  ]);
}

export function resolveLegacyDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = typeof env.LEGACY_DATA_DIR === 'string' ? env.LEGACY_DATA_DIR.trim() : '';
  if (configured) return path.resolve(configured);

  // Docker 部署默认挂载到 /legacy-data；本地开发默认读取仓库根目录 data/。
  if (fs.existsSync('/legacy-data')) return '/legacy-data';
  return path.resolve(process.cwd(), '..', 'data');
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 3000;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT 必须是 1 到 65535 之间的整数。');
  }
  return port;
}

function parseTrustProxy(value: string | undefined): TrustProxySetting {
  const normalized = (value ?? '').trim().toLowerCase();
  if (!normalized) return 1; // 默认信任 Caddy 这一层反向代理，使限流能拿到真实客户端 IP。
  if (normalized === 'false' || normalized === '0') return false;
  if (normalized === 'true') return true;
  if (/^\d+$/.test(normalized)) return Number(normalized);
  return normalized;
}

export function loadStartupConfig(env: NodeJS.ProcessEnv = process.env): StartupConfig {
  const databaseUrl = typeof env.DATABASE_URL === 'string' ? env.DATABASE_URL.trim() : '';
  if (!databaseUrl) {
    throw new Error('DATABASE_URL 未配置。');
  }

  const uploadDirValue = typeof env.UPLOAD_DIR === 'string' && env.UPLOAD_DIR.trim()
    ? env.UPLOAD_DIR.trim()
    : './uploads';

  return {
    port: parsePort(env.PORT),
    databaseUrl,
    uploadDir: path.resolve(uploadDirValue),
    notifyConfigFile: resolveConfigFile('NOTIFY_CONFIG_FILE', 'notify.json', env),
    aiConfigFile: resolveConfigFile('AI_CONFIG_FILE', 'ai.json', env),
    trustProxy: parseTrustProxy(env.TRUST_PROXY)
  };
}
