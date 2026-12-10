import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  attachClientLifecycle,
  backupSessionDirectory,
  calculateReconnectDelayMs,
  cleanupChromiumTempCache,
  getReconnectAttempt,
  restoreSessionBackupIfMissing,
  setBotReady,
  type BotClientLike,
} from '../src/bot.js';
import { createProcessHandlers } from '../src/watchdog.js';

class FakeClient extends EventEmitter implements BotClientLike {
  destroyCount = 0;
  initializeCount = 0;

  async initialize(): Promise<void> {
    this.initializeCount++;
  }

  async destroy(): Promise<void> {
    this.destroyCount++;
  }
}

const tempDirs: string[] = [];

afterEach(() => {
  setBotReady(false);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('exponential backoff auto-reconnect', () => {
  it('calculates exponential backoff delays of 10s, 20s, 40s (capped at 40s)', () => {
    assert.equal(calculateReconnectDelayMs(1, 10_000, 40_000), 10_000);
    assert.equal(calculateReconnectDelayMs(2, 10_000, 40_000), 20_000);
    assert.equal(calculateReconnectDelayMs(3, 10_000, 40_000), 40_000);
    assert.equal(calculateReconnectDelayMs(4, 10_000, 40_000), 40_000);
  });

  it('increases delay across consecutive failed reconnects and resets on ready without deleting session', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-backoff-'));
    tempDirs.push(tmpDir);
    const sessionDir = path.join(tmpDir, '.wwebjs_auth');
    const sessionProfileDir = path.join(sessionDir, 'session');
    fs.mkdirSync(sessionProfileDir, { recursive: true });
    fs.writeFileSync(path.join(sessionProfileDir, 'creds.json'), '{"ok":true}');

    const client = new FakeClient();
    const attemptTimestamps: number[] = [];
    const loggedReasons: string[] = [];

    const { clearReconnectTimer } = attachClientLifecycle(client, {
      sessionDir,
      reconnectDelayMs: 30,
      reconnectMaxDelayMs: 120,
      log: {
        info: (m) => loggedReasons.push(m),
        warn: (m) => loggedReasons.push(m),
        error: () => {},
      },
      onReconnect: async () => {
        attemptTimestamps.push(Date.now());
        if (attemptTimestamps.length < 3) {
          throw new Error('Network still down');
        }
      },
    });

    try {
      client.emit('disconnected', 'CONFLICT');
      assert.ok(loggedReasons.some((line) => line.includes('CONFLICT')));

      await new Promise((r) => setTimeout(r, 350));

      assert.equal(attemptTimestamps.length, 3);
      assert.equal(getReconnectAttempt(), 3);
      assert.equal(fs.existsSync(path.join(sessionProfileDir, 'creds.json')), true);

      client.emit('ready');
      assert.equal(getReconnectAttempt(), 0);
    } finally {
      clearReconnectTimer();
    }
  });
});

describe('session backup and recovery', () => {
  it('backs up persistent session files while skipping lock and cache folders, and restores if missing', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-backup-'));
    tempDirs.push(tmpDir);

    const sessionDir = path.join(tmpDir, '.wwebjs_auth');
    const backupDir = path.join(tmpDir, '.wwebjs_auth_backup');
    const profileDir = path.join(sessionDir, 'session', 'Default');
    const cacheDir = path.join(profileDir, 'Cache');

    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, 'LocalState'), 'session-token');
    fs.writeFileSync(path.join(sessionDir, 'session', 'SingletonLock'), 'lock');
    fs.writeFileSync(path.join(cacheDir, 'blob.bin'), 'ephemeral');

    const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
    const backedUp = backupSessionDirectory(sessionDir, backupDir, silentLog);
    assert.equal(backedUp, true);
    assert.equal(
      fs.readFileSync(path.join(backupDir, 'session', 'Default', 'LocalState'), 'utf8'),
      'session-token',
    );
    assert.equal(fs.existsSync(path.join(backupDir, 'session', 'SingletonLock')), false);
    assert.equal(fs.existsSync(path.join(backupDir, 'session', 'Default', 'Cache')), false);

    // Simulate missing primary session directory -> restore from backup
    fs.rmSync(sessionDir, { recursive: true, force: true });
    const restored = restoreSessionBackupIfMissing(sessionDir, backupDir, silentLog);
    assert.equal(restored, true);
    assert.equal(
      fs.readFileSync(path.join(sessionDir, 'session', 'Default', 'LocalState'), 'utf8'),
      'session-token',
    );
  });
});

describe('Chromium temp cache cleanup', () => {
  it('removes stale Chromium temp directories and ephemeral caches while keeping recent/unrelated files', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-chromium-clean-'));
    tempDirs.push(tmpDir);

    const fakeOsTmp = path.join(tmpDir, 'tmp');
    const sessionDir = path.join(tmpDir, '.wwebjs_auth');
    const stalePuppeteerDir = path.join(fakeOsTmp, 'puppeteer_dev_chrome_profile-abc123');
    const freshPuppeteerDir = path.join(fakeOsTmp, 'puppeteer_dev_chrome_profile-fresh');
    const unrelatedDir = path.join(fakeOsTmp, 'my-other-app');
    const sessionCacheDir = path.join(sessionDir, 'session', 'Default', 'Cache');
    const sessionAuthFile = path.join(sessionDir, 'session', 'Default', 'SessionData');

    fs.mkdirSync(stalePuppeteerDir, { recursive: true });
    fs.mkdirSync(freshPuppeteerDir, { recursive: true });
    fs.mkdirSync(unrelatedDir, { recursive: true });
    fs.mkdirSync(sessionCacheDir, { recursive: true });
    fs.writeFileSync(path.join(stalePuppeteerDir, 'tmp.dat'), 'old');
    fs.writeFileSync(path.join(sessionCacheDir, 'old-cache.dat'), 'cache');
    fs.writeFileSync(sessionAuthFile, 'keep-auth');

    const nowMs = Date.now();
    const twoHoursAgo = new Date(nowMs - 2 * 60 * 60 * 1000);
    fs.utimesSync(stalePuppeteerDir, twoHoursAgo, twoHoursAgo);
    fs.utimesSync(path.join(sessionCacheDir, 'old-cache.dat'), twoHoursAgo, twoHoursAgo);

    const removed = cleanupChromiumTempCache({
      tempDir: fakeOsTmp,
      sessionDir,
      maxAgeMs: 60 * 60 * 1000,
      nowMs,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    assert.equal(removed, 2);
    assert.equal(fs.existsSync(stalePuppeteerDir), false);
    assert.equal(fs.existsSync(path.join(sessionCacheDir, 'old-cache.dat')), false);
    assert.equal(fs.existsSync(freshPuppeteerDir), true);
    assert.equal(fs.existsSync(unrelatedDir), true);
    assert.equal(fs.existsSync(sessionAuthFile), true);
  });
});

describe('process watchdog and graceful shutdown handlers', () => {
  it('catches unhandledRejection and uncaughtException without crashing and triggers watchdog on Puppeteer errors', () => {
    const exitCodes: number[] = [];
    const crashReasons: string[] = [];
    const errors: string[] = [];

    const handlers = createProcessHandlers({
      stop: async () => {},
      onRecoverableCrash: (reason) => crashReasons.push(reason),
      exit: (code) => exitCodes.push(code),
      log: {
        info: () => {},
        warn: () => {},
        error: (msg) => errors.push(msg),
      },
    });

    handlers.handleUnhandledRejection(new Error('TargetCloseError: Protocol error'));
    handlers.handleUncaughtException(new Error('Execution context was destroyed'));

    assert.equal(exitCodes.length, 0);
    assert.equal(errors.length, 2);
    assert.equal(crashReasons.length, 2);
  });

  it('performs clean idempotent shutdown on SIGINT/SIGTERM and exits with code 0', async () => {
    let stopCalls = 0;
    const exitCodes: number[] = [];

    const handlers = createProcessHandlers({
      stop: async () => {
        stopCalls++;
      },
      exit: (code) => exitCodes.push(code),
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    await Promise.all([
      handlers.handleShutdown('SIGINT'),
      handlers.handleShutdown('SIGTERM'),
    ]);

    assert.equal(stopCalls, 1);
    assert.deepEqual(exitCodes, [0]);
  });
});
