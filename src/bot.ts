import fs from 'fs';
import os from 'os';
import path from 'path';
import pkg from 'whatsapp-web.js';
import qrcode from 'qrcode-terminal';
import { config } from './config.js';
import { handleCommand } from './commands.js';
import { logger } from './logger.js';

const { Client, LocalAuth } = pkg;

export const PUPPETEER_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-extensions',
  '--disable-gpu',
  '--disable-accelerated-2d-canvas',
  '--disable-features=IsolateOrigins,site-per-process,AsyncDns',
  '--disable-site-isolation-trials',
];

const SESSION_LOCK_FILES = [
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  'DevToolsActivePort',
];

const BACKUP_SKIP_NAMES = new Set([
  ...SESSION_LOCK_FILES,
  'LOCK',
  'Cache',
  'Code Cache',
  'GPUCache',
  'GrShaderCache',
  'ShaderCache',
  'Crashpad',
  'BrowserMetrics',
  'CacheStorage',
]);

const CHROMIUM_TEMP_PATTERNS = [
  /^puppeteer_dev_(?:chrome_)?profile-/i,
  /^\.?org\.chromium\.Chromium\./i,
  /^chromium-/i,
  /^scoped_dir\d+/i,
  /^chrome_BITS_/i,
];

const SESSION_EPHEMERAL_CACHE_SUBDIRS = [
  ['Default', 'Cache'],
  ['Default', 'Code Cache'],
  ['Default', 'GPUCache'],
  ['Default', 'GrShaderCache'],
  ['Default', 'ShaderCache'],
  ['Default', 'Service Worker', 'CacheStorage'],
  ['Crashpad', 'reports'],
];

export interface ParsedMessageCommand {
  sender: string;
  command: string;
  args: string[];
  rawText: string;
}

export interface IncomingMessageLike {
  id?: { _serialized?: string };
  isStatus?: boolean;
  from?: string;
  to?: string;
  author?: string;
  fromMe?: boolean;
  body?: string;
  reply: (content: string) => Promise<unknown>;
  getContact?: () => Promise<{
    number?: string;
    isMe?: boolean;
    id?: { _serialized?: string; server?: string };
  }>;
}

export interface BotClientLike {
  info?: { wid?: { _serialized?: string } };
  on: (event: string, listener: (...args: any[]) => void) => unknown;
  initialize: () => Promise<void>;
  destroy: () => Promise<void>;
  sendMessage?: (chatId: string, content: string) => Promise<unknown>;
  getContactLidAndPhone?: (
    userIds: string[],
  ) => Promise<Array<{ lid?: string; pn?: string }>>;
  getContactById?: (contactId: string) => Promise<{
    number?: string;
    isMe?: boolean;
    id?: { _serialized?: string; server?: string };
  }>;
}

export interface BotLifecycleDeps {
  sessionDir?: string;
  sessionBackupDir?: string;
  reconnectDelayMs?: number;
  reconnectMaxDelayMs?: number;
  qrGenerate?: (qr: string, opts: { small: boolean }) => void;
  commandHandler?: typeof handleCommand;
  log?: Pick<typeof logger, 'info' | 'warn' | 'error'>;
  onAuthFailureExit?: () => void;
  onReconnect?: () => Promise<void>;
  cleanupCache?: (sessionDir: string) => void;
  backupSession?: (sessionDir: string, backupDir: string) => boolean;
  autoBackupOnReady?: boolean;
  preserveReconnectAttempt?: boolean;
}

let botReady = false;
let isShuttingDown = false;
let activeClient: BotClientLike | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let sessionBackupTimer: ReturnType<typeof setInterval> | null = null;
let tempCleanupTimer: ReturnType<typeof setInterval> | null = null;

export function isBotReady(): boolean {
  return botReady;
}

export function setBotReady(ready: boolean): void {
  botReady = ready;
}

export async function sendBotMessage(jid: string, text: string): Promise<void> {
  if (!isBotReady() || !activeClient || typeof activeClient.sendMessage !== 'function') {
    throw new Error('WhatsApp Bot belum siap untuk mengirim pesan.');
  }
  await activeClient.sendMessage(jid, text);
}

export function getReconnectAttempt(): number {
  return reconnectAttempt;
}

export function calculateReconnectDelayMs(
  attempt: number,
  baseDelayMs: number = config.reconnectDelayMs,
  maxDelayMs?: number,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const multiplier = 2 ** Math.min(safeAttempt - 1, 2);
  const cap = maxDelayMs ?? baseDelayMs * 4;
  return Math.min(baseDelayMs * multiplier, cap);
}

export function isPuppeteerTransientError(err: unknown): boolean {
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err ?? '');
  return /TargetCloseError|ProtocolError|Execution context was destroyed|Session closed|Target closed|Navigation failed|browser has disconnected|ENOMEM|Out of Memory/i.test(
    text,
  );
}

const GROUP_COMMAND_KEYWORDS = new Set([
  'ping',
  'help',
  'bantuan',
  'tugas',
  'update',
  'log',
  'selesai',
  'done',
  'kerjakan',
  'mulai',
  'progres',
  'progress',
  'review',
]);

export function parseMessageCommand(
  message: Pick<IncomingMessageLike, 'isStatus' | 'from' | 'author' | 'body'>,
): ParsedMessageCommand | null {
  if (message.isStatus === true) return null;
  if (!message.from) return null;

  const isGroup = message.from.endsWith('@g.us');
  if (
    !isGroup &&
    !message.from.endsWith('@c.us') &&
    !message.from.endsWith('@lid')
  ) {
    return null;
  }

  const rawText = message.body?.trim();
  if (!rawText) return null;

  const [rawCommand, ...args] = rawText.split(/\s+/);
  const hasPrefix = /^[/!.]/.test(rawCommand);
  const command = rawCommand.replace(/^[/!.]+/, '').toLowerCase();
  if (!command) return null;

  if (isGroup && !hasPrefix && !GROUP_COMMAND_KEYWORDS.has(command)) {
    return null;
  }

  const sender = isGroup ? (message.author?.trim() || message.from) : message.from;

  return {
    sender,
    command,
    args,
    rawText,
  };
}

function getCandidateSessionFolders(resolvedSessionDir: string): Set<string> {
  const folders = new Set<string>([path.join(resolvedSessionDir, 'session')]);
  try {
    if (fs.existsSync(resolvedSessionDir)) {
      for (const entry of fs.readdirSync(resolvedSessionDir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith('session')) {
          folders.add(path.join(resolvedSessionDir, entry.name));
        }
      }
    }
  } catch {
    // Direktori sesi belum tersedia atau tidak dapat dibaca
  }
  return folders;
}

export function cleanupTemporarySocketCache(sessionDir: string = config.sessionDir): void {
  const resolvedSessionDir = path.resolve(sessionDir);
  const candidateSessionFolders = getCandidateSessionFolders(resolvedSessionDir);

  for (const folder of candidateSessionFolders) {
    for (const file of SESSION_LOCK_FILES) {
      const filePath = path.join(folder, file);
      try {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
          logger.info(`🧹 Cache socket sementara dihapus: ${filePath}`);
        }
      } catch {
        // File sedang terkunci atau sudah terhapus
      }
    }
  }

  const webCacheDir = path.resolve(path.dirname(resolvedSessionDir), '.wwebjs_cache');
  try {
    if (fs.existsSync(webCacheDir)) {
      fs.rmSync(webCacheDir, { recursive: true, force: true });
      logger.info(`🧹 Cache sementara dihapus: ${webCacheDir}`);
    }
  } catch {
    // Abaikan jika gagal menghapus cache sementara
  }
}

function copyDirectorySafely(sourceDir: string, targetDir: string): number {
  let copiedFiles = 0;
  fs.mkdirSync(targetDir, { recursive: true });

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const entry of entries) {
    if (BACKUP_SKIP_NAMES.has(entry.name)) {
      continue;
    }

    const srcPath = path.join(sourceDir, entry.name);
    const destPath = path.join(targetDir, entry.name);

    try {
      if (entry.isDirectory()) {
        copiedFiles += copyDirectorySafely(srcPath, destPath);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, destPath);
        copiedFiles++;
      }
    } catch {
      // Lewati file yang sedang dikunci oleh Chromium agar backup tetap berjalan aman
    }
  }

  return copiedFiles;
}

export function backupSessionDirectory(
  sessionDir: string = config.sessionDir,
  backupDir: string = config.sessionBackupDir,
  log: Pick<typeof logger, 'info' | 'warn' | 'error'> = logger,
): boolean {
  const resolvedSource = path.resolve(sessionDir);
  const resolvedBackup = path.resolve(backupDir);

  if (!fs.existsSync(resolvedSource)) {
    return false;
  }

  const stagingDir = `${resolvedBackup}.tmp-${process.pid}-${Date.now()}`;
  try {
    const copiedCount = copyDirectorySafely(resolvedSource, stagingDir);
    if (copiedCount === 0) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      return false;
    }

    fs.rmSync(resolvedBackup, { recursive: true, force: true });
    try {
      fs.renameSync(stagingDir, resolvedBackup);
    } catch {
      copyDirectorySafely(stagingDir, resolvedBackup);
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }

    log.info(`💾 Backup sesi WhatsApp berhasil disimpan (${copiedCount} file): ${resolvedBackup}`);
    return true;
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    log.warn('⚠️ Gagal membuat backup folder sesi WhatsApp', err);
    return false;
  }
}

export function restoreSessionBackupIfMissing(
  sessionDir: string = config.sessionDir,
  backupDir: string = config.sessionBackupDir,
  log: Pick<typeof logger, 'info' | 'warn' | 'error'> = logger,
): boolean {
  const resolvedSession = path.resolve(sessionDir);
  const resolvedBackup = path.resolve(backupDir);

  if (!fs.existsSync(resolvedBackup)) {
    return false;
  }

  let hasSessionContent = false;
  try {
    if (fs.existsSync(resolvedSession)) {
      const entries = fs.readdirSync(resolvedSession);
      hasSessionContent = entries.some((name) => name.startsWith('session'));
    }
  } catch {
    hasSessionContent = false;
  }

  if (hasSessionContent) {
    return false;
  }

  try {
    const restoredCount = copyDirectorySafely(resolvedBackup, resolvedSession);
    if (restoredCount > 0) {
      log.info(
        `♻️ Memulihkan folder sesi WhatsApp dari backup (${restoredCount} file): ${resolvedSession}`,
      );
      return true;
    }
  } catch (err) {
    log.warn('⚠️ Gagal memulihkan sesi WhatsApp dari backup', err);
  }
  return false;
}

export interface TempCleanupOptions {
  tempDir?: string;
  sessionDir?: string;
  maxAgeMs?: number;
  nowMs?: number;
  log?: Pick<typeof logger, 'info' | 'warn' | 'error'>;
}

export function cleanupChromiumTempCache(options: TempCleanupOptions = {}): number {
  const tempDir = path.resolve(options.tempDir ?? os.tmpdir());
  const sessionDir = options.sessionDir ? path.resolve(options.sessionDir) : null;
  const maxAgeMs = options.maxAgeMs ?? config.tempCacheMaxAgeMs;
  const nowMs = options.nowMs ?? Date.now();
  const log = options.log ?? logger;
  let removedCount = 0;

  try {
    if (fs.existsSync(tempDir)) {
      const entries = fs.readdirSync(tempDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!CHROMIUM_TEMP_PATTERNS.some((pattern) => pattern.test(entry.name))) {
          continue;
        }
        const fullPath = path.join(tempDir, entry.name);
        try {
          const stat = fs.statSync(fullPath);
          if (nowMs - stat.mtimeMs < maxAgeMs) {
            continue;
          }
          fs.rmSync(fullPath, { recursive: true, force: true });
          removedCount++;
        } catch {
          // Lewati folder temp yang masih digunakan proses Chromium aktif
        }
      }
    }
  } catch {
    // Abaikan jika folder temp tidak dapat dibaca
  }

  if (sessionDir) {
    for (const folder of getCandidateSessionFolders(sessionDir)) {
      for (const segments of SESSION_EPHEMERAL_CACHE_SUBDIRS) {
        const cacheDir = path.join(folder, ...segments);
        try {
          if (!fs.existsSync(cacheDir)) continue;
          const entries = fs.readdirSync(cacheDir);
          for (const item of entries) {
            const itemPath = path.join(cacheDir, item);
            try {
              const stat = fs.statSync(itemPath);
              if (nowMs - stat.mtimeMs < maxAgeMs) continue;
              fs.rmSync(itemPath, { recursive: true, force: true });
              removedCount++;
            } catch {
              // Lewati file cache yang sedang terkunci
            }
          }
        } catch {
          // Abaikan jika subdirektori cache tidak tersedia
        }
      }
    }
  }

  if (removedCount > 0) {
    log.info(`🧹 Pembersihan cache sementara Chromium selesai (${removedCount} item dihapus).`);
  }
  return removedCount;
}

export function attachClientLifecycle(
  client: BotClientLike,
  deps: BotLifecycleDeps = {},
): {
  clearReconnectTimer: () => void;
  dispatchMessage: (message: IncomingMessageLike) => Promise<void>;
  scheduleReconnect: (reason?: string) => void;
} {
  const sessionDir = deps.sessionDir ?? config.sessionDir;
  const sessionBackupDir = deps.sessionBackupDir ?? config.sessionBackupDir;
  const reconnectDelayMs = deps.reconnectDelayMs ?? config.reconnectDelayMs;
  const reconnectMaxDelayMs = deps.reconnectMaxDelayMs;
  const qrGenerate = deps.qrGenerate ?? ((qr, opts) => qrcode.generate(qr, opts));
  const commandHandler = deps.commandHandler ?? handleCommand;
  const log = deps.log ?? logger;
  const cleanupCache = deps.cleanupCache ?? cleanupTemporarySocketCache;
  const backupSession =
    deps.backupSession ?? ((src, dest) => backupSessionDirectory(src, dest, log));
  const onAuthFailureExit = deps.onAuthFailureExit ?? (() => process.exit(1));

  isShuttingDown = false;
  if (!deps.preserveReconnectAttempt) {
    reconnectAttempt = 0;
  }

  // Mencegah loop balasan diri sendiri saat mode tes "Message Yourself"
  const pendingBotReplies = new Map<string, number>();
  const processedMessageIds = new Set<string>();

  const claimMessageId = (message: IncomingMessageLike): boolean => {
    const msgId = message.id?._serialized;
    if (!msgId) return true;
    if (processedMessageIds.has(msgId)) return false;
    processedMessageIds.add(msgId);
    const expiry = setTimeout(() => {
      processedMessageIds.delete(msgId);
    }, 60_000);
    expiry.unref?.();
    return true;
  };

  const logIncomingEvent = (eventName: 'message' | 'message_create', message: IncomingMessageLike) => {
    const preview = (message.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    log.info(
      `[WA Event:${eventName}] from=${message.from ?? '-'} to=${message.to ?? '-'} fromMe=${Boolean(message.fromMe)} isStatus=${Boolean(message.isStatus)} body="${preview}"`,
    );
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const trackOutgoingReply = (replyText: string) => {
    pendingBotReplies.set(replyText, (pendingBotReplies.get(replyText) ?? 0) + 1);
    const expiry = setTimeout(() => {
      const remaining = (pendingBotReplies.get(replyText) ?? 1) - 1;
      if (remaining <= 0) {
        pendingBotReplies.delete(replyText);
      } else {
        pendingBotReplies.set(replyText, remaining);
      }
    }, 30_000);
    expiry.unref?.();
  };

  const consumeOwnReplyIfTracked = (body?: string): boolean => {
    if (!body) return false;
    const count = pendingBotReplies.get(body);
    if (!count || count <= 0) return false;
    if (count === 1) {
      pendingBotReplies.delete(body);
    } else {
      pendingBotReplies.set(body, count - 1);
    }
    return true;
  };

  const resolveSenderJid = async (message: IncomingMessageLike, fallbackSender: string): Promise<string> => {
    if (fallbackSender.endsWith('@c.us')) {
      return fallbackSender;
    }

    const lidLocalPart = fallbackSender.split('@')[0]?.replace(/\D/g, '') ?? '';

    if (fallbackSender.endsWith('@lid') && typeof client.getContactLidAndPhone === 'function') {
      try {
        const mappings = await client.getContactLidAndPhone([fallbackSender]);
        const pn = mappings?.[0]?.pn?.trim();
        if (pn) {
          const pnDigits = pn.replace(/@c\.us$/i, '').replace(/\D/g, '');
          if (pnDigits && pnDigits !== lidLocalPart) {
            return `${pnDigits}@c.us`;
          }
        }
      } catch {
        // Abaikan jika getContactLidAndPhone gagal, lanjut ke getContact
      }
    }

    try {
      const contact = await message.getContact?.();
      if (contact?.id?._serialized?.endsWith('@c.us')) {
        return contact.id._serialized;
      }
      const digits = contact?.number?.replace(/\D/g, '');
      if (digits && contact?.id?.server !== 'lid' && digits !== lidLocalPart) {
        return `${digits}@c.us`;
      }
    } catch {
      // Abaikan jika getContact gagal, gunakan fallback
    }

    const myWid = client.info?.wid?._serialized;
    if (message.fromMe && myWid) {
      return myWid;
    }
    return fallbackSender;
  };

  const dispatchMessage = async (message: IncomingMessageLike): Promise<void> => {
    const parsed = parseMessageCommand(message);
    if (!parsed) return;

    const resolvedSender = await resolveSenderJid(message, parsed.sender);
    log.info(`[Perintah Diterima] ${resolvedSender}: "${parsed.rawText}"`);

    try {
      await commandHandler({
        sender: resolvedSender,
        command: parsed.command,
        args: parsed.args,
        reply: async (replyText: string) => {
          trackOutgoingReply(replyText);
          log.info(`[Membalas ke ${resolvedSender}]:\n${replyText}`);
          try {
            await message.reply(replyText);
          } catch (replyErr) {
            const targetChat = message.fromMe ? (message.to ?? message.from) : message.from;
            if (targetChat && typeof client.sendMessage === 'function') {
              await client.sendMessage(targetChat, replyText);
              return;
            }
            throw replyErr;
          }
        },
      });
    } catch (err) {
      log.error(`Gagal memproses perintah "${parsed.command}" dari ${resolvedSender}`, err);
    }
  };

  const scheduleReconnect = (reason?: string) => {
    if (isShuttingDown || reconnectTimer) {
      return;
    }

    reconnectAttempt += 1;
    const delayMs = calculateReconnectDelayMs(
      reconnectAttempt,
      reconnectDelayMs,
      reconnectMaxDelayMs,
    );

    log.info(
      `🔄 Menjadwalkan auto-reconnect percobaan #${reconnectAttempt} dalam ${Math.round(delayMs / 1000)} detik${reason ? ` (alasan: ${reason})` : ''}...`,
    );

    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      if (isShuttingDown) return;

      try {
        await client.destroy();
      } catch {
        // Abaikan error saat menutup sesi client lama sebelum inisialisasi ulang
      }

      cleanupCache(sessionDir);

      try {
        if (deps.onReconnect) {
          await deps.onReconnect();
        } else {
          await reconnectBot();
        }
      } catch (err) {
        log.error(`Gagal melakukan auto-reconnect percobaan #${reconnectAttempt}`, err);
        scheduleReconnect('RECONNECT_FAILED');
      }
    }, delayMs);
  };

  client.on('qr', (qr: string) => {
    log.info('\nScan QR code berikut melalui Linked Devices di WhatsApp untuk login:');
    qrGenerate(qr, { small: true });
  });

  client.on('authenticated', () => {
    log.info('🔐 Autentikasi berhasil: pertukaran kunci sesi WhatsApp selesai.');
  });

  client.on('loading_screen', (percent: number, message: string) => {
    log.info(`⏳ Memuat data WhatsApp: ${percent}% (${message})`);
  });

  client.on('ready', () => {
    botReady = true;
    reconnectAttempt = 0;
    log.info('✅ WhatsApp Bot SprintTrack berhasil terhubung dan siap menerima pesan!');
    if (deps.autoBackupOnReady || deps.backupSession) {
      backupSession(sessionDir, sessionBackupDir);
    }
  });

  client.on('auth_failure', async (msg: string) => {
    botReady = false;
    isShuttingDown = true;
    clearReconnectTimer();
    log.error('❌ Autentikasi WhatsApp gagal, menutup proses bot secara aman', msg);

    try {
      await client.destroy();
    } catch (err) {
      log.error('Gagal menghentikan client saat auth_failure', err);
    }

    onAuthFailureExit();
  });

  client.on('disconnected', (reason: string) => {
    botReady = false;
    log.warn(`⚠️ Koneksi WhatsApp Bot terputus (alasan: ${reason || 'UNKNOWN'})`, reason);

    if (isShuttingDown) {
      return;
    }

    if (reason === 'LOGOUT') {
      try {
        fs.rmSync(path.resolve(sessionBackupDir), { recursive: true, force: true });
        log.info('🧹 Backup sesi lama dihapus karena WhatsApp LOGOUT. Silakan scan QR baru.');
      } catch {
        // Abaikan jika gagal menghapus backup sesi lama
      }
    }

    cleanupCache(sessionDir);
    scheduleReconnect(reason);
  });

  client.on('message_ack', (message: IncomingMessageLike, ack: number) => {
    if (!message?.fromMe) return;
    log.info(
      `[WA Ack] to=${message.to ?? '-'} ack=${ack} id=${message.id?._serialized ?? '-'}`,
    );
  });

  client.on('message', async (message: IncomingMessageLike) => {
    logIncomingEvent('message', message);
    if (!claimMessageId(message)) return;
    await dispatchMessage(message);
  });

  client.on('message_create', async (message: IncomingMessageLike) => {
    logIncomingEvent('message_create', message);

    if (!message.fromMe) {
      if (!claimMessageId(message)) return;
      await dispatchMessage(message);
      return;
    }

    if (consumeOwnReplyIfTracked(message.body)) return;
    if (!claimMessageId(message)) return;

    const myWid = client.info?.wid?._serialized;
    let isSelfChat =
      Boolean(myWid && message.to === myWid) ||
      Boolean(message.from && message.to && message.from === message.to);

    if (!isSelfChat && myWid && message.to?.endsWith('@lid')) {
      try {
        const recipient = await client.getContactById?.(message.to);
        const myDigits = myWid.replace(/@c\.us$/i, '').replace(/\D/g, '');
        const recipientDigits = recipient?.number?.replace(/\D/g, '');
        if (recipient?.isMe || (myDigits && recipientDigits === myDigits)) {
          isSelfChat = true;
        }
      } catch {
        // Abaikan jika gagal memeriksa kontak penerima
      }
    }

    if (isSelfChat) {
      await dispatchMessage(message);
    }
  });

  return { clearReconnectTimer, dispatchMessage, scheduleReconnect };
}

export function createBot(deps: BotLifecycleDeps = {}): pkg.Client {
  const sessionDir = deps.sessionDir ?? config.sessionDir;

  const client = new Client({
    authStrategy: new LocalAuth({
      dataPath: sessionDir,
    }),
    authTimeoutMs: 120_000,
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    webVersionCache: {
      type: 'none',
    },
    puppeteer: {
      headless: true,
      protocolTimeout: 120_000,
      ...(config.puppeteerExecutablePath
        ? { executablePath: config.puppeteerExecutablePath }
        : {}),
      args: PUPPETEER_ARGS,
    },
  });

  attachClientLifecycle(client as unknown as BotClientLike, {
    autoBackupOnReady: true,
    ...deps,
  });
  return client;
}

function startMaintenanceSchedulers(): void {
  stopMaintenanceSchedulers();

  sessionBackupTimer = setInterval(() => {
    if (!isShuttingDown) {
      backupSessionDirectory(config.sessionDir, config.sessionBackupDir);
    }
  }, config.sessionBackupIntervalMs);
  sessionBackupTimer.unref?.();

  tempCleanupTimer = setInterval(() => {
    if (!isShuttingDown) {
      cleanupChromiumTempCache({
        sessionDir: config.sessionDir,
        maxAgeMs: config.tempCacheMaxAgeMs,
      });
    }
  }, config.tempCleanupIntervalMs);
  tempCleanupTimer.unref?.();
}

function stopMaintenanceSchedulers(): void {
  if (sessionBackupTimer) {
    clearInterval(sessionBackupTimer);
    sessionBackupTimer = null;
  }
  if (tempCleanupTimer) {
    clearInterval(tempCleanupTimer);
    tempCleanupTimer = null;
  }
}

async function reconnectBot(): Promise<void> {
  if (isShuttingDown) return;
  logger.info('🔄 Mencoba menginisialisasi ulang WhatsApp Bot SprintTrack...');
  restoreSessionBackupIfMissing(config.sessionDir, config.sessionBackupDir);
  const client = createBot({ preserveReconnectAttempt: true });
  activeClient = client as unknown as BotClientLike;
  await client.initialize();
}

export function triggerWatchdogReconnect(reason: string): void {
  if (isShuttingDown || reconnectTimer) {
    return;
  }

  botReady = false;
  reconnectAttempt += 1;
  const delayMs = calculateReconnectDelayMs(
    reconnectAttempt,
    config.reconnectDelayMs,
    config.reconnectMaxDelayMs,
  );

  logger.warn(
    `🛡️ Watchdog menjadwalkan restart client #${reconnectAttempt} dalam ${Math.round(delayMs / 1000)} detik (alasan: ${reason})`,
  );

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (isShuttingDown) return;

    if (activeClient) {
      const oldClient = activeClient;
      activeClient = null;
      try {
        await oldClient.destroy();
      } catch {
        // Abaikan error saat menutup instance Chromium bermasalah
      }
    }

    cleanupTemporarySocketCache(config.sessionDir);
    cleanupChromiumTempCache({
      sessionDir: config.sessionDir,
      maxAgeMs: config.tempCacheMaxAgeMs,
    });

    try {
      await reconnectBot();
    } catch (err) {
      logger.error(`Watchdog gagal menyambungkan ulang bot (percobaan #${reconnectAttempt})`, err);
      triggerWatchdogReconnect('WATCHDOG_RETRY');
    }
  }, delayMs);
}

export async function startBot(maxRetries = 5, retryDelayMs = 5000): Promise<pkg.Client> {
  isShuttingDown = false;
  botReady = false;
  reconnectAttempt = 0;

  restoreSessionBackupIfMissing(config.sessionDir, config.sessionBackupDir);
  cleanupChromiumTempCache({
    sessionDir: config.sessionDir,
    maxAgeMs: config.tempCacheMaxAgeMs,
  });
  startMaintenanceSchedulers();

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    if (isShuttingDown) {
      throw new Error('Inisialisasi WhatsApp Bot dibatalkan karena proses shutdown.');
    }

    cleanupTemporarySocketCache(config.sessionDir);
    const client = createBot();
    activeClient = client as unknown as BotClientLike;

    try {
      await client.initialize();
      return client;
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn(`[Peringatan] Percobaan inisialisasi bot ke-${attempt} gagal: ${errMsg}`);

      if (activeClient === (client as unknown as BotClientLike)) {
        activeClient = null;
      }

      try {
        await client.destroy();
      } catch {
        // abaikan error saat destroy
      }

      cleanupTemporarySocketCache(config.sessionDir);

      const isNetworkError =
        errMsg.includes('ERR_NAME_NOT_RESOLVED') ||
        errMsg.includes('ERR_INTERNET_DISCONNECTED') ||
        errMsg.includes('ERR_CONNECTION_TIMED_OUT') ||
        errMsg.includes('ERR_NETWORK_CHANGED') ||
        errMsg.includes('Navigation timeout');

      if (attempt < maxRetries && !isShuttingDown) {
        const waitTime = retryDelayMs * attempt;
        logger.info(
          `Mengulang koneksi ke WhatsApp Web dalam ${waitTime / 1000} detik... (Pastikan koneksi internet aktif)`,
        );
        await new Promise((resolve) => setTimeout(resolve, waitTime));
      } else {
        if (isNetworkError) {
          throw new Error(
            `Koneksi internet terputus atau domain web.whatsapp.com tidak dapat dijangkau (${errMsg}). Periksa koneksi internet/Wi-Fi Anda, lalu jalankan ulang bot.`,
          );
        }
        throw err;
      }
    }
  }

  throw new Error('Gagal memulai WhatsApp Bot setelah beberapa percobaan.');
}

export async function stopBot(): Promise<void> {
  isShuttingDown = true;
  botReady = false;
  reconnectAttempt = 0;

  stopMaintenanceSchedulers();

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (activeClient) {
    const clientToStop = activeClient;
    activeClient = null;
    try {
      await clientToStop.destroy();
    } catch (err) {
      logger.warn('⚠️ Terjadi kendala saat menutup instance Puppeteer', err);
    }
  }

  cleanupTemporarySocketCache(config.sessionDir);
}
