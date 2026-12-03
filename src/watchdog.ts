import { isPuppeteerTransientError, stopBot, triggerWatchdogReconnect } from './bot.js';
import { logger } from './logger.js';

export interface ProcessGuardDeps {
  stop?: () => Promise<void>;
  onRecoverableCrash?: (reason: string) => void;
  log?: Pick<typeof logger, 'info' | 'warn' | 'error'>;
  exit?: (code: number) => void;
  shutdownTimeoutMs?: number;
}

export function createProcessHandlers(deps: ProcessGuardDeps = {}) {
  const stop = deps.stop ?? stopBot;
  const onRecoverableCrash = deps.onRecoverableCrash ?? triggerWatchdogReconnect;
  const log = deps.log ?? logger;
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const shutdownTimeoutMs = deps.shutdownTimeoutMs ?? 15_000;

  let shutdownInProgress = false;

  const handleShutdown = async (signal: string): Promise<void> => {
    if (shutdownInProgress) {
      log.warn(`Sinyal ${signal} diterima saat proses shutdown sudah berjalan.`);
      return;
    }
    shutdownInProgress = true;
    log.info(`\nMenerima sinyal ${signal}, menghentikan bot secara anggun...`);

    const forceTimer = setTimeout(() => {
      log.error('Timeout graceful shutdown terlampaui, menutup proses secara paksa.');
      exit(1);
    }, shutdownTimeoutMs);
    forceTimer.unref?.();

    try {
      await stop();
      clearTimeout(forceTimer);
      log.info('Bot dan browser Puppeteer berhasil dihentikan secara bersih.');
      exit(0);
    } catch (err) {
      clearTimeout(forceTimer);
      log.error('Terjadi error saat graceful shutdown bot', err);
      exit(1);
    }
  };

  const handleUnhandledRejection = (reason: unknown): void => {
    log.error('⚠️ Unhandled Promise Rejection tertangkap (proses tetap dijaga aktif)', reason);
    if (!shutdownInProgress && isPuppeteerTransientError(reason)) {
      const msg = reason instanceof Error ? reason.message : String(reason);
      onRecoverableCrash(`unhandledRejection: ${msg}`);
    }
  };

  const handleUncaughtException = (err: Error): void => {
    log.error('⚠️ Uncaught Exception tertangkap (proses tetap dijaga aktif)', err);
    if (!shutdownInProgress && isPuppeteerTransientError(err)) {
      onRecoverableCrash(`uncaughtException: ${err.message}`);
    }
  };

  return {
    handleShutdown,
    handleUnhandledRejection,
    handleUncaughtException,
  };
}
