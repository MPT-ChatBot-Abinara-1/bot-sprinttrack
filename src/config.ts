import dotenv from 'dotenv';

dotenv.config();

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const config = {
  sessionDir: process.env.SESSION_DIR || './.wwebjs_auth',
  sessionBackupDir: process.env.SESSION_BACKUP_DIR || './.wwebjs_auth_backup',
  sessionBackupIntervalMs: parsePositiveInt(
    process.env.SESSION_BACKUP_INTERVAL_MS,
    30 * 60 * 1000,
  ),
  tempCleanupIntervalMs: parsePositiveInt(
    process.env.TEMP_CLEANUP_INTERVAL_MS,
    60 * 60 * 1000,
  ),
  tempCacheMaxAgeMs: parsePositiveInt(process.env.TEMP_CACHE_MAX_AGE_MS, 60 * 60 * 1000),
  apiBaseUrl: process.env.API_BASE_URL || 'http://localhost:4000/api/v1',
  botApiKey: process.env.BOT_API_KEY || '',
  logFile: process.env.LOG_FILE || './logs/bot-error.log',
  reconnectDelayMs: parsePositiveInt(process.env.RECONNECT_DELAY_MS, 10_000),
  reconnectMaxDelayMs: parsePositiveInt(process.env.RECONNECT_MAX_DELAY_MS, 40_000),
  puppeteerExecutablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
};
