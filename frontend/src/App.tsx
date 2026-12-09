import { useCallback, useEffect, useState } from 'react';
import { apiClient, ApiClientError } from './api/client';
import type {
  AuthSession,
  ConversationItem,
  DocumentItem,
  HybridSearchTimings,
  MessageItem,
  RetrievedChunk,
  SystemReadiness,
} from './types/api';

type SidebarTab = 'documents' | 'conversations';
type MainMode = 'chat' | 'search';
type SearchMode = 'hybrid' | 'semantic' | 'keyword';

export function App() {
  const [session, setSession] = useState<AuthSession | null>(() => apiClient.getSession());
  const [readiness, setReadiness] = useState<{ ok: boolean; data: SystemReadiness } | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Auth form state
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tenantName, setTenantName] = useState('');
  const [tenantIdInput, setTenantIdInput] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  // Sidebar & documents
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('documents');
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<MessageItem[]>([]);

  // Upload form
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadCourseId, setUploadCourseId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [activeJobs, setActiveJobs] = useState<Record<string, { documentId: string; percent: number; stage: string }>>({});

  // Main workspace controls
  const [mainMode, setMainMode] = useState<MainMode>('chat');
  const [courseFilter, setCourseFilter] = useState('');
  const [topK, setTopK] = useState(8);
  const [rerank, setRerank] = useState(false);
  const [useStreaming, setUseStreaming] = useState(true);

  // Chat state
  const [question, setQuestion] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [lastTimings, setLastTimings] = useState<(HybridSearchTimings & { generationMs: number }) | null>(null);

  // Search inspector state
  const [searchMode, setSearchMode] = useState<SearchMode>('hybrid');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchResults, setSearchResults] = useState<RetrievedChunk[]>([]);
  const [searchTimings, setSearchTimings] = useState<HybridSearchTimings | number | null>(null);

  useEffect(() => {
    apiClient.setSessionListener(setSession);
  }, []);

  const refreshHealth = useCallback(async () => {
    try {
      const r = await apiClient.getReadiness();
      setReadiness(r);
    } catch {
      setReadiness({ ok: false, data: { status: 'not_ready', checks: { api: 'unreachable' } } });
    }
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    if (!session) return;
    try {
      const [docs, convs] = await Promise.all([
        apiClient.listDocuments(),
        apiClient.listConversations(),
      ]);
      setDocuments(docs);
      setConversations(convs);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed loading workspace data');
    }
  }, [session]);

  useEffect(() => {
    void refreshHealth();
    const timer = setInterval(() => void refreshHealth(), 15000);
    return () => clearInterval(timer);
  }, [refreshHealth]);

  useEffect(() => {
    if (session) {
      void loadWorkspaceData();
    } else {
      setDocuments([]);
      setConversations([]);
      setMessages([]);
      setActiveConversationId(undefined);
    }
  }, [session, loadWorkspaceData]);

  // Poll BullMQ ingestion progress for active jobs
  useEffect(() => {
    const jobIds = Object.keys(activeJobs);
    if (jobIds.length === 0 || !session) return;

    const timer = setInterval(async () => {
      for (const jobId of jobIds) {
        try {
          const status = await apiClient.getJobProgress(jobId);
          const prog = typeof status.progress === 'number'
            ? { percent: status.progress, stage: status.state }
            : { percent: status.progress?.percent ?? 0, stage: status.progress?.stage ?? status.state };

          if (status.state === 'completed' || status.state === 'failed') {
            setActiveJobs((prev) => {
              const next = { ...prev };
              delete next[jobId];
              return next;
            });
            void loadWorkspaceData();
          } else {
            setActiveJobs((prev) => ({
              ...prev,
              [jobId]: { documentId: status.documentId, percent: prog.percent, stage: prog.stage },
            }));
          }
        } catch {
          // Ignore transient poll errors
        }
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [activeJobs, session, loadWorkspaceData]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBannerError(null);
    setAuthLoading(true);
    try {
      if (authMode === 'register') {
        await apiClient.register({ email, password, tenantName });
      } else {
        await apiClient.login({
          email,
          password,
          ...(tenantIdInput.trim() ? { tenantId: tenantIdInput.trim() } : {}),
        });
      }
    } catch (err) {
      setBannerError(err instanceof ApiClientError ? err.message : 'Authentication failed');
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!uploadFile) return;
    setBannerError(null);
    setUploading(true);
    try {
      const res = await apiClient.uploadDocument({
        file: uploadFile,
        title: uploadTitle,
        courseId: uploadCourseId,
      });
      setActiveJobs((prev) => ({
        ...prev,
        [res.jobId]: { documentId: res.document.id, percent: 5, stage: 'queued' },
      }));
      setUploadFile(null);
      setUploadTitle('');
      await loadWorkspaceData();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Document upload failed');
    } finally {
      setUploading(false);
    }
  }

  async function handleDeleteDoc(id: string) {
    setBannerError(null);
    try {
      await apiClient.deleteDocument(id);
      await loadWorkspaceData();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to delete document');
    }
  }

  async function handleReprocessDoc(id: string) {
    setBannerError(null);
    try {
      const res = await apiClient.reprocessDocument(id);
      setActiveJobs((prev) => ({
        ...prev,
        [res.jobId]: { documentId: res.document.id, percent: 5, stage: 'queued' },
      }));
      await loadWorkspaceData();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to reprocess document');
    }
  }

  async function selectConversation(id: string) {
    setBannerError(null);
    try {
      const data = await apiClient.getConversation(id);
      setActiveConversationId(id);
      setMessages(data.messages);
      setMainMode('chat');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to open conversation');
    }
  }

  async function handleDeleteConversation(id: string) {
    setBannerError(null);
    try {
      await apiClient.deleteConversation(id);
      if (activeConversationId === id) {
        setActiveConversationId(undefined);
        setMessages([]);
      }
      await loadWorkspaceData();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to delete conversation');
    }
  }

  async function handleSendQuestion(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || chatBusy) return;

    setBannerError(null);
    setChatBusy(true);
    setQuestion('');

    const tempUserId = `temp-user-${Date.now()}`;
    const tempAssistantId = `temp-assistant-${Date.now()}`;

    setMessages((prev) => [
      ...prev,
      {
        id: tempUserId,
        conversationId: activeConversationId ?? 'pending',
        role: 'user',
        content: trimmed,
        citations: [],
        tokenUsage: null,
        createdAt: new Date().toISOString(),
      },
      {
        id: tempAssistantId,
        conversationId: activeConversationId ?? 'pending',
        role: 'assistant',
        content: useStreaming ? '' : 'Retrieving context and generating answer...',
        citations: [],
        tokenUsage: null,
        createdAt: new Date().toISOString(),
      },
    ]);

    const payload = {
      question: trimmed,
      ...(activeConversationId ? { conversationId: activeConversationId } : {}),
      ...(courseFilter.trim() ? { courseId: courseFilter.trim() } : {}),
      topK,
      rerank,
    };

    try {
      if (useStreaming) {
        await apiClient.chatStream(payload, {
          onMetadata: (meta) => {
            setActiveConversationId(meta.conversationId);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === tempAssistantId
                  ? { ...m, conversationId: meta.conversationId, citations: meta.citations }
                  : m,
              ),
            );
          },
          onDelta: (delta) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === tempAssistantId ? { ...m, content: m.content + delta } : m,
              ),
            );
          },
          onDone: (result) => {
            setActiveConversationId(result.conversationId);
            setLastTimings(result.timings);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === tempAssistantId
                  ? {
                      ...m,
                      id: result.messageId,
                      conversationId: result.conversationId,
                      content: result.answer,
                      citations: result.citations,
                      tokenUsage: result.usage,
                    }
                  : m,
              ),
            );
          },
        });
      } else {
        const result = await apiClient.chatSync(payload);
        setActiveConversationId(result.conversationId);
        setLastTimings(result.timings);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId
              ? {
                  ...m,
                  id: result.messageId,
                  conversationId: result.conversationId,
                  content: result.answer,
                  citations: result.citations,
                  tokenUsage: result.usage,
                }
              : m,
          ),
        );
      }
      await loadWorkspaceData();
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== tempAssistantId));
      setBannerError(err instanceof Error ? err.message : 'Chat request failed');
    } finally {
      setChatBusy(false);
    }
  }

  async function handleRunSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;

    setBannerError(null);
    setSearchBusy(true);
    try {
      const res = await apiClient.search(searchMode, {
        query: q,
        ...(courseFilter.trim() ? { courseId: courseFilter.trim() } : {}),
        topK,
        rerank,
      });
      setSearchResults(res.results);
      setSearchTimings(res.timings ?? res.timingMs ?? null);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearchBusy(false);
    }
  }

  const dbCheck = readiness?.data.checks.database;
  const redisCheck = readiness?.data.checks.redis;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-badge">HR</div>
          <div>
            <div>Hybrid RAG Studio</div>
          </div>
        </div>

        <div className="topbar-right">
          <span className="status-pill" title="Supabase PostgreSQL + pgvector readiness">
            <span className={`dot ${dbCheck === 'ok' ? 'ok' : dbCheck ? 'err' : ''}`} />
            DB: {dbCheck ?? 'checking'}
          </span>
          <span className="status-pill" title="Upstash Redis TCP / BullMQ queue readiness">
            <span className={`dot ${redisCheck === 'ok' ? 'ok' : redisCheck ? 'err' : ''}`} />
            Redis: {redisCheck ?? 'checking'}
          </span>
          <a className="btn btn-sm" href="/api/docs" target="_blank" rel="noreferrer">
            Swagger API Docs
          </a>
          {session && (
            <>
              <span className="status-pill">
                {session.user.email} ({session.user.role})
              </span>
              <button className="btn btn-sm" onClick={() => void apiClient.logout()}>
                Sign Out
              </button>
            </>
          )}
        </div>
      </header>

      {!session ? (
        <main className="auth-overlay">
          <form className="auth-card" onSubmit={handleAuthSubmit}>
            <div>
              <h2 style={{ margin: '0 0 6px' }}>
                {authMode === 'login' ? 'Sign in to Hybrid RAG' : 'Create Organization'}
              </h2>
              <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>
                Multi-tenant knowledge workspace backed by pgvector, PostgreSQL FTS &amp; RRF.
              </p>
            </div>

            {bannerError && <div className="alert">{bannerError}</div>}

            {authMode === 'register' && (
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>Organization / Tenant Name</label>
                <input
                  className="input"
                  placeholder="Acme Engineering"
                  value={tenantName}
                  onChange={(e) => setTenantName(e.target.value)}
                  required
                />
              </div>
            )}

            <div>
              <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>Email</label>
              <input
                className="input"
                type="email"
                placeholder="you@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>

            <div>
              <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>Password</label>
              <input
                className="input"
                type="password"
                placeholder="Minimum 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
              />
            </div>

            {authMode === 'login' && (
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>Tenant ID (optional)</label>
                <input
                  className="input"
                  placeholder="UUID if email belongs to multiple orgs"
                  value={tenantIdInput}
                  onChange={(e) => setTenantIdInput(e.target.value)}
                />
              </div>
            )}

            <button className="btn btn-primary" type="submit" disabled={authLoading}>
              {authLoading
                ? 'Authenticating...'
                : authMode === 'login'
                  ? 'Sign In'
                  : 'Create Organization & Admin'}
            </button>

            <button
              type="button"
              className="btn"
              onClick={() => {
                setBannerError(null);
                setAuthMode((m) => (m === 'login' ? 'register' : 'login'));
              }}
            >
              {authMode === 'login'
                ? 'Need a new organization? Register'
                : 'Already have an account? Sign In'}
            </button>
          </form>
        </main>
      ) : (
        <div className="workspace">
          <aside className="sidebar">
            <div className="sidebar-tabs">
              <button
                className={`sidebar-tab ${sidebarTab === 'documents' ? 'active' : ''}`}
                onClick={() => setSidebarTab('documents')}
              >
                Documents ({documents.length})
              </button>
              <button
                className={`sidebar-tab ${sidebarTab === 'conversations' ? 'active' : ''}`}
                onClick={() => setSidebarTab('conversations')}
              >
                Chats ({conversations.length})
              </button>
            </div>

            <div className="sidebar-body">
              {sidebarTab === 'documents' ? (
                <>
                  <form className="upload-card" onSubmit={handleUpload}>
                    <strong style={{ fontSize: 13 }}>Upload Document</strong>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      PDF, DOCX, TXT, Markdown, CSV (stored in Supabase DB, ingested via BullMQ)
                    </span>
                    <input
                      type="file"
                      accept=".pdf,.docx,.txt,.md,.markdown,.csv"
                      onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                      style={{ fontSize: 12 }}
                    />
                    <input
                      className="input"
                      placeholder="Document title (optional)"
                      value={uploadTitle}
                      onChange={(e) => setUploadTitle(e.target.value)}
                    />
                    <input
                      className="input"
                      placeholder="Course / Collection ID (optional)"
                      value={uploadCourseId}
                      onChange={(e) => setUploadCourseId(e.target.value)}
                    />
                    <button className="btn btn-primary btn-sm" type="submit" disabled={!uploadFile || uploading}>
                      {uploading ? 'Uploading...' : 'Upload & Queue Ingestion'}
                    </button>
                  </form>

                  {Object.entries(activeJobs).map(([jobId, job]) => (
                    <div key={jobId} className="alert alert-info">
                      Ingesting ({job.stage}) — {job.percent}%
                    </div>
                  ))}

                  {documents.length === 0 ? (
                    <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      No documents uploaded yet for this tenant.
                    </p>
                  ) : (
                    documents.map((doc) => (
                      <div key={doc.id} className="list-item">
                        <div className="list-item-row">
                          <span className="item-title" title={doc.originalFilename}>
                            {doc.title}
                          </span>
                          <span className={`badge badge-${doc.status.toLowerCase()}`}>{doc.status}</span>
                        </div>
                        <div className="item-meta">
                          <span>{doc.originalFilename}</span>
                          <span>{doc.chunkCount} chunks</span>
                          {doc.courseId && <span>#{doc.courseId}</span>}
                        </div>
                        {doc.errorMessage && (
                          <div style={{ fontSize: 11, color: '#fda4af' }}>{doc.errorMessage}</div>
                        )}
                        <div className="list-item-row">
                          <button
                            className="btn btn-sm"
                            onClick={() => void handleReprocessDoc(doc.id)}
                          >
                            Reprocess
                          </button>
                          <button
                            className="btn btn-sm btn-danger"
                            onClick={() => void handleDeleteDoc(doc.id)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </>
              ) : (
                <>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setActiveConversationId(undefined);
                      setMessages([]);
                      setMainMode('chat');
                    }}
                  >
                    + New Conversation
                  </button>

                  {conversations.length === 0 ? (
                    <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      No saved conversations yet. Ask a question to start one.
                    </p>
                  ) : (
                    conversations.map((conv) => (
                      <div
                        key={conv.id}
                        className={`list-item ${activeConversationId === conv.id ? 'active' : ''}`}
                      >
                        <div className="list-item-row">
                          <button
                            type="button"
                            onClick={() => void selectConversation(conv.id)}
                            style={{
                              background: 'none',
                              border: 'none',
                              padding: 0,
                              textAlign: 'left',
                              cursor: 'pointer',
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            <div className="item-title">{conv.title}</div>
                          </button>
                          <button
                            className="btn btn-sm btn-danger"
                            onClick={() => void handleDeleteConversation(conv.id)}
                          >
                            ×
                          </button>
                        </div>
                        <div className="item-meta">
                          <span>{new Date(conv.updatedAt).toLocaleString()}</span>
                          {conv.courseId && <span>#{conv.courseId}</span>}
                        </div>
                      </div>
                    ))
                  )}
                </>
              )}
            </div>
          </aside>

          <main className="main-pane">
            <div className="main-header">
              <div className="mode-switch">
                <button
                  className={`mode-btn ${mainMode === 'chat' ? 'active' : ''}`}
                  onClick={() => setMainMode('chat')}
                >
                  RAG Chat
                </button>
                <button
                  className={`mode-btn ${mainMode === 'search' ? 'active' : ''}`}
                  onClick={() => setMainMode('search')}
                >
                  Hybrid Search Inspector
                </button>
              </div>

              <div className="controls-row">
                <input
                  className="input"
                  style={{ width: 150, padding: '5px 9px' }}
                  placeholder="Course filter"
                  value={courseFilter}
                  onChange={(e) => setCourseFilter(e.target.value)}
                />
                <label>
                  Top-K:{' '}
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={30}
                    value={topK}
                    onChange={(e) => setTopK(Number(e.target.value) || 8)}
                    style={{ width: 64, padding: '5px 8px' }}
                  />
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={rerank}
                    onChange={(e) => setRerank(e.target.checked)}
                  />
                  Rerank
                </label>
                {mainMode === 'chat' && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <input
                      type="checkbox"
                      checked={useStreaming}
                      onChange={(e) => setUseStreaming(e.target.checked)}
                    />
                    SSE Stream
                  </label>
                )}
              </div>
            </div>

            {bannerError && (
              <div style={{ padding: '10px 20px 0' }}>
                <div className="alert">{bannerError}</div>
              </div>
            )}

            {mainMode === 'chat' ? (
              <>
                <div className="chat-scroll">
                  {messages.length === 0 ? (
                    <div className="empty-state">
                      <h2>Grounded Hybrid RAG Workspace</h2>
                      <p>
                        Ask questions across your organization&apos;s uploaded documents. Every answer runs
                        pgvector semantic search + PostgreSQL Full-Text Search combined via Reciprocal Rank
                        Fusion (RRF) with page-level citations.
                      </p>
                      <div className="feature-grid">
                        <div className="feature-chip">
                          <strong>Semantic + Keyword RRF</strong>
                          <span>Combines cosine similarity and ts_rank_cd with k=60 fusion.</span>
                        </div>
                        <div className="feature-chip">
                          <strong>Verified Citations</strong>
                          <span>Page numbers, chunk IDs, and filenames from retrieved chunks only.</span>
                        </div>
                        <div className="feature-chip">
                          <strong>Tenant &amp; Course RLS</strong>
                          <span>Enforced at both JWT service layer and PostgreSQL policies.</span>
                        </div>
                        <div className="feature-chip">
                          <strong>Async BullMQ Ingestion</strong>
                          <span>Extracts, chunks, and embeds files via Upstash Redis workers.</span>
                        </div>
                      </div>
                    </div>
                  ) : (
                    messages.map((msg) => (
                      <div
                        key={msg.id}
                        className={`msg ${msg.role === 'user' ? 'msg-user' : 'msg-assistant'}`}
                      >
                        <div>{msg.content || '...'}</div>
                        {msg.role === 'assistant' && msg.citations.length > 0 && (
                          <div className="citations-box">
                            {msg.citations.map((cit, idx) => (
                              <span
                                key={`${cit.chunkId}-${idx}`}
                                className="citation-chip"
                                title={`Chunk ${cit.chunkId} | Score ${cit.score}`}
                              >
                                [S{idx + 1}] {cit.document}
                                {cit.page !== null ? ` · p.${cit.page}` : ''}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>

                {lastTimings && (
                  <div style={{ padding: '0 20px 8px', fontSize: 11, color: 'var(--text-muted)' }}>
                    Last query timings — Embed: {lastTimings.embeddingMs}ms · Vector:{' '}
                    {lastTimings.semanticMs}ms · Keyword: {lastTimings.keywordMs}ms · RRF:{' '}
                    {lastTimings.rrfMs}ms · Rerank: {lastTimings.rerankMs}ms · LLM:{' '}
                    {lastTimings.generationMs}ms
                  </div>
                )}

                <form className="composer" onSubmit={handleSendQuestion}>
                  <textarea
                    placeholder="Ask a question grounded in your documents..."
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendQuestion(e);
                      }
                    }}
                  />
                  <button className="btn btn-primary" type="submit" disabled={chatBusy || !question.trim()}>
                    {chatBusy ? 'Thinking...' : 'Ask'}
                  </button>
                </form>
              </>
            ) : (
              <div className="search-scroll">
                <form className="search-bar" onSubmit={handleRunSearch}>
                  <select
                    className="input"
                    style={{ width: 170 }}
                    value={searchMode}
                    onChange={(e) => setSearchMode(e.target.value as SearchMode)}
                  >
                    <option value="hybrid">Hybrid (RRF)</option>
                    <option value="semantic">Semantic (pgvector)</option>
                    <option value="keyword">Keyword (Postgres FTS)</option>
                  </select>
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 220 }}
                    placeholder="Test technical terms, concepts, or exact phrases..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  <button className="btn btn-primary" type="submit" disabled={searchBusy || !searchQuery.trim()}>
                    {searchBusy ? 'Searching...' : 'Run Search'}
                  </button>
                </form>

                {searchTimings !== null && (
                  <div className="score-row">
                    {typeof searchTimings === 'number' ? (
                      <span className="score-tag">Latency: {searchTimings}ms</span>
                    ) : (
                      <>
                        <span className="score-tag">Embed: {searchTimings.embeddingMs}ms</span>
                        <span className="score-tag">Vector: {searchTimings.semanticMs}ms</span>
                        <span className="score-tag">Keyword: {searchTimings.keywordMs}ms</span>
                        <span className="score-tag">RRF: {searchTimings.rrfMs}ms</span>
                        <span className="score-tag">Rerank: {searchTimings.rerankMs}ms</span>
                        <span className="score-tag">Total: {searchTimings.totalMs}ms</span>
                      </>
                    )}
                  </div>
                )}

                {searchResults.length === 0 ? (
                  <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                    Run a semantic, keyword, or RRF hybrid query to inspect ranked chunks and scores.
                  </p>
                ) : (
                  searchResults.map((chunk, idx) => (
                    <div key={chunk.chunkId} className="result-card">
                      <div className="list-item-row">
                        <strong>
                          #{idx + 1} · {chunk.originalFilename}
                          {chunk.pageNumber !== null ? ` (Page ${chunk.pageNumber})` : ''}
                        </strong>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          chunk #{chunk.chunkIndex}
                        </span>
                      </div>
                      <div className="score-row">
                        <span className="score-tag">Final: {chunk.finalScore.toFixed(5)}</span>
                        {chunk.rrfScore !== undefined && (
                          <span className="score-tag">RRF: {chunk.rrfScore.toFixed(5)}</span>
                        )}
                        {chunk.semanticRank !== undefined && (
                          <span className="score-tag">
                            Vec #{chunk.semanticRank} ({chunk.semanticScore?.toFixed(4)})
                          </span>
                        )}
                        {chunk.keywordRank !== undefined && (
                          <span className="score-tag">
                            FTS #{chunk.keywordRank} ({chunk.keywordScore?.toFixed(4)})
                          </span>
                        )}
                        {chunk.rerankScore !== undefined && (
                          <span className="score-tag">Rerank: {chunk.rerankScore.toFixed(4)}</span>
                        )}
                      </div>
                      <div style={{ fontSize: 13, lineHeight: 1.55, color: '#dbe4ff' }}>
                        {chunk.content}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </main>
        </div>
      )}
    </div>
  );
}
