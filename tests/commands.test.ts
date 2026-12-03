import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  handleCommand,
  normalizeQuickTaskId,
  normalizeTaskStatus,
  UPDATE_FORMAT_ERROR_MESSAGE,
} from '../src/commands.js';
import {
  API_TIMEOUT_MS,
  BACKEND_UNREACHABLE_MESSAGE,
  phoneFromJid,
} from '../src/api.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function createContext(command: string, args: string[], sender = '6281234567890@c.us') {
  const replies: string[] = [];
  return {
    replies,
    ctx: {
      sender,
      command,
      args,
      reply: async (text: string) => {
        replies.push(text);
      },
    },
  };
}

describe('sender normalization and status/task parsers', () => {
  it('extracts pure numeric phone number from WhatsApp JID', () => {
    assert.equal(phoneFromJid('6281234567890@c.us'), '6281234567890');
    assert.equal(phoneFromJid('+6281234567890@c.us'), '6281234567890');
  });

  it('normalizes all supported status aliases', () => {
    assert.equal(normalizeTaskStatus('todo'), 'TODO');
    assert.equal(normalizeTaskStatus('to_do'), 'TODO');
    assert.equal(normalizeTaskStatus('in_progress'), 'IN_PROGRESS');
    assert.equal(normalizeTaskStatus('progress'), 'IN_PROGRESS');
    assert.equal(normalizeTaskStatus('jalan'), 'IN_PROGRESS');
    assert.equal(normalizeTaskStatus('review'), 'REVIEW');
    assert.equal(normalizeTaskStatus('cek'), 'REVIEW');
    assert.equal(normalizeTaskStatus('done'), 'DONE');
    assert.equal(normalizeTaskStatus('selesai'), 'DONE');
    assert.equal(normalizeTaskStatus('invalid_status'), null);
  });

  it('normalizes quick task aliases like #12 and #T-101', () => {
    assert.equal(normalizeQuickTaskId('#12'), 'T-12');
    assert.equal(normalizeQuickTaskId('#T-101'), 'T-101');
    assert.equal(normalizeQuickTaskId('#t-42'), 'T-42');
    assert.equal(normalizeQuickTaskId('T-101'), 'T-101');
  });

  it('uses a 5-second timeout for backend API requests', () => {
    assert.equal(API_TIMEOUT_MS, 5_000);
  });
});

describe('update command handler', () => {
  it('replies with exact format template when arguments are missing', async () => {
    for (const args of [[], ['T-101']]) {
      const { ctx, replies } = createContext('update', args);
      await handleCommand(ctx);
      assert.deepEqual(replies, [UPDATE_FORMAT_ERROR_MESSAGE]);
    }
  });

  it('replies with valid status list when status is unrecognized without calling backend', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const { ctx, replies } = createContext('update', ['T-101', 'ngawur']);
    await handleCommand(ctx);

    assert.equal(fetchCalled, false);
    assert.equal(replies.length, 1);
    assert.match(replies[0], /tidak dikenali/i);
    assert.match(replies[0], /todo/);
    assert.match(replies[0], /in_progress/);
    assert.match(replies[0], /review/);
    assert.match(replies[0], /done/);
  });

  it('rejects update with clear owner message when verify-ownership returns isOwner=false', async () => {
    const calls: Array<{ url: string; method?: string; body?: string; headers?: Record<string, string> }> = [];

    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method,
        body: typeof init?.body === 'string' ? init.body : undefined,
        headers: init?.headers as Record<string, string>,
      });
      return new Response(
        JSON.stringify({
          isOwner: false,
          reason: 'NOT_ASSIGNED_TO_USER',
          assignedTo: 'Budi Santoso',
          data: { isOwner: false, reason: 'NOT_ASSIGNED_TO_USER', assignedTo: 'Budi Santoso' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const { ctx, replies } = createContext('update', ['T-101', 'jalan']);
    await handleCommand(ctx);

    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/bot\/tasks\/verify-ownership$/);
    assert.equal(calls[0].method, 'POST');
    assert.equal('x-bot-api-key' in (calls[0].headers ?? {}), true);
    assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), {
      taskId: 'T-101',
      senderPhone: '6281234567890',
    });

    assert.deepEqual(replies, [
      '🚫 Akses Ditolak: Anda bukan penanggung jawab tugas *T-101*. Tugas ini ditugaskan kepada *Budi Santoso*.',
    ]);
  });

  it('replies with Staff REVIEW verification notice when backend redirects DONE to REVIEW', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];

    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (url.endsWith('/bot/tasks/verify-ownership')) {
        return new Response(JSON.stringify({ isOwner: true, data: { isOwner: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(
        JSON.stringify({
          redirectedToReview: true,
          data: { code: 101, title: 'Kalibrasi sensor', status: 'REVIEW' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const { ctx, replies } = createContext('update', ['T-101', 'done']);
    await handleCommand(ctx);

    assert.equal(calls.length, 2);
    assert.match(calls[1].url, /\/bot\/tasks\/T-101\/status$/);
    assert.equal(calls[1].method, 'PATCH');
    assert.equal(JSON.parse(calls[1].body ?? '{}').status, 'DONE');
    assert.deepEqual(replies, [
      '✅ Status tugas *T-101* berhasil diajukan ke *REVIEW*. Menunggu verifikasi dari Staff Ahli / Kepala Divisi.',
    ]);
  });

  it('updates status to IN_PROGRESS and confirms automatic Kanban web sync', async () => {
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.endsWith('/bot/tasks/verify-ownership')) {
        return new Response(JSON.stringify({ isOwner: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          redirectedToReview: false,
          data: { code: 101, title: 'Rakit sasis', status: 'IN_PROGRESS' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const { ctx, replies } = createContext('update', ['T-101', 'progress']);
    await handleCommand(ctx);

    assert.deepEqual(replies, [
      '✅ Berhasil! Status tugas *T-101* kini telah diperbarui menjadi *IN_PROGRESS*. Papan Kanban web telah diperbarui secara otomatis.',
    ]);
  });

  it('supports quick syntax aliases "selesai #12" and "selesai #T-101"', async () => {
    for (const [rawArg, expectedTaskId] of [
      ['#12', 'T-12'],
      ['#T-101', 'T-101'],
    ] as const) {
      const calls: Array<{ url: string; body?: string }> = [];

      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
        if (url.endsWith('/bot/tasks/verify-ownership')) {
          return new Response(JSON.stringify({ isOwner: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            redirectedToReview: false,
            data: { code: Number(expectedTaskId.replace('T-', '')), title: 'Tugas', status: 'DONE' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      const { ctx, replies } = createContext('selesai', [rawArg]);
      await handleCommand(ctx);

      assert.equal(calls.length, 2);
      assert.deepEqual(JSON.parse(calls[0].body ?? '{}'), {
        taskId: expectedTaskId,
        senderPhone: '6281234567890',
      });
      assert.match(calls[1].url, new RegExp(`/bot/tasks/${expectedTaskId}/status$`));
      assert.equal(JSON.parse(calls[1].body ?? '{}').status, 'DONE');
      assert.deepEqual(replies, [
        `✅ Berhasil! Status tugas *${expectedTaskId}* kini telah diperbarui menjadi *DONE*. Papan Kanban web telah diperbarui secara otomatis.`,
      ]);
    }
  });
});

describe('log command handler', () => {
  it('warns when log message is empty or fewer than 3 words', async () => {
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    for (const args of [['T-101'], ['T-101', 'ok'], ['T-101', 'dua', 'kata']]) {
      const { ctx, replies } = createContext('log', args);
      await handleCommand(ctx);
      assert.equal(fetchCalled, false);
      assert.equal(replies.length, 1);
      assert.match(replies[0], /minimal 3 kata/i);
    }
  });

  it('posts descriptive log to backend and replies with formatted WIB timestamp', async () => {
    let capturedUrl = '';
    let capturedBody = '';

    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedBody = typeof init?.body === 'string' ? init.body : '';
      return new Response(
        JSON.stringify({
          data: {
            id: 'log-1',
            code: 101,
            title: 'Sensor api',
            message: '[WhatsApp] Selesai merakit sensor api',
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const { ctx, replies } = createContext('log', [
      'T-101',
      'Selesai',
      'merakit',
      'sensor',
      'api',
    ]);
    await handleCommand(ctx);

    assert.match(capturedUrl, /\/bot\/tasks\/T-101\/logs$/);
    const parsedBody = JSON.parse(capturedBody);
    assert.equal(parsedBody.phone, '6281234567890');
    assert.equal(parsedBody.message, 'Selesai merakit sensor api');

    assert.equal(replies.length, 1);
    assert.match(replies[0], /^📝 \*Log Aktivitas Dicatat\*\nTugas: \*T-101\*\nPesan: "Selesai merakit sensor api"\nWaktu: .+ WIB$/);
  });
});

describe('network failure and timeout resilience', () => {
  it('returns the exact fallback error message when backend is unreachable or times out', async () => {
    globalThis.fetch = (async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }) as typeof fetch;

    const { ctx, replies } = createContext('update', ['T-101', 'done']);
    await handleCommand(ctx);

    assert.deepEqual(replies, [BACKEND_UNREACHABLE_MESSAGE]);
  });
});
