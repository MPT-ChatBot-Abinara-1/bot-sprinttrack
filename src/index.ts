import type http from 'node:http';
import { startBot, stopBot, triggerWatchdogReconnect } from './bot.js';
import { config } from './config.js';
import { logger } from './logger.js';
import {
  createBlastWebhookServer,
  startEarlyWarningScheduler,
} from './services/blast.service.js';
import { createProcessHandlers } from './watchdog.js';

logger.info('Memulai SprintTrack WhatsApp Bot...');

const earlyWarningScheduler = startEarlyWarningScheduler();
let webhookServer: http.Server | null = null;

if (config.blastWebhookPort > 0) {
  webhookServer = createBlastWebhookServer();
  webhookServer.on('error', (err) => {
    logger.error('⚠️ Blast webhook server mengalami error', err);
  });
  webhookServer.listen(config.blastWebhookPort, () => {
    logger.info(`🌐 Blast webhook server aktif di port ${config.blastWebhookPort}`);
  });
}

const handlers = createProcessHandlers({
  stop: async () => {
    earlyWarningScheduler.stop();
    if (webhookServer) {
      const serverToClose = webhookServer;
      webhookServer = null;
      await new Promise<void>((resolve) => {
        if (!serverToClose.listening) {
          resolve();
          return;
        }
        serverToClose.close(() => resolve());
      });
    }
    await stopBot();
  },
});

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
