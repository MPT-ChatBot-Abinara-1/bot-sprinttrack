import { BotCommandContext, TaskStatus } from './types.js';
import {
  api,
  ApiError,
  BACKEND_UNREACHABLE_MESSAGE,
  phoneFromJid,
  TaskSummary,
} from './api.js';
import { logger } from './logger.js';

const STATUS_ALIAS_MAP: Record<string, TaskStatus> = {
  todo: 'TODO',
  to_do: 'TODO',
  in_progress: 'IN_PROGRESS',
  progress: 'IN_PROGRESS',
  jalan: 'IN_PROGRESS',
  review: 'REVIEW',
  cek: 'REVIEW',
  done: 'DONE',
  selesai: 'DONE',
};

export const UPDATE_FORMAT_ERROR_MESSAGE = [
  '❌ Format salah!',
  'Contoh penggunaan:',
  '*update T-101 in_progress*',
  '*update T-101 review*',
  '*update T-101 done*',
].join('\n');

export const HELP_MESSAGE = [
  '🤖 *SprintTrack Abinara Bot*',
  'Aplikasi Manajemen Sprint Tim Robotik Abinara-1',
  '',
  'Daftar Perintah:',
  '• *update <id_tugas> <status>*',
  '  Contoh: update T-101 in_progress',
  '  Pilihan status: todo, in_progress, review, done',
  '• *selesai #<id_tugas>*',
  '  Alias cepat untuk menandai tugas selesai (Contoh: selesai #T-101 atau selesai #12)',
  '• *log <id_tugas> <pesan_aktivitas>*',
  '  Contoh: log T-101 selesai merakit sensor api',
  '• *tugas* : Menampilkan daftar papan tugas sprint',
  '• *help* : Menampilkan menu panduan ini',
  '• *ping* : Cek status respons bot',
].join('\n');

export const PING_RESPONSE = '🏓 Pong! Bot aktif dan terhubung ke server SprintTrack.';

export const UNKNOWN_COMMAND_RESPONSE =
  '❓ Perintah tidak dikenali. Ketik *help* untuk melihat daftar format perintah yang didukung.';

export function normalizeTaskStatus(rawStatus: string): TaskStatus | null {
  const key = rawStatus.trim().toLowerCase();
  return STATUS_ALIAS_MAP[key] ?? null;
}

export function formatInvalidStatusMessage(rawStatus: string): string {
  return [
    `❌ Status *${rawStatus}* tidak dikenali.`,
    'Daftar status yang valid:',
    '• *todo* (alias: to_do)',
    '• *in_progress* (alias: progress, jalan)',
    '• *review* (alias: cek)',
    '• *done* (alias: selesai)',
  ].join('\n');
}

export function normalizeQuickTaskId(rawTaskId: string): string {
  const stripped = rawTaskId.trim().replace(/^#+/, '');
  if (!stripped) return '';
  if (/^\d+$/.test(stripped)) {
    return `T-${stripped}`;
  }
  const codeMatch = stripped.match(/^t-?(\d+)$/i);
  if (codeMatch) {
    return `T-${codeMatch[1]}`;
  }
  return stripped;
}

function formatDivision(division?: string): string {
  switch (division?.toUpperCase()) {
    case 'MEKANIK':
      return 'Mekanik';
    case 'ELEKTRIK':
      return 'Elektrik';
    case 'PEMROGRAMAN':
      return 'Pemrograman';
    default:
      return division || '-';
  }
}

function formatPriority(priority?: string): string {
  switch (priority?.toUpperCase()) {
    case 'CRITICAL':
      return 'Critical';
    case 'HIGH':
      return 'High';
    case 'MEDIUM':
      return 'Medium';
    case 'LOW':
      return 'Low';
    default:
      return priority || '-';
  }
}

function formatDueDate(deadline?: string | null): string {
  if (!deadline) return '';
  try {
    const date = new Date(deadline);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return deadline;
  }
}

function makeProgressBar(completed: number, total: number, length = 10): string {
  if (total === 0) return '░'.repeat(length);
  const ratio = Math.min(Math.max(completed / total, 0), 1);
  const filled = Math.round(ratio * length);
  return '█'.repeat(filled) + '░'.repeat(length - filled);
}

function renderKanbanItem(t: TaskSummary, checkbox: string, strike = false): string {
  const title = strike ? `~${t.title}~` : t.title;
  const pic = t.assignee?.name ? `@${t.assignee.name.replace(/\s+/g, '')}` : '@Unassigned';
  const division = formatDivision(t.division);
  const priority = formatPriority(t.priority);
  const due = formatDueDate(t.deadline);
  const meta = [pic, division, priority, due ? `Due: ${due}` : null]
    .filter(Boolean)
    .join(' · ');

<<<<<<< HEAD
  // Sediakan tombol tap-to-copy langsung sesuai format perintah cepat pada fe-sprinttrack
=======
>>>>>>> f980b98870a956b91fff2f9fb87482af8df27586
  const quickAction =
    t.status.toUpperCase() === 'TODO'
      ? `\n  Tap copy: \`update T-${t.code} in_progress\``
      : t.status.toUpperCase() === 'IN_PROGRESS'
        ? `\n  Tap copy: \`selesai #T-${t.code}\``
        : t.status.toUpperCase() === 'REVIEW'
          ? `\n  Tap copy: \`log T-${t.code} Update progres pengerjaan\``
          : '';

  return `${checkbox} *#T-${t.code}* ${title}\n  ${meta}${quickAction}`;
}

async function safeCommand(reply: (t: string) => Promise<void>, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.isNetworkError || err.status === 0) {
        await reply(BACKEND_UNREACHABLE_MESSAGE);
        return;
      }
      await reply(`❌ ${err.message}`);
      return;
    }
    logger.error('Kesalahan tak terduga saat memproses perintah bot', err);
    await reply(BACKEND_UNREACHABLE_MESSAGE);
  }
}

export async function handleCommand(ctx: BotCommandContext): Promise<void> {
  const { command, args, reply, sender } = ctx;
  const phone = phoneFromJid(sender);

  if (command === '1') {
    return handleCommand({ ...ctx, command: 'tugas' });
  }
  if (command === '2') {
    if (args.length >= 2) {
      return handleCommand({ ...ctx, command: 'update' });
    }
    await reply(
      `*MENU PEMBARUAN STATUS*\n` +
        `──────────────────────────────\n` +
        `Untuk memperbarui status tugas, gunakan format:\n` +
        `\`update <ID> <STATUS>\`\n\n` +
        `*Daftar Kolom Status:*\n` +
        `• \`todo\`        : Belum dikerjakan\n` +
        `• \`in_progress\` : Sedang dikerjakan\n` +
        `• \`review\`      : Butuh peninjauan\n` +
        `• \`done\`        : Selesai dikerjakan\n\n` +
        `*Contoh Aksi (Tap untuk Salin):*\n` +
        `\`update T-1 in_progress\`\n` +
        `\`update T-1 done\`\n` +
        `──────────────────────────────\n` +
        `Ketik *1* untuk melihat daftar ID tugas yang tersedia.`,
    );
    return;
  }
  if (command === '3') {
    if (args.length >= 2) {
      return handleCommand({ ...ctx, command: 'log' });
    }
    await reply(
      `*MENU CATATAN AKTIVITAS*\n` +
        `──────────────────────────────\n` +
        `Untuk mencatat progres pengerjaan, gunakan format:\n` +
        `\`log <ID> <CATATAN>\`\n\n` +
        `*Contoh Aksi (Tap untuk Salin):*\n` +
        `\`log T-1 Selesai perakitan sasis utama\`\n` +
        `\`log T-2 Pengujian modul motor driver\`\n` +
        `──────────────────────────────\n` +
        `Ketik *1* untuk melihat daftar ID tugas yang tersedia.`,
    );
    return;
  }
  if (command === '4') {
    return handleCommand({ ...ctx, command: 'help' });
  }

<<<<<<< HEAD
  // Shortcut perintah cepat yang sinkron dengan tombol "Salin Perintah WA" di fe-sprinttrack
  if (command === 'selesai' || command === 'done') {
    const taskId = args[0];
    if (!taskId) {
      await reply(
        `*FORMAT PERINTAH TIDAK SESUAI*\n` +
          `──────────────────────────────\n` +
          `Format yang benar: \`selesai #T-<KODE>\`\n` +
          `Contoh: \`selesai #T-1\``,
      );
      return;
    }
    return handleCommand({ ...ctx, command: 'update', args: [taskId, 'done'] });
  }
  if (command === 'kerjakan' || command === 'mulai' || command === 'progres' || command === 'progress') {
    const taskId = args[0];
    if (!taskId) {
      await reply(
        `*FORMAT PERINTAH TIDAK SESUAI*\n` +
          `──────────────────────────────\n` +
          `Format yang benar: \`kerjakan #T-<KODE>\`\n` +
          `Contoh: \`kerjakan #T-1\``,
      );
      return;
    }
    return handleCommand({ ...ctx, command: 'update', args: [taskId, 'in_progress'] });
  }
  if (command === 'review') {
    const taskId = args[0];
    if (!taskId) {
      await reply(
        `*FORMAT PERINTAH TIDAK SESUAI*\n` +
          `──────────────────────────────\n` +
          `Format yang benar: \`review #T-<KODE>\`\n` +
          `Contoh: \`review #T-1\``,
      );
      return;
    }
    return handleCommand({ ...ctx, command: 'update', args: [taskId, 'review'] });
=======
  // Alias cepat: "selesai #12" atau "selesai #T-101" -> "update T-12 done" / "update T-101 done"
  if (command === 'selesai') {
    const rawTarget = args[0]?.trim();
    if (!rawTarget) {
      await reply(UPDATE_FORMAT_ERROR_MESSAGE);
      return;
    }
    const normalizedId = normalizeQuickTaskId(rawTarget);
    if (!normalizedId) {
      await reply(UPDATE_FORMAT_ERROR_MESSAGE);
      return;
    }
    return handleCommand({
      ...ctx,
      command: 'update',
      args: [normalizedId, 'done'],
    });
>>>>>>> f980b98870a956b91fff2f9fb87482af8df27586
  }

  switch (command) {
    case 'help':
    case 'bantuan':
<<<<<<< HEAD
      await reply(
        `*SPRINTTRACK ABINARA-1*\n` +
          `Layanan Manajemen Sprint Tim Robotik ITS\n` +
          `──────────────────────────────\n\n` +
          `*MENU NAVIGASI CEPAT:*\n` +
          `┌─────────────────────────────┐\n` +
          `│  [1] Cek Board Tugas Aktif  │\n` +
          `│  [2] Update Status Tugas    │\n` +
          `│  [3] Catat Log Aktivitas    │\n` +
          `│  [4] Tampilkan Bantuan Ini  │\n` +
          `└─────────────────────────────┘\n` +
          `_Ketik angka 1, 2, 3, atau 4 untuk memilih menu._\n\n` +
          `*PANDUAN PERINTAH LENGKAP:*\n\n` +
          `• *tugas*\n` +
          `  Menampilkan papan Kanban sprint aktif.\n\n` +
          `• *update <ID> <status>*\n` +
          `  Memindahkan kartu tugas ke kolom lain.\n` +
          `  Pilihan: \`todo\`, \`in_progress\`, \`review\`, \`done\`\n` +
          `  _Contoh:_ \`update T-1 in_progress\`\n\n` +
          `• *selesai #T-<KODE>* / *kerjakan #T-<KODE>*\n` +
          `  Perintah cepat (sama dengan tombol Salin Perintah WA di web).\n` +
          `  _Contoh:_ \`selesai #T-1\`\n\n` +
          `• *log <ID> <catatan>*\n` +
          `  Menyimpan catatan progres ke database tugas.\n` +
          `  _Contoh:_ \`log T-1 Selesai kalibrasi motor\`\n\n` +
          `──────────────────────────────\n` +
          `Gunakan teks dalam tanda \`code\` di atas (bisa di-tap langsung di HP) untuk kemudahan eksekusi.`,
      );
=======
      await reply(HELP_MESSAGE);
      break;

    case 'ping':
      await reply(PING_RESPONSE);
>>>>>>> f980b98870a956b91fff2f9fb87482af8df27586
      break;

    case 'tugas':
      await safeCommand(reply, async () => {
        const tasks = await api.myTasks(phone);
        if (tasks.length === 0) {
          await reply(
            `*SPRINTTRACK ABINARA-1*\n` +
              `──────────────────────────────\n` +
              `Papan sprint kosong. Belum ada tugas aktif saat ini.\n` +
              `──────────────────────────────\n` +
              `Ketik *help* untuk melihat opsi perintah lainnya.`,
          );
          return;
        }

        const sprintName =
          tasks[0]?.userStory?.sprint?.name?.toUpperCase() || 'SPRINT 1 ABINARA';

        const todoTasks = tasks.filter((t) => t.status.toUpperCase() === 'TODO');
        const inProgressTasks = tasks.filter((t) => t.status.toUpperCase() === 'IN_PROGRESS');
        const reviewTasks = tasks.filter((t) => t.status.toUpperCase() === 'REVIEW');
        const doneTasks = tasks.filter((t) => t.status.toUpperCase() === 'DONE');

        const total = tasks.length;
        const doneCount = doneTasks.length;
        const percent = total > 0 ? Math.round((doneCount / total) * 100) : 0;
        const progressBar = makeProgressBar(doneCount, total, 10);

        const formatSection = (
          title: string,
          items: TaskSummary[],
          checkbox: string,
          strike = false,
        ) => {
          if (items.length === 0) {
            return `*${title} [0]*\n_Tidak ada item_`;
          }
          const rendered = items
            .map((item) => renderKanbanItem(item, checkbox, strike))
            .join('\n\n');
          return `*${title} [${items.length}]*\n${rendered}`;
        };

        const todoBlock = formatSection('TODO', todoTasks, '- [ ]', false);
        const inProgressBlock = formatSection('IN PROGRESS', inProgressTasks, '- [►]', false);
        const reviewBlock = formatSection('IN REVIEW', reviewTasks, '- [?]', false);
        const doneBlock = formatSection('DONE', doneTasks, '- [x]', true);

        await reply(
          `*${sprintName}*\n` +
            `*Papan Sprint Kanban GitHub*\n` +
            `──────────────────────────────\n` +
            `*Progres:* ${doneCount}/${total} selesai (${percent}%)\n` +
            `[${progressBar}]\n` +
            `──────────────────────────────\n\n` +
            `${todoBlock}\n\n` +
            `${inProgressBlock}\n\n` +
            `${reviewBlock}\n\n` +
            `${doneBlock}\n\n` +
            `──────────────────────────────\n` +
            `*TOMBOL AKSI CEPAT:*\n` +
            `┌─────────────────────────────┐\n` +
            `│  [1] Refresh Board Tugas    │\n` +
            `│  [2] Panduan Update Status  │\n` +
            `│  [3] Panduan Catat Log      │\n` +
            `│  [4] Pusat Bantuan          │\n` +
            `└─────────────────────────────┘\n` +
            `_Balas angka *1*, *2*, *3*, atau *4* untuk aksi instan._`,
        );
      });
      break;

    case 'update': {
      const rawTaskId = args[0]?.trim();
      const rawStatus = args[1]?.trim();

      if (!rawTaskId || !rawStatus) {
        await reply(UPDATE_FORMAT_ERROR_MESSAGE);
        return;
      }
<<<<<<< HEAD
      await safe(reply, async () => {
        const task = await api.updateStatus(taskId, phone, status);
        const targetColumn = task.status.toUpperCase();
        const extraNote = task.redirectedToReview
          ? `\n_(Status diarahkan ke REVIEW karena penyelesaian tugas memerlukan verifikasi Staff Ahli / GM)_`
          : '';
        await reply(
          `*PEMBARUAN STATUS BERHASIL*\n` +
            `──────────────────────────────\n` +
            `• ID Tugas     : *#T-${task.code}*\n` +
            `• Judul        : ${task.title}\n` +
            `• Kolom Baru   : *[${targetColumn}]*\n` +
            `• Waktu        : ${formatNow()}\n` +
            `──────────────────────────────\n` +
            `Kartu tugas berhasil dipindahkan ke kolom *${targetColumn}*.${extraNote}\n\n` +
            `Ketik *1* untuk melihat board terbaru.`,
=======

      const taskId = rawTaskId.startsWith('#') ? normalizeQuickTaskId(rawTaskId) : rawTaskId;
      if (!taskId) {
        await reply(UPDATE_FORMAT_ERROR_MESSAGE);
        return;
      }

      const status = normalizeTaskStatus(rawStatus);
      if (!status) {
        await reply(formatInvalidStatusMessage(rawStatus));
        return;
      }

      await safeCommand(reply, async () => {
        const ownership = await api.verifyOwnership(taskId, phone);
        if (!ownership.isOwner) {
          if (ownership.reason === 'USER_NOT_FOUND') {
            await reply(
              '🚫 Akses Ditolak: Nomor WhatsApp Anda belum terdaftar dalam sistem SprintTrack.',
            );
            return;
          }
          if (ownership.reason === 'TASK_NOT_FOUND') {
            await reply(`❌ Tugas *${taskId}* tidak ditemukan dalam sistem SprintTrack.`);
            return;
          }
          const assignedTo = ownership.assignedTo || 'anggota lain';
          await reply(
            `🚫 Akses Ditolak: Anda bukan penanggung jawab tugas *${taskId}*. Tugas ini ditugaskan kepada *${assignedTo}*.`,
          );
          return;
        }

        const result = await api.updateStatus(taskId, phone, status);
        const finalStatus = result.status || status;
        const redirectedToReview =
          result.redirectedToReview || (status === 'DONE' && finalStatus === 'REVIEW');

        if (redirectedToReview) {
          await reply(
            `✅ Status tugas *${taskId}* berhasil diajukan ke *REVIEW*. Menunggu verifikasi dari Staff Ahli / Kepala Divisi.`,
          );
          return;
        }

        await reply(
          `✅ Berhasil! Status tugas *${taskId}* kini telah diperbarui menjadi *${finalStatus}*. Papan Kanban web telah diperbarui secara otomatis.`,
>>>>>>> f980b98870a956b91fff2f9fb87482af8df27586
        );
      });
      break;
    }

    case 'log': {
      const rawTaskId = args[0]?.trim();
      const message = args.slice(1).join(' ').trim();
      const taskId = rawTaskId?.startsWith('#') ? normalizeQuickTaskId(rawTaskId) : rawTaskId;

      if (!taskId) {
        await reply(
          ['❌ Format salah!', 'Contoh penggunaan:', '*log T-101 Selesai merakit sensor api*'].join(
            '\n',
          ),
        );
        return;
      }

      const wordCount = message ? message.split(/\s+/).filter(Boolean).length : 0;
      if (wordCount < 3) {
        await reply(
          [
            '⚠️ Pesan log terlalu singkat! Mohon isi catatan pengerjaan yang deskriptif (minimal 3 kata).',
            'Contoh penggunaan:',
            `*log ${taskId} Selesai merakit sensor api*`,
          ].join('\n'),
        );
        return;
      }

      await safeCommand(reply, async () => {
        await api.addLog(taskId, phone, message);
        const timeWib = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' });
        await reply(
          [
            '📝 *Log Aktivitas Dicatat*',
            `Tugas: *${taskId}*`,
            `Pesan: "${message}"`,
            `Waktu: ${timeWib} WIB`,
          ].join('\n'),
        );
      });
      break;
    }

    default:
      await reply(UNKNOWN_COMMAND_RESPONSE);
      break;
  }
}
