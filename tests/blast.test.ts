import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ApproachingDeadlineTask } from '../src/api.js';
import {
  computeJitterDelayMs,
  createBlastWebhookServer,
  formatEarlyWarningMessage,
  formatJid,
  formatReviewNotificationMessage,
  processBlastQueue,
  runEarlyWarningBlast,
} from '../src/services/blast.service.js';

const tempDirs: string[] = [];

function createTempLogPath(prefix = 'bot-blast-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return path.join(dir, 'logs', 'blast.log');
}

function makeTask(
  overrides: Partial<ApproachingDeadlineTask> & { id: string; code: number },
): ApproachingDeadlineTask {
  return {
    title: `Tugas ${overrides.id}`,
    division: 'PEMROGRAMAN',
    status: 'IN_PROGRESS',
    priority: 'HIGH',
    deadline: '2026-12-12T10:00:00.000Z',
    remainingHours: 18,
    assignee: {
      id: `user-${overrides.code}`,
      name: `Anggota ${overrides.code}`,
      phone: `6281110000${overrides.code}`,
    },
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('formatJid and jitter delay helpers', () => {
  it('formats phone numbers and @c.us JIDs properly and rejects invalid inputs', () => {
    assert.equal(formatJid(' 628123456789@c.us '), '628123456789@c.us');
    assert.equal(formatJid('+62 812-3456-7890'), '6281234567890@c.us');
    assert.equal(formatJid(''), '');
    assert.equal(formatJid('   '), '');
    assert.equal(formatJid('abc-xyz'), '');
    assert.equal(formatJid('@c.us'), '');
  });

  it('computes jitter delay strictly within [minMs, maxMs]', () => {
    assert.equal(computeJitterDelayMs(3000, 7000, () => 0), 3000);
    assert.equal(computeJitterDelayMs(3000, 7000, () => 0.999999), 7000);
    assert.equal(computeJitterDelayMs(3000, 7000, () => 1), 7000);
    for (let i = 0; i < 50; i++) {
      const delay = computeJitterDelayMs(3000, 7000);
      assert.ok(Number.isInteger(delay));
      assert.ok(delay >= 3000 && delay <= 7000);
    }
  });
});

describe('BL-01: Early Warning sequential blast & anti-ban throttling', () => {
  it('delivers sequential personal messages to 5 team members with 3000..7000ms inter-message delays', async () => {
    const blastLogFile = createTempLogPath();
    const tasks: ApproachingDeadlineTask[] = [
      makeTask({
        id: 'T-101',
        code: 101,
        title: 'Kalibrasi Sensor Api',
        division: 'ELEKTRIK',
        status: 'TODO',
        remainingHours: 12,
        assignee: { id: 'u1', name: 'Budi', phone: '628111111111' },
      }),
      makeTask({
        id: 'T-102',
        code: 102,
        title: 'Rakit Sasis Kaki',
        division: 'MEKANIK',
        status: 'IN_PROGRESS',
        remainingHours: 24,
        assignee: { id: 'u2', name: 'Siti', phone: '628222222222' },
      }),
      makeTask({
        id: 'T-103',
        code: 103,
        title: 'Implementasi PID Walker',
        division: 'PEMROGRAMAN',
        status: 'IN_PROGRESS',
        remainingHours: 36,
        assignee: { id: 'u3', name: 'Andi', phone: '628333333333' },
      }),
      makeTask({
        id: 'T-104',
        code: 104,
        title: 'Wiring Power Distribution',
        division: 'ELEKTRIK',
        status: 'TODO',
        remainingHours: 40,
        assignee: { id: 'u4', name: 'Dewi', phone: '628444444444' },
      }),
      makeTask({
        id: 'T-105',
        code: 105,
        title: 'Testing Deteksi Korban',
        division: 'PEMROGRAMAN',
        status: 'TODO',
        remainingHours: 45,
        assignee: { id: 'u5', name: 'Rizky', phone: '628555555555' },
      }),
      // Multiple tasks for Budi -> grouped into Budi's single personal message
      makeTask({
        id: 'T-106',
        code: 106,
        title: 'Cek Tegangan Baterai',
        division: 'ELEKTRIK',
        status: 'IN_PROGRESS',
        remainingHours: 8,
        assignee: { id: 'u1', name: 'Budi', phone: '+62 811-1111-111' },
      }),
      // Unassigned & missing phone tasks -> skipped
      makeTask({
        id: 'T-107',
        code: 107,
        assignee: null,
      }),
      makeTask({
        id: 'T-108',
        code: 108,
        assignee: { id: 'u8', name: 'Tanpa HP', phone: null },
      }),
    ];

    const events: string[] = [];
    const sentMessages: Array<{ jid: string; text: string }> = [];
    const sleepCalls: number[] = [];
    let inFlight = 0;
    let maxConcurrent = 0;

    const summary = await runEarlyWarningBlast({
      hours: 48,
      fetchApproachingTasks: async (hours) => {
        assert.equal(hours, 48);
        return tasks;
      },
      sendMessage: async (jid, text) => {
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        events.push(`send:${jid}`);
        await Promise.resolve();
        sentMessages.push({ jid, text });
        inFlight--;
      },
      sleepFn: async (ms) => {
        events.push(`sleep:${ms}`);
        sleepCalls.push(ms);
      },
      blastLogFile,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    assert.equal(maxConcurrent, 1);
    assert.equal(summary.totalTasks, 8);
    assert.equal(summary.totalRecipients, 5);
    assert.equal(summary.sentCount, 5);
    assert.equal(summary.failedCount, 0);
    assert.equal(summary.delaysMs.length, 4);
    assert.equal(sleepCalls.length, 4);

    for (const delay of summary.delaysMs) {
      assert.ok(delay >= 3000 && delay <= 7000, `Expected delay in 3000..7000, got ${delay}`);
    }

    // Verify strict alternating sequence: send, sleep, send, sleep, ...
    assert.equal(events[0], 'send:628111111111@c.us');
    assert.ok(events[1].startsWith('sleep:'));
    assert.equal(events[2], 'send:628222222222@c.us');

    // Verify exact message format for Budi (2 grouped tasks) and Siti (1 task)
    const expectedBudiMsg = formatEarlyWarningMessage('Budi', [tasks[0], tasks[5]]);
    assert.equal(sentMessages[0].text, expectedBudiMsg);
    assert.ok(sentMessages[0].text.includes('⚠️ *PERINGATAN DINI SPRINTTRACK ABINARA*'));
    assert.ok(sentMessages[0].text.includes('📌 *[T-101] Kalibrasi Sensor Api*'));
    assert.ok(sentMessages[0].text.includes('📌 *[T-106] Cek Tegangan Baterai*'));
    assert.ok(
      sentMessages[0].text.includes('Ketik: *update T-101 in_progress* atau *log T-101 [aktivitas]*'),
    );

    const expectedSitiMsg = formatEarlyWarningMessage('Siti', [tasks[1]]);
    assert.equal(sentMessages[1].text, expectedSitiMsg);
    assert.ok(
      sentMessages[1].text.includes('Ketik: *update T-102 in_progress* atau *log T-102 [aktivitas]*'),
    );
  });

  it('triggers batch cooldown pause when blasting more than 20 messages', async () => {
    const blastLogFile = createTempLogPath();
    const items = Array.from({ length: 25 }, (_, i) => ({
      phone: `628100000${String(i + 1).padStart(2, '0')}`,
      recipientName: `Dev ${i + 1}`,
      message: `Pesan ke-${i + 1}`,
      type: 'EARLY_WARNING' as const,
      taskIds: [`T-${i + 1}`],
    }));

    const sleepCalls: number[] = [];
    const result = await processBlastQueue(items, {
      sendMessage: async () => {},
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
      },
      batchSize: 20,
      batchRestMs: 30_000,
      blastLogFile,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    assert.equal(result.totalRecipients, 25);
    assert.equal(result.sentCount, 25);
    assert.equal(result.failedCount, 0);
    assert.equal(result.batchCooldownCount, 1);
    assert.equal(sleepCalls.length, 24);
    assert.equal(sleepCalls[19], 30_000);
    for (let i = 0; i < sleepCalls.length; i++) {
      if (i !== 19) {
        assert.ok(sleepCalls[i] >= 3000 && sleepCalls[i] <= 7000);
      }
    }
  });
});

describe('BL-02: Fault isolation on invalid WA target / Wid error', () => {
  it('logs failure for recipient #2 and continues delivering to recipients #3, #4, #5', async () => {
    const blastLogFile = createTempLogPath();
    const items = [1, 2, 3, 4, 5].map((n) => ({
      phone: `6289900000${n}`,
      recipientName: `Member ${n}`,
      message: `Reminder untuk Member ${n}`,
      type: 'EARLY_WARNING' as const,
      taskIds: [`T-20${n}`],
    }));

    const deliveredTo: string[] = [];
    const warnings: string[] = [];

    const result = await processBlastQueue(items, {
      sendMessage: async (jid) => {
        if (jid === '62899000002@c.us') {
          throw new Error('Evaluation failed: Error: Wid error');
        }
        deliveredTo.push(jid);
      },
      sleepFn: async () => {},
      blastLogFile,
      log: {
        info: () => {},
        warn: (msg) => warnings.push(msg),
        error: () => {},
      },
    });

    assert.equal(result.totalRecipients, 5);
    assert.equal(result.sentCount, 4);
    assert.equal(result.failedCount, 1);
    assert.deepEqual(deliveredTo, [
      '62899000001@c.us',
      '62899000003@c.us',
      '62899000004@c.us',
      '62899000005@c.us',
    ]);
    assert.ok(warnings.some((w) => w.includes('Evaluation failed: Error: Wid error')));

    assert.equal(fs.existsSync(blastLogFile), true);
    const logContent = fs.readFileSync(blastLogFile, 'utf8');
    assert.ok(logContent.includes('[FAILED] [EARLY_WARNING] jid=62899000002@c.us'));
    assert.ok(logContent.includes('Evaluation failed: Error: Wid error'));
    assert.ok(logContent.includes('[SENT] [EARLY_WARNING] jid=62899000003@c.us'));
    assert.ok(logContent.includes('[SENT] [EARLY_WARNING] jid=62899000004@c.us'));
    assert.ok(logContent.includes('[SENT] [EARLY_WARNING] jid=62899000005@c.us'));
  });
});

describe('formatReviewNotificationMessage', () => {
  it('formats APPROVED notification matching exact specification', () => {
    const text = formatReviewNotificationMessage({
      taskId: 'T-301',
      title: 'Integrasi IMU BNO055',
      decision: 'APPROVED',
      reviewerName: 'Staff Ahli Ahmad',
      assigneePhone: '628123456789',
    });

    assert.equal(
      text,
      [
        '🎉 *TUGAS SELESAI (DONE)*',
        '',
        'Selamat! Tugas *[T-301] Integrasi IMU BNO055* telah disetujui oleh *Staff Ahli Ahmad* dan resmi berstatus *DONE*. Terima kasih atas kontribusi Anda!',
      ].join('\n'),
    );
  });

  it('formats REJECTED notification with revision note and fallback dash', () => {
    const rejectedWithNote = formatReviewNotificationMessage({
      taskId: 'T-302',
      title: 'Desain Bracket Kamera',
      decision: 'REJECTED',
      reviewerName: 'Kadiv Mekanik',
      assigneePhone: '628123456789',
      revisionNote: 'Tebal bracket kurang 2mm di sisi kiri',
    });

    assert.equal(
      rejectedWithNote,
      [
        '🚨 *CATATAN REVISI TUGAS*',
        '',
        'Tugas *[T-302] Desain Bracket Kamera* memerlukan perbaikan dari Staff Ahli (*Kadiv Mekanik*).',
        '',
        '📝 *Catatan Revisi*:',
        '"Tebal bracket kurang 2mm di sisi kiri"',
        '',
        'Status tugas dikembalikan ke *IN_PROGRESS*. Silakan perbaiki dan ajukan kembali jika sudah selesai.',
      ].join('\n'),
    );

    const rejectedWithoutNote = formatReviewNotificationMessage({
      taskId: 'T-303',
      title: 'Tes Motor',
      decision: 'REJECTED',
      reviewerName: 'Kadiv Elektrik',
      assigneePhone: '628123456789',
      revisionNote: null,
    });
    assert.ok(rejectedWithoutNote.includes('"-"\n'));
  });
});

describe('createBlastWebhookServer authentication and routes', () => {
  it('rejects invalid API key with 401 and handles authorized review and early-warning requests with 200', async () => {
    const blastLogFile = createTempLogPath();
    const sentMessages: Array<{ jid: string; text: string }> = [];

    const server = createBlastWebhookServer({
      apiKey: 'super-secret-bot-key',
      blastLogFile,
      sleepFn: async () => {},
      sendMessage: async (jid, text) => {
        sentMessages.push({ jid, text });
      },
      fetchApproachingTasks: async () => [
        makeTask({
          id: 'T-401',
          code: 401,
          title: 'Cek LiDAR',
          assignee: { id: 'u1', name: 'Nadia', phone: '628777888999' },
        }),
      ],
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      assert.deepEqual(await healthRes.json(), { status: 'ok' });

      const unauthRes = await fetch(`${baseUrl}/notify/review`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bot-api-key': 'wrong-key',
        },
        body: JSON.stringify({
          taskId: 'T-400',
          title: 'Test',
          decision: 'APPROVED',
          reviewerName: 'Reviewer',
          assigneePhone: '62812345',
        }),
      });
      assert.equal(unauthRes.status, 401);

      const missingKeyRes = await fetch(`${baseUrl}/trigger/early-warning`, {
        method: 'POST',
      });
      assert.equal(missingKeyRes.status, 401);

      const reviewRes = await fetch(`${baseUrl}/notify/review`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bot-api-key': 'super-secret-bot-key',
        },
        body: JSON.stringify({
          taskId: 'T-400',
          title: 'Kalibrasi Kompas',
          decision: 'REJECTED',
          reviewerName: 'Staff Ahli Dani',
          assigneeName: 'Bima',
          assigneePhone: '628123456789',
          revisionNote: 'Offset kalibrasi masih miring 5 derajat',
        }),
      });
      assert.equal(reviewRes.status, 200);
      const reviewBody = (await reviewRes.json()) as {
        status: string;
        result: { sentCount: number; failedCount: number };
      };
      assert.equal(reviewBody.status, 'ok');
      assert.equal(reviewBody.result.sentCount, 1);
      assert.equal(reviewBody.result.failedCount, 0);

      const triggerRes = await fetch(`${baseUrl}/trigger/early-warning`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bot-api-key': 'super-secret-bot-key',
        },
        body: JSON.stringify({ hours: 24 }),
      });
      assert.equal(triggerRes.status, 200);
      const triggerBody = (await triggerRes.json()) as {
        status: string;
        result: { totalTasks: number; sentCount: number };
      };
      assert.equal(triggerBody.status, 'ok');
      assert.equal(triggerBody.result.totalTasks, 1);
      assert.equal(triggerBody.result.sentCount, 1);

      assert.equal(sentMessages.length, 2);
      assert.equal(sentMessages[0].jid, '628123456789@c.us');
      assert.ok(sentMessages[0].text.includes('🚨 *CATATAN REVISI TUGAS*'));
      assert.equal(sentMessages[1].jid, '628777888999@c.us');
      assert.ok(sentMessages[1].text.includes('📌 *[T-401] Cek LiDAR*'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
