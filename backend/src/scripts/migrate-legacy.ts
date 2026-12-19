import { consoleLogger } from '../logger';
import { resolveLegacyDataDir } from '../config';
import { createPool } from '../db/pool';
import { migrateLegacyData } from '../services/legacy-migration';

async function main(): Promise<void> {
  const databaseUrl = typeof process.env.DATABASE_URL === 'string' ? process.env.DATABASE_URL.trim() : '';
  if (!databaseUrl) {
    throw new Error('DATABASE_URL 未配置。');
  }

  const dataDir = resolveLegacyDataDir();
  const pool = createPool(databaseUrl);
  try {
    const result = await migrateLegacyData({ pool, dataDir, logger: consoleLogger });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : '未知错误';
    console.error(`[迁移] 失败：${message}`);
    process.exitCode = 1;
  });
}
