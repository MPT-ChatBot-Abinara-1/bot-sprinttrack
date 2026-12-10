import { config } from './config.js';
import type { TaskStatus } from './types.js';

export const API_TIMEOUT_MS = 5_000;

export const BACKEND_UNREACHABLE_MESSAGE =
  '⚠️ Gagal terhubung ke server SprintTrack. Silakan coba beberapa saat lagi atau hubungi administrator sistem.';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public readonly isNetworkError: boolean = false,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function phoneFromJid(jid: string): string {
  return jid.replace(/@c\.us$/i, '').split('@')[0].replace(/\D/g, '');
}

interface RawApiResponse<T> {
  message?: string;
  data?: T;
  redirectedToReview?: boolean;
  isOwner?: boolean;
  reason?: string;
  assignedTo?: string | null;
}

async function requestRaw<T>(path: string, init: RequestInit = {}): Promise<RawApiResponse<T>> {
  let res: Response;
  try {
    res = await fetch(`${config.apiBaseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'x-bot-api-key': config.botApiKey,
<<<<<<< HEAD
        'x-bot-key': config.botApiKey,
=======
        ...(init.headers as Record<string, string> | undefined),
>>>>>>> f980b98870a956b91fff2f9fb87482af8df27586
      },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch {
    throw new ApiError(0, BACKEND_UNREACHABLE_MESSAGE, true);
  }

  const body = (await res.json().catch(() => ({}))) as RawApiResponse<T>;
  if (!res.ok) {
    throw new ApiError(res.status, body.message ?? 'Terjadi kesalahan pada server.');
  }
  return body;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const body = await requestRaw<T>(path, init);
  return body.data as T;
}

export interface TaskSummary {
  id?: string;
  code: number;
  title: string;
  status: string;
  priority?: string;
  deadline?: string | null;
  division?: string;
  assignee?: { name: string } | null;
  userStory?: {
    title: string;
    sprint?: { name: string } | null;
  } | null;
  previousStatus?: string;
  message?: string;
}

<<<<<<< HEAD
export interface UpdateStatusResult {
  code: number;
  title: string;
  status: string;
  redirectedToReview?: boolean;
  message?: string;
}

async function requestFull<T>(path: string, init: RequestInit = {}): Promise<{ message?: string; redirectedToReview?: boolean; data: T }> {
  let res: Response;
  try {
    res = await fetch(`${config.apiBaseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'x-bot-api-key': config.botApiKey,
        'x-bot-key': config.botApiKey,
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new ApiError(0, 'Server SprintTrack tidak dapat dihubungi, coba lagi nanti.');
  }
  const body = (await res.json().catch(() => ({}))) as {
    message?: string;
    redirectedToReview?: boolean;
    data?: T;
  };
  if (!res.ok) {
    throw new ApiError(res.status, body.message ?? 'Terjadi kesalahan pada server.');
  }
  return {
    message: body.message,
    redirectedToReview: body.redirectedToReview,
    data: body.data as T,
  };
=======
export interface VerifyOwnershipResult {
  isOwner: boolean;
  reason?: 'USER_NOT_FOUND' | 'TASK_NOT_FOUND' | 'NOT_ASSIGNED_TO_USER' | string;
  assignedTo?: string | null;
  user?: {
    id: string;
    name: string;
    role: string;
  };
  task?: TaskSummary;
}

export interface UpdateTaskStatusResult {
  task: TaskSummary;
  status: string;
  redirectedToReview: boolean;
  message?: string;
}

export interface ApproachingDeadlineTask {
  id: string;
  uuid?: string;
  code: number;
  title: string;
  division: string;
  status: string;
  priority: string;
  deadline: string;
  remainingHours: number;
  assignee: {
    id: string;
    name: string;
    phone: string | null;
    role?: string;
    division?: string;
  } | null;
>>>>>>> f980b98870a956b91fff2f9fb87482af8df27586
}

export const api = {
  myTasks: (phone: string) =>
    request<TaskSummary[]>(`/bot/tasks/mine?phone=${encodeURIComponent(phone)}`),
<<<<<<< HEAD
  updateStatus: async (code: string, phone: string, status: string): Promise<UpdateStatusResult> => {
    const res = await requestFull<TaskSummary>(`/bot/tasks/${encodeURIComponent(code)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ phone, updatedByPhone: phone, status }),
    });
    return {
      code: res.data.code,
      title: res.data.title,
      status: res.data.status,
      redirectedToReview: res.redirectedToReview,
      message: res.message,
    };
  },
  addLog: (code: string, phone: string, message: string) =>
    request<TaskSummary>(`/bot/tasks/${encodeURIComponent(code)}/logs`, {
      method: 'POST',
      body: JSON.stringify({ phone, authorPhone: phone, message }),
    }),
=======

  approachingDeadlineTasks: async (hours = 48): Promise<ApproachingDeadlineTask[]> => {
    const data = await request<ApproachingDeadlineTask[]>(
      `/bot/tasks/approaching-deadline?hours=${encodeURIComponent(String(hours))}`,
    );
    return Array.isArray(data) ? data : [];
  },

  verifyOwnership: async (taskId: string, senderPhone: string): Promise<VerifyOwnershipResult> => {
    const body = await requestRaw<VerifyOwnershipResult>('/bot/tasks/verify-ownership', {
      method: 'POST',
      body: JSON.stringify({ taskId, senderPhone }),
    });
    if (body.data && typeof body.data.isOwner === 'boolean') {
      return body.data;
    }
    return {
      isOwner: Boolean(body.isOwner),
      reason: body.reason,
      assignedTo: body.assignedTo ?? null,
    };
  },

  updateStatus: async (
    taskId: string,
    phone: string,
    status: TaskStatus | string,
  ): Promise<UpdateTaskStatusResult> => {
    const body = await requestRaw<TaskSummary>(
      `/bot/tasks/${encodeURIComponent(taskId)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify({ phone, updatedByPhone: phone, status }),
      },
    );
    const task = (body.data ?? (body as unknown as TaskSummary)) as TaskSummary;
    const actualStatus = String(task?.status ?? status).toUpperCase();
    return {
      task,
      status: actualStatus,
      redirectedToReview: Boolean(body.redirectedToReview),
      message: body.message,
    };
  },

  addLog: async (taskId: string, phone: string, message: string): Promise<TaskSummary> => {
    const body = await requestRaw<TaskSummary>(`/bot/tasks/${encodeURIComponent(taskId)}/logs`, {
      method: 'POST',
      body: JSON.stringify({ phone, authorPhone: phone, message }),
    });
    return (body.data ?? (body as unknown as TaskSummary)) as TaskSummary;
  },
>>>>>>> f980b98870a956b91fff2f9fb87482af8df27586
};
