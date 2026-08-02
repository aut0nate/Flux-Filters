import type { DedupeAuditRun, DedupePreview } from "../shared/dedupe";
import type { SimilarPreview } from "../shared/similar";
import type { MinifluxEntriesResponse, MinifluxFeed, MinifluxUser } from "../shared/miniflux";

export interface ClientSession {
  serverUrl: string;
  apiToken: string;
}

interface AuthResponse {
  user: MinifluxUser;
  version: {
    version: string;
  };
  serverUrl: string;
}

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let message = "Request failed.";

    try {
      const data = (await response.json()) as { error?: string };
      if (data.error) {
        message = data.error;
      }
    } catch {
      message = response.statusText || message;
    }

    throw new ApiError(message, response.status);
  }

  return (await response.json()) as T;
}

function withSessionHeaders(session: ClientSession): HeadersInit {
  return {
    "X-Miniflux-Base-Url": session.serverUrl,
    "X-Miniflux-Token": session.apiToken
  };
}

export async function testConnection(session: ClientSession): Promise<AuthResponse> {
  const response = await fetch("/api/auth/test", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(session)
  });

  return parseResponse<AuthResponse>(response);
}

export async function fetchFeeds(
  session: ClientSession,
  options: { includeDetails?: boolean } = {}
): Promise<MinifluxFeed[]> {
  const params = new URLSearchParams();
  if (options.includeDetails) {
    params.set("details", "full");
  }

  const response = await fetch(`/api/feeds${params.size > 0 ? `?${params.toString()}` : ""}`, {
    headers: withSessionHeaders(session)
  });

  return parseResponse<MinifluxFeed[]>(response);
}

export async function fetchFeed(session: ClientSession, feedId: number): Promise<MinifluxFeed> {
  const response = await fetch(`/api/feeds/${feedId}`, {
    headers: withSessionHeaders(session)
  });

  return parseResponse<MinifluxFeed>(response);
}

export async function refreshAllFeeds(session: ClientSession): Promise<void> {
  const response = await fetch("/api/feeds/refresh", {
    method: "PUT",
    headers: withSessionHeaders(session)
  });

  if (!response.ok) {
    await parseResponse<unknown>(response);
  }
}

export async function refreshFeed(session: ClientSession, feedId: number): Promise<void> {
  const response = await fetch(`/api/feeds/${feedId}/refresh`, {
    method: "PUT",
    headers: withSessionHeaders(session)
  });

  if (!response.ok) {
    await parseResponse<unknown>(response);
  }
}

export async function fetchStarredEntries(
  session: ClientSession,
  limit = 50
): Promise<MinifluxEntriesResponse> {
  const params = new URLSearchParams({ limit: String(limit) });
  const response = await fetch(`/api/entries/starred?${params.toString()}`, {
    headers: withSessionHeaders(session)
  });

  return parseResponse<MinifluxEntriesResponse>(response);
}

export async function toggleEntryBookmark(session: ClientSession, entryId: number): Promise<void> {
  const response = await fetch(`/api/entries/${entryId}/bookmark`, {
    method: "PUT",
    headers: withSessionHeaders(session)
  });

  if (!response.ok) {
    await parseResponse<unknown>(response);
  }
}

export async function fetchDedupePreview(
  session: ClientSession,
  windowDays = 7
): Promise<DedupePreview> {
  const params = new URLSearchParams({ windowDays: String(windowDays) });
  const response = await fetch(`/api/dedupe/preview?${params.toString()}`, {
    headers: withSessionHeaders(session)
  });

  return parseResponse<DedupePreview>(response);
}

export async function fetchDedupeAudit(
  session: ClientSession,
  days = 7
): Promise<{ days: number; runs: DedupeAuditRun[] }> {
  const params = new URLSearchParams({ days: String(days) });
  const response = await fetch(`/api/dedupe/audit?${params.toString()}`, {
    headers: withSessionHeaders(session)
  });

  return parseResponse<{ days: number; runs: DedupeAuditRun[] }>(response);
}

export async function applyDedupeEntries(
  session: ClientSession,
  entryIds: number[]
): Promise<{ markedReadCount: number; entryIds: number[]; run?: DedupeAuditRun }> {
  const response = await fetch("/api/dedupe/apply", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...withSessionHeaders(session)
    },
    body: JSON.stringify({ entryIds })
  });

  return parseResponse<{ markedReadCount: number; entryIds: number[]; run?: DedupeAuditRun }>(response);
}

export async function markDedupeEntriesUnread(
  session: ClientSession,
  entryIds: number[]
): Promise<{ markedUnreadCount: number; entryIds: number[] }> {
  const response = await fetch("/api/dedupe/mark-unread", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...withSessionHeaders(session)
    },
    body: JSON.stringify({ entryIds })
  });

  return parseResponse<{ markedUnreadCount: number; entryIds: number[] }>(response);
}

export async function fetchSimilarPreview(
  session: ClientSession,
  windowDays = 7,
  refresh = false
): Promise<SimilarPreview> {
  const params = new URLSearchParams({ windowDays: String(windowDays) });
  if (refresh) {
    params.set("refresh", "true");
  }
  const response = await fetch(`/api/similar/preview?${params.toString()}`, {
    headers: withSessionHeaders(session)
  });

  return parseResponse<SimilarPreview>(response);
}

export async function applySimilarEntries(
  session: ClientSession,
  entryIds: number[]
): Promise<{ markedReadCount: number; entryIds: number[]; preview: SimilarPreview }> {
  const response = await fetch("/api/similar/apply", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...withSessionHeaders(session)
    },
    body: JSON.stringify({ entryIds })
  });

  return parseResponse<{ markedReadCount: number; entryIds: number[]; preview: SimilarPreview }>(response);
}

export async function saveFeedRules(
  session: ClientSession,
  feedId: number,
  payload: { blocklistRules: string; keeplistRules: string }
): Promise<MinifluxFeed> {
  const response = await fetch(`/api/feeds/${feedId}/rules`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...withSessionHeaders(session)
    },
    body: JSON.stringify(payload)
  });

  return parseResponse<MinifluxFeed>(response);
}
