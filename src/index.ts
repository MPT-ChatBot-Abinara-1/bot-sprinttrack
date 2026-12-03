import { startBot, triggerWatchdogReconnect } from './bot.js';
import { logger } from './logger.js';
import { createProcessHandlers } from './watchdog.js';

logger.info('Memulai SprintTrack WhatsApp Bot...');

const handlers = createProcessHandlers();

process.on('unhandledRejection', (reason) => {
  handlers.handleUnhandledRejection(reason);
});

process.on('uncaughtException', (err) => {
  handlers.handleUncaughtException(err);
});

process.on('SIGINT', () => {
  void handlers.handleShutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void handlers.handleShutdown('SIGTERM');
});

startBot().catch((err) => {
  logger.error(
    'Gagal menginisialisasi bot pada percobaan awal, menjadwalkan watchdog reconnect',
    err,
  );
  triggerWatchdogReconnect(err instanceof Error ? err.message : 'STARTUP_ERROR');
});
