import { config } from './config.js';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Ubah "6281234567890@c.us" menjadi "6281234567890". */
export function phoneFromJid(jid: string): string {
  return jid.split('@')[0];
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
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
  const body = (await res.json().catch(() => ({}))) as { message?: string; data?: T };
  if (!res.ok) {
    throw new ApiError(res.status, body.message ?? 'Terjadi kesalahan pada server.');
  }
  return body.data as T;
}

export interface TaskSummary {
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
}

export const api = {
  myTasks: (phone: string) =>
    request<TaskSummary[]>(`/bot/tasks/mine?phone=${encodeURIComponent(phone)}`),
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
};
