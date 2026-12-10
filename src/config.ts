import dotenv from 'dotenv';

dotenv.config();

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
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
  blastLogFile: process.env.BLAST_LOG_FILE || './logs/blast.log',
  blastWebhookPort: parseNonNegativeInt(process.env.BOT_WEBHOOK_PORT, 0),
  earlyWarningIntervalMs: parsePositiveInt(
    process.env.EARLY_WARNING_INTERVAL_MS,
    60 * 60 * 1000,
  ),
  earlyWarningHours: parsePositiveInt(process.env.EARLY_WARNING_HOURS, 48),
  blastMinDelayMs: parsePositiveInt(process.env.BLAST_MIN_DELAY_MS, 3000),
  blastMaxDelayMs: parsePositiveInt(process.env.BLAST_MAX_DELAY_MS, 7000),
  reconnectDelayMs: parsePositiveInt(process.env.RECONNECT_DELAY_MS, 10_000),
  reconnectMaxDelayMs: parsePositiveInt(process.env.RECONNECT_MAX_DELAY_MS, 40_000),
  puppeteerExecutablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
};
