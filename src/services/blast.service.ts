import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { api, type ApproachingDeadlineTask } from '../api.js';
import { isBotReady, sendBotMessage } from '../bot.js';
import { config } from '../config.js';
import { logger } from '../logger.js';

export type BlastMessageType = 'EARLY_WARNING' | 'REVIEW_NOTIFICATION';
export type ReviewDecision = 'APPROVED' | 'REJECTED';

export interface ReviewNotificationPayload {
  taskId: string;
  title: string;
  decision: ReviewDecision;
  reviewerName: string;
  assigneeName?: string;
  assigneePhone: string;
  revisionNote?: string | null;
}

export interface BlastQueueItem {
  phone: string;
  recipientName?: string;
  message: string;
  type: BlastMessageType;
  taskIds?: string[];
}

export interface BlastQueueDeps {
  sendMessage?: (jid: string, text: string) => Promise<unknown>;
  sleepFn?: (ms: number) => Promise<void>;
  minDelayMs?: number;
  maxDelayMs?: number;
  batchSize?: number;
  batchRestMs?: number;
  randomFn?: () => number;
  blastLogFile?: string;
  log?: Pick<typeof logger, 'info' | 'warn' | 'error'>;
}

export interface BlastQueueResult {
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  delaysMs: number[];
  batchCooldownCount: number;
}

export interface EarlyWarningBlastDeps extends BlastQueueDeps {
  hours?: number;
  fetchApproachingTasks?: (hours: number) => Promise<ApproachingDeadlineTask[]>;
}

export interface EarlyWarningBlastSummary extends BlastQueueResult {
  totalTasks: number;
}

export interface BlastWebhookDeps extends EarlyWarningBlastDeps {
  apiKey?: string;
}

export interface EarlyWarningSchedulerOptions {
  intervalMs?: number;
  hours?: number;
  isReady?: () => boolean;
  runBlast?: () => Promise<EarlyWarningBlastSummary>;
  log?: Pick<typeof logger, 'info' | 'warn' | 'error'>;
}

let blastQueueLock: Promise<void> = Promise.resolve();

function withBlastLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = blastQueueLock.then(fn, fn);
  blastQueueLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function formatJid(phone: string): string {
  if (typeof phone !== 'string') return '';
  const trimmed = phone.trim();
  if (!trimmed) return '';

  if (trimmed.includes('@c.us')) {
    const localPart = trimmed.split('@')[0]?.trim();
    return localPart ? trimmed : '';
  }

  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  return `${digits}@c.us`;
}

function formatDeadlineWib(deadline: string): string {
  const date = new Date(deadline);
  if (Number.isNaN(date.getTime())) {
    return deadline || '-';
  }
  const formatted = date.toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${formatted} WIB`;
}

function formatRemainingHours(hours: number): number {
  if (!Number.isFinite(hours)) return 0;
  return Math.max(0, Math.round(hours * 10) / 10);
}

export function formatEarlyWarningMessage(
  assigneeName: string,
  tasks: ApproachingDeadlineTask[],
): string {
  if (tasks.length === 0) return '';

  const taskBlocks = tasks.map((task) => {
    const taskId = task.id || `T-${task.code}`;
    const formattedDeadline = formatDeadlineWib(task.deadline);
    const remainingHours = formatRemainingHours(task.remainingHours);
    return [
      `📌 *[${taskId}] ${task.title}*`,
      `• Divisi: ${task.division}`,
      `• Status: ${task.status}`,
      `• Batas Waktu: ${formattedDeadline} (Sisa ${remainingHours} jam)`,
    ].join('\n');
  });

  const firstTaskId = tasks[0].id || `T-${tasks[0].code}`;

  return [
    '⚠️ *PERINGATAN DINI SPRINTTRACK ABINARA*',
    '',
    `Halo *${assigneeName}*, sistem mendeteksi tugas Anda mendekati batas waktu pengerjaan:`,
    '',
    taskBlocks.join('\n\n'),
    '',
    'Mohon segera lakukan update progres pengerjaan dengan membalas chat ini:',
    `Ketik: *update ${firstTaskId} in_progress* atau *log ${firstTaskId} [aktivitas]*`,
  ].join('\n');
}

export function formatReviewNotificationMessage(payload: ReviewNotificationPayload): string {
  if (payload.decision === 'APPROVED') {
    return [
      '🎉 *TUGAS SELESAI (DONE)*',
      '',
      `Selamat! Tugas *[${payload.taskId}] ${payload.title}* telah disetujui oleh *${payload.reviewerName}* dan resmi berstatus *DONE*. Terima kasih atas kontribusi Anda!`,
    ].join('\n');
  }

  const note = payload.revisionNote?.trim() ? payload.revisionNote.trim() : '-';
  return [
    '🚨 *CATATAN REVISI TUGAS*',
    '',
    `Tugas *[${payload.taskId}] ${payload.title}* memerlukan perbaikan dari Staff Ahli (*${payload.reviewerName}*).`,
    '',
    '📝 *Catatan Revisi*:',
    `"${note}"`,
    '',
    'Status tugas dikembalikan ke *IN_PROGRESS*. Silakan perbaiki dan ajukan kembali jika sudah selesai.',
  ].join('\n');
}

export function computeJitterDelayMs(
  minMs: number = config.blastMinDelayMs,
  maxMs: number = config.blastMaxDelayMs,
  randomFn: () => number = Math.random,
): number {
  const safeMin = Math.max(0, Math.floor(Math.min(minMs, maxMs)));
  const safeMax = Math.max(safeMin, Math.floor(Math.max(minMs, maxMs)));
  const raw = randomFn();
  const clamped = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 0.999999999999) : 0;
  return safeMin + Math.floor(clamped * (safeMax - safeMin + 1));
}

function appendBlastAuditLog(
  entry: {
    status: 'SENT' | 'FAILED';
    type: BlastMessageType;
    jid: string;
    recipientName?: string;
    taskIds?: string[];
    error?: string;
  },
  blastLogFile: string = config.blastLogFile,
): void {
  const resolvedPath = path.resolve(blastLogFile);
  const timestamp = new Date().toISOString();
  const tasksPart = entry.taskIds?.length ? ` tasks=[${entry.taskIds.join(',')}]` : '';
  const namePart = entry.recipientName ? ` name="${entry.recipientName}"` : '';
  const errorPart = entry.error ? ` error="${entry.error}"` : '';
  const line = `[${timestamp}] [${entry.status}] [${entry.type}] jid=${entry.jid}${namePart}${tasksPart}${errorPart}\n`;

  try {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    fs.appendFileSync(resolvedPath, line, 'utf8');
  } catch (err) {
    console.error('Gagal menulis ke file log blast:', err);
  }
}

export async function processBlastQueue(
  items: BlastQueueItem[],
  deps: BlastQueueDeps = {},
): Promise<BlastQueueResult> {
  return withBlastLock(async () => {
    const sendMessage = deps.sendMessage ?? sendBotMessage;
    const sleepFn =
      deps.sleepFn ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const minDelayMs = deps.minDelayMs ?? config.blastMinDelayMs;
    const maxDelayMs = deps.maxDelayMs ?? config.blastMaxDelayMs;
    const batchSize = deps.batchSize ?? 20;
    const batchRestMs = deps.batchRestMs ?? 30_000;
    const randomFn = deps.randomFn ?? Math.random;
    const blastLogFile = deps.blastLogFile ?? config.blastLogFile;
    const log = deps.log ?? logger;

    const delaysMs: number[] = [];
    let sentCount = 0;
    let failedCount = 0;
    let batchCooldownCount = 0;

    for (let index = 0; index < items.length; index++) {
      if (index > 0) {
        if (batchSize > 0 && index % batchSize === 0 && batchRestMs > 0) {
          batchCooldownCount++;
          log.info(
            `⏳ Batch cooldown blast (${index} pesan diproses), jeda ${batchRestMs}ms sebelum batch berikutnya...`,
          );
          await sleepFn(batchRestMs);
          delaysMs.push(batchRestMs);
        } else {
          const jitterMs = computeJitterDelayMs(minDelayMs, maxDelayMs, randomFn);
          await sleepFn(jitterMs);
          delaysMs.push(jitterMs);
        }
      }

      const item = items[index];
      const jid = formatJid(item.phone);
      if (!jid) {
        failedCount++;
        const reason = `Nomor WhatsApp tidak valid atau kosong: "${item.phone}"`;
        log.warn(
          `⚠️ Gagal mengirim blast [${item.type}] ke ${item.recipientName ?? item.phone}: ${reason}`,
        );
        appendBlastAuditLog(
          {
            status: 'FAILED',
            type: item.type,
            jid: item.phone || '-',
            recipientName: item.recipientName,
            taskIds: item.taskIds,
            error: reason,
          },
          blastLogFile,
        );
        continue;
      }

      try {
        await sendMessage(jid, item.message);
        sentCount++;
        log.info(`📤 Blast [${item.type}] terkirim ke ${jid}`);
        appendBlastAuditLog(
          {
            status: 'SENT',
            type: item.type,
            jid,
            recipientName: item.recipientName,
            taskIds: item.taskIds,
          },
          blastLogFile,
        );
      } catch (err) {
        failedCount++;
        const errMessage = err instanceof Error ? err.message : String(err);
        log.warn(`⚠️ Gagal mengirim blast [${item.type}] ke ${jid}: ${errMessage}`, err);
        appendBlastAuditLog(
          {
            status: 'FAILED',
            type: item.type,
            jid,
            recipientName: item.recipientName,
            taskIds: item.taskIds,
            error: errMessage,
          },
          blastLogFile,
        );
      }
    }

    return {
      totalRecipients: items.length,
      sentCount,
      failedCount,
      delaysMs,
      batchCooldownCount,
    };
  });
}

export async function runEarlyWarningBlast(
  deps: EarlyWarningBlastDeps = {},
): Promise<EarlyWarningBlastSummary> {
  const hours = deps.hours ?? config.earlyWarningHours;
  const fetchApproachingTasks = deps.fetchApproachingTasks ?? api.approachingDeadlineTasks;
  const tasks = await fetchApproachingTasks(hours);

  const groupedByRecipient = new Map<
    string,
    { phone: string; assigneeName: string; tasks: ApproachingDeadlineTask[] }
  >();

  for (const task of tasks) {
    const rawPhone = task.assignee?.phone?.trim();
    if (!task.assignee || !rawPhone) {
      continue;
    }

    const normalizedJid = formatJid(rawPhone);
    const groupKey = normalizedJid || rawPhone;
    const existing = groupedByRecipient.get(groupKey);
    if (existing) {
      existing.tasks.push(task);
    } else {
      groupedByRecipient.set(groupKey, {
        phone: normalizedJid || rawPhone,
        assigneeName: task.assignee.name || 'Anggota Tim',
        tasks: [task],
      });
    }
  }

  const queueItems: BlastQueueItem[] = [];
  for (const group of groupedByRecipient.values()) {
    queueItems.push({
      phone: group.phone,
      recipientName: group.assigneeName,
      message: formatEarlyWarningMessage(group.assigneeName, group.tasks),
      type: 'EARLY_WARNING',
      taskIds: group.tasks.map((t) => t.id || `T-${t.code}`),
    });
  }

  if (queueItems.length === 0) {
    return {
      totalTasks: tasks.length,
      totalRecipients: 0,
      sentCount: 0,
      failedCount: 0,
      delaysMs: [],
      batchCooldownCount: 0,
    };
  }

  const result = await processBlastQueue(queueItems, deps);
  return {
    totalTasks: tasks.length,
    ...result,
  };
}

export async function sendReviewNotification(
  payload: ReviewNotificationPayload,
  deps: BlastQueueDeps = {},
): Promise<BlastQueueResult> {
  const message = formatReviewNotificationMessage(payload);
  return processBlastQueue(
    [
      {
        phone: payload.assigneePhone,
        recipientName: payload.assigneeName,
        message,
        type: 'REVIEW_NOTIFICATION',
        taskIds: [payload.taskId],
      },
    ],
    deps,
  );
}

function isValidBotApiKey(provided: string | string[] | undefined, expected: string): boolean {
  if (!expected || typeof provided !== 'string') {
    return false;
  }
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const maxBytes = 1024 * 1024;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};

  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('INVALID_JSON_OBJECT');
  }
  return parsed as Record<string, unknown>;
}

function parseReviewPayload(body: Record<string, unknown>): ReviewNotificationPayload | null {
  const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const rawDecision = typeof body.decision === 'string' ? body.decision.trim().toUpperCase() : '';
  const reviewerName = typeof body.reviewerName === 'string' ? body.reviewerName.trim() : '';
  const assigneePhone =
    typeof body.assigneePhone === 'string'
      ? body.assigneePhone.trim()
      : typeof body.phone === 'string'
        ? body.phone.trim()
        : '';
  const assigneeName = typeof body.assigneeName === 'string' ? body.assigneeName.trim() : undefined;
  const revisionNote =
    body.revisionNote === null
      ? null
      : typeof body.revisionNote === 'string'
        ? body.revisionNote
        : undefined;

  if (
    !taskId ||
    !title ||
    (rawDecision !== 'APPROVED' && rawDecision !== 'REJECTED') ||
    !reviewerName ||
    !assigneePhone
  ) {
    return null;
  }

  return {
    taskId,
    title,
    decision: rawDecision,
    reviewerName,
    assigneeName,
    assigneePhone,
    revisionNote,
  };
}

export function createBlastWebhookServer(deps: BlastWebhookDeps = {}): http.Server {
  const expectedApiKey = deps.apiKey ?? config.botApiKey;
  const log = deps.log ?? logger;

  return http.createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const requestUrl = new URL(req.url ?? '/', 'http://localhost');
    const pathname = requestUrl.pathname;

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }

    if (!isValidBotApiKey(req.headers['x-bot-api-key'], expectedApiKey)) {
      sendJson(res, 401, { message: 'Unauthorized' });
      return;
    }

    if (method === 'POST' && pathname === '/notify/review') {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        const isTooLarge = err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE';
        sendJson(res, isTooLarge ? 413 : 400, {
          message: isTooLarge ? 'Payload terlalu besar.' : 'Body JSON tidak valid.',
        });
        return;
      }

      const payload = parseReviewPayload(body);
      if (!payload) {
        sendJson(res, 400, { message: 'Payload notifikasi review tidak valid.' });
        return;
      }

      try {
        const result = await sendReviewNotification(payload, deps);
        sendJson(res, 200, { status: 'ok', result });
      } catch (err) {
        log.error('Gagal memproses webhook /notify/review', err);
        sendJson(res, 500, { message: 'Gagal memproses notifikasi review.' });
      }
      return;
    }

    if (method === 'POST' && pathname === '/trigger/early-warning') {
      let body: Record<string, unknown> = {};
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { message: 'Body JSON tidak valid.' });
        return;
      }

      const hours =
        typeof body.hours === 'number' && Number.isFinite(body.hours) && body.hours > 0
          ? body.hours
          : deps.hours;

      try {
        const result = await runEarlyWarningBlast({ ...deps, hours });
        sendJson(res, 200, { status: 'ok', result });
      } catch (err) {
        log.error('Gagal memproses webhook /trigger/early-warning', err);
        sendJson(res, 500, { message: 'Gagal menjalankan early warning blast.' });
      }
      return;
    }

    sendJson(res, 404, { message: 'Not Found' });
  });
}

export function startEarlyWarningScheduler(options: EarlyWarningSchedulerOptions = {}): {
  stop: () => void;
} {
  const intervalMs = options.intervalMs ?? config.earlyWarningIntervalMs;
  const hours = options.hours ?? config.earlyWarningHours;
  const isReady = options.isReady ?? isBotReady;
  const runBlast = options.runBlast ?? (() => runEarlyWarningBlast({ hours }));
  const log = options.log ?? logger;

  let inFlight = false;

  const timer = setInterval(async () => {
    if (!isReady() || inFlight) {
      return;
    }

    inFlight = true;
    try {
      const summary = await runBlast();
      if (summary.totalRecipients > 0) {
        log.info(
          `⏰ Early Warning selesai: ${summary.sentCount}/${summary.totalRecipients} penerima terkirim (${summary.failedCount} gagal, ${summary.totalTasks} tugas).`,
        );
      }
    } catch (err) {
      log.error('⚠️ Gagal menjalankan scheduler Early Warning blast', err);
    } finally {
      inFlight = false;
    }
  }, intervalMs);
  timer.unref?.();

  return {
    stop: () => {
      clearInterval(timer);
    },
  };
}
