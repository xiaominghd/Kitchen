import fs from 'node:fs/promises';
import { Pool } from 'pg';
import { loadStartupConfig } from './config';
import { consoleLogger, type Logger } from './logger';
import { createPool } from './db/pool';
import { migrateDatabase } from './db/sql';
import { ensureUploadDirs } from './services/images';
import { Notifier } from './services/notify';
import { AiService } from './services/ai';
import { AccessService } from './services/access';
import { createApp } from './app';

const logger: Logger = consoleLogger;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function prepareDatabase(pool: Pool): Promise<void> {
  const maxAttempts = 10;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await migrateDatabase(pool);
      return;
    } catch (error) {
      if (attempt === maxAttempts) throw error;
      logger.warn(`[启动] 数据库暂不可用（第 ${attempt} 次），稍后重试。`);
      await sleep(Math.min(attempt * 1000, 5000));
    }
  }
}

async function main(): Promise<void> {
  const config = loadStartupConfig();
  await fs.mkdir(config.uploadDir, { recursive: true });
  await ensureUploadDirs(config.uploadDir);

  const pool = createPool(config.databaseUrl);
  pool.on('error', (error) => {
    logger.error(`[数据库] 空闲连接异常：${error.name}`);
  });

  try {
    await prepareDatabase(pool);
  } catch (error) {
    logger.error(`[启动] 数据库初始化失败：${error instanceof Error ? error.name : 'UnknownError'}`);
    await pool.end();
    process.exitCode = 1;
    return;
  }

  const notify = new Notifier({ configPath: config.notifyConfigFile, logger });
  const ai = new AiService({ configPath: config.aiConfigFile, logger });
  const access = new AccessService({ pool });
  if (process.env.ADMIN_PASSWORD) {
    try {
      const seeded = await access.seedAdminPassword(process.env.ADMIN_PASSWORD);
      logger.info(seeded ? '[权限] 已根据 ADMIN_PASSWORD 初始化管理密码。' : '[权限] 管理密码已存在，忽略 ADMIN_PASSWORD。');
    } catch {
      logger.error('[权限] ADMIN_PASSWORD 不合法，未初始化管理密码，请到后厨页面设置。');
    }
  }
  const { app, close } = createApp({
    pool,
    uploadDir: config.uploadDir,
    notify,
    ai,
    access,
    logger,
    trustProxy: config.trustProxy
  });

  const server = app.listen(config.port);
  server.on('error', (error) => {
    logger.error(`[启动] API 监听失败：${error.name}`);
    close();
    void pool.end().finally(() => {
      process.exitCode = 1;
    });
  });

  server.on('listening', () => {
    notify.logStatus();
    const aiStatus = ai.getStatus();
    logger.info(`[启动] HelloKitchen API 已启动：http://localhost:${config.port}`);
    logger.info(`[AI] ${aiStatus.enabled && aiStatus.configured ? '已启用' : '未启用或未配置'}，模型 ${aiStatus.model}`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`[启动] 收到 ${signal}，正在关闭服务。`);
    close();
    const forceTimer = setTimeout(() => {
      logger.error('[启动] 关闭超时，强制退出。');
      process.exit(1);
    }, 8000);
    forceTimer.unref();
    server.close(() => {
      void pool.end()
        .then(() => {
          clearTimeout(forceTimer);
          process.exit(0);
        })
        .catch(() => {
          clearTimeout(forceTimer);
          process.exit(1);
        });
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

void main();
