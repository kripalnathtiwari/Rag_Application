import type {
  AuthSession,
  AuthTokens,
  Citation,
  ConversationItem,
  DocumentItem,
  HybridSearchTimings,
  MessageItem,
  RagChatResult,
  RetrievedChunk,
  SystemReadiness,
} from '../types/api';

const SESSION_KEY = 'hybrid_rag_session_v1';

export function loadStoredSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as AuthSession) : null;
  } catch {
    return null;
  }
}

export function saveStoredSession(session: AuthSession | null): void {
  if (!session) {
    localStorage.removeItem(SESSION_KEY);
    return;
  }
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code = 'API_ERROR',
  ) {
    super(message);
  }
}

async function parseJsonSafe(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export class HybridRagClient {
  private session: AuthSession | null = loadStoredSession();
  private onSessionChange?: (session: AuthSession | null) => void;

  setSessionListener(cb: (session: AuthSession | null) => void): void {
    this.onSessionChange = cb;
  }

  getSession(): AuthSession | null {
    return this.session;
  }

  private setSession(next: AuthSession | null): void {
    this.session = next;
    saveStoredSession(next);
    this.onSessionChange?.(next);
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    retryAuth = true,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (this.session?.tokens.accessToken) {
      headers.set('Authorization', `Bearer ${this.session.tokens.accessToken}`);
    }
    if (!(init.body instanceof FormData) && init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(path, { ...init, headers });

    if (res.status === 401 && retryAuth && this.session?.tokens.refreshToken) {
      const refreshed = await this.tryRefresh();
      if (refreshed) {
        return this.request<T>(path, init, false);
      }
      this.setSession(null);
    }

    const payload = await parseJsonSafe(res);
    if (!res.ok) {
      const errObj = payload.error as { message?: string; code?: string } | undefined;
      throw new ApiClientError(
        errObj?.message || `Request failed with HTTP ${res.status}`,
        res.status,
        errObj?.code || 'API_ERROR',
      );
    }

    return payload.data as T;
  }

  private async tryRefresh(): Promise<boolean> {
    if (!this.session?.tokens.refreshToken) return false;
    try {
      const res = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: this.session.tokens.refreshToken }),
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { data?: { tokens?: AuthTokens } };
      if (!body.data?.tokens) return false;
      this.setSession({
        ...this.session,
        tokens: body.data.tokens,
      });
      return true;
    } catch {
      return false;
    }
  }

  async getHealth(): Promise<{ status: string; service: string; timestamp: string }> {
    return this.request('/health', {}, false);
  }

  async getReadiness(): Promise<{ ok: boolean; data: SystemReadiness }> {
    const res = await fetch('/ready');
    const body = await parseJsonSafe(res);
    return {
      ok: res.ok,
      data: (body.data as SystemReadiness) ?? { status: 'not_ready', checks: {} },
    };
  }

  async register(input: {
    email: string;
    password: string;
    tenantName: string;
  }): Promise<AuthSession> {
    const data = await this.request<AuthSession>(
      '/api/v1/auth/register',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      false,
    );
    this.setSession(data);
    return data;
  }

  async login(input: {
    email: string;
    password: string;
    tenantId?: string;
  }): Promise<AuthSession> {
    const data = await this.request<AuthSession>(
      '/api/v1/auth/login',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      false,
    );
    this.setSession(data);
    return data;
  }

  async logout(): Promise<void> {
    const refreshToken = this.session?.tokens.refreshToken;
    try {
      if (refreshToken) {
        await this.request('/api/v1/auth/logout', {
          method: 'POST',
          body: JSON.stringify({ refreshToken }),
        });
      }
    } finally {
      this.setSession(null);
    }
  }

  async listDocuments(params?: { courseId?: string; status?: string }): Promise<DocumentItem[]> {
    const query = new URLSearchParams({ limit: '50', offset: '0' });
    if (params?.courseId) query.set('courseId', params.courseId);
    if (params?.status) query.set('status', params.status);
    return this.request<DocumentItem[]>(`/api/v1/documents?${query.toString()}`);
  }

  async uploadDocument(params: {
    file: File;
    title?: string;
    courseId?: string;
  }): Promise<{ document: DocumentItem; jobId: string }> {
    const form = new FormData();
    form.append('file', params.file);
    if (params.title?.trim()) form.append('title', params.title.trim());
    if (params.courseId?.trim()) form.append('courseId', params.courseId.trim());

    return this.request<{ document: DocumentItem; jobId: string }>('/api/v1/documents', {
      method: 'POST',
      body: form,
    });
  }

  async deleteDocument(id: string): Promise<void> {
    await this.request(`/api/v1/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async reprocessDocument(id: string): Promise<{ document: DocumentItem; jobId: string }> {
    return this.request<{ document: DocumentItem; jobId: string }>(
      `/api/v1/documents/${encodeURIComponent(id)}/reprocess`,
      { method: 'POST' },
    );
  }

  async getJobProgress(jobId: string): Promise<{
    jobId: string;
    documentId: string;
    state: string;
    progress: { stage?: string; percent?: number; message?: string } | number;
  }> {
    return this.request(`/api/v1/ingestion/${encodeURIComponent(jobId)}/progress`);
  }

  async search(
    mode: 'hybrid' | 'semantic' | 'keyword',
    input: {
      query: string;
      courseId?: string;
      topK?: number;
      rerank?: boolean;
    },
  ): Promise<{
    mode: string;
    results: RetrievedChunk[];
    reranked?: boolean;
    rerankerProvider?: string;
    timingMs?: number;
    timings?: HybridSearchTimings;
  }> {
    return this.request(`/api/v1/search/${mode}`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async listConversations(): Promise<ConversationItem[]> {
    return this.request<ConversationItem[]>('/api/v1/rag/conversations?limit=50&offset=0');
  }

  async getConversation(id: string): Promise<{
    conversation: ConversationItem;
    messages: MessageItem[];
  }> {
    return this.request(`/api/v1/rag/conversations/${encodeURIComponent(id)}`);
  }

  async renameConversation(id: string, title: string): Promise<ConversationItem> {
    return this.request(`/api/v1/rag/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  }

  async deleteConversation(id: string): Promise<void> {
    await this.request(`/api/v1/rag/conversations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  async chatSync(input: {
    question: string;
    conversationId?: string;
    courseId?: string;
    topK?: number;
    rerank?: boolean;
  }): Promise<RagChatResult> {
    return this.request<RagChatResult>('/api/v1/rag/chat', {
      method: 'POST',
      body: JSON.stringify({ ...input, stream: false }),
    });
  }

  async chatStream(
    input: {
      question: string;
      conversationId?: string;
      courseId?: string;
      topK?: number;
      rerank?: boolean;
    },
    callbacks: {
      onMetadata: (meta: { conversationId: string; citations: Citation[]; model: string }) => void;
      onDelta: (delta: string) => void;
      onDone: (result: RagChatResult) => void;
    },
  ): Promise<void> {
    const res = await fetch('/api/v1/rag/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.session?.tokens.accessToken
          ? { Authorization: `Bearer ${this.session.tokens.accessToken}` }
          : {}),
      },
      body: JSON.stringify({ ...input, stream: true }),
    });

    if (!res.ok || !res.body) {
      const payload = await parseJsonSafe(res);
      const errObj = payload.error as { message?: string; code?: string } | undefined;
      throw new ApiClientError(
        errObj?.message || `Chat failed with HTTP ${res.status}`,
        res.status,
        errObj?.code || 'CHAT_ERROR',
      );
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        const lines = frame.split('\n');
        let eventName = 'message';
        let dataLine = '';
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        const parsed = JSON.parse(dataLine) as Record<string, unknown>;
        if (eventName === 'metadata') {
          callbacks.onMetadata(parsed as unknown as { conversationId: string; citations: Citation[]; model: string });
        } else if (eventName === 'delta') {
          callbacks.onDelta(String(parsed.delta ?? ''));
        } else if (eventName === 'done') {
          callbacks.onDone(parsed as unknown as RagChatResult);
        } else if (eventName === 'error') {
          throw new ApiClientError(String(parsed.message ?? 'Streaming error'), 500, 'STREAM_ERROR');
        }
      }
    }
  }
}

export const apiClient = new HybridRagClient();
