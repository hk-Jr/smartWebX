const RAW_API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';
export const API_BASE_URL = RAW_API_BASE.replace(/\/+$/, '');

function resolveWsBaseUrl() {
  const configured = import.meta.env.VITE_WS_URL;
  if (configured && configured.trim()) {
    return configured.trim().replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws/stream`;
  }
  return 'ws://localhost:5000/ws/stream';
}

export function buildStreamWsUrl(sessionId, persist = true) {
  const base = resolveWsBaseUrl();
  const params = new URLSearchParams();
  if (sessionId) params.set('sessionId', sessionId);
  params.set('persist', persist ? 'true' : 'false');
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}${params.toString()}`;
}

export async function requestJson(path, options = {}) {
  const normalizedPath = path.startsWith('http')
    ? path
    : `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;

  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers = { ...(options.headers || {}) };
  if (options.body && !isFormData && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(normalizedPath, {
    ...options,
    headers,
  });

  let payload = null;
  const text = await res.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { detail: text };
    }
  }

  if (!res.ok) {
    const message =
      (payload && (payload.detail || payload.error || payload.message)) ||
      res.statusText ||
      `Request failed (${res.status})`;
    const error = new Error(typeof message === 'string' ? message : JSON.stringify(message));
    error.status = res.status;
    error.payload = payload;
    throw error;
  }

  return payload;
}

export const api = {
  buildStreamWsUrl,

  // Composite Gateway Health (200 ok | 503 degraded with error.payload)
  checkHealth: () => requestJson('/health'),

  // Telemetry Sessions & Persisted Stream History
  createSession: (labelOrPayload) => {
    const body =
      typeof labelOrPayload === 'string'
        ? { label: labelOrPayload }
        : labelOrPayload || {};
    return requestJson('/sessions', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  getSessions: (limit = 20) => {
    const params = new URLSearchParams({ limit: String(limit) });
    return requestJson(`/sessions?${params.toString()}`);
  },

  getSessionDetail: (sessionId, limit = 120) => {
    const params = new URLSearchParams({ limit: String(limit) });
    return requestJson(`/sessions/${encodeURIComponent(sessionId)}?${params.toString()}`);
  },

  endSession: (sessionId) =>
    requestJson(`/sessions/${encodeURIComponent(sessionId)}/end`, {
      method: 'PATCH',
    }),

  deleteSession: (sessionId) =>
    requestJson(`/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),

  getStreamHistory: ({ sessionId, phase, page = 1, limit = 25 } = {}) => {
    const params = new URLSearchParams();
    if (sessionId) params.set('sessionId', sessionId);
    if (phase && String(phase).toUpperCase() !== 'ALL') params.set('phase', phase);
    if (page) params.set('page', String(page));
    if (limit) params.set('limit', String(limit));
    return requestJson(`/streams/history?${params.toString()}`);
  },

  deleteStreamHistory: (sessionIdOrOpts) => {
    const sessionId =
      typeof sessionIdOrOpts === 'string' ? sessionIdOrOpts : sessionIdOrOpts?.sessionId;
    const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    return requestJson(`/streams/history${query}`, {
      method: 'DELETE',
    });
  },

  // Dashboard
  getDashboardStats: () => requestJson('/dashboard/stats'),

  // Documents
  getDocuments: ({ skip = 0, limit = 100 } = {}) => {
    const params = new URLSearchParams({ skip: String(skip), limit: String(limit) });
    return requestJson(`/documents?${params.toString()}`);
  },

  getDocument: (id) => requestJson(`/documents/${encodeURIComponent(id)}`),

  uploadDocuments: (files) => {
    const formData = new FormData();
    Array.from(files || []).forEach((file) => formData.append('files', file));
    return requestJson('/documents/upload', {
      method: 'POST',
      body: formData,
    });
  },

  deleteDocument: (id) =>
    requestJson(`/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  reprocessDocument: (id) =>
    requestJson(`/documents/${encodeURIComponent(id)}/reprocess`, {
      method: 'POST',
    }),

  // Chat & Grounded Q&A
  askQuestion: ({
    question,
    conversation_id,
    top_k,
    similarity_threshold,
    document_ids,
    provider,
    model,
    source_type_filter,
  }) =>
    requestJson('/chat/ask', {
      method: 'POST',
      body: JSON.stringify({
        question,
        conversation_id,
        top_k,
        similarity_threshold,
        document_ids,
        provider,
        model,
        source_type_filter,
      }),
    }),

  getConversations: () => requestJson('/chat/conversations'),

  getConversation: (id) => requestJson(`/chat/conversations/${encodeURIComponent(id)}`),

  createConversation: (title) =>
    requestJson('/chat/conversations', {
      method: 'POST',
      body: JSON.stringify({ title: title || 'New Conversation' }),
    }),

  deleteConversation: (id) =>
    requestJson(`/chat/conversations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  clearConversations: () =>
    requestJson('/chat/conversations', {
      method: 'DELETE',
    }),

  // Vector Search Explorer
  search: ({ query, top_k, similarity_threshold, document_ids }) =>
    requestJson('/search', {
      method: 'POST',
      body: JSON.stringify({ query, top_k, similarity_threshold, document_ids }),
    }),

  // System Settings & Ollama Discovery
  getSettings: () => requestJson('/settings'),

  updateSettings: (settings) =>
    requestJson('/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  getOllamaModels: (ollamaUrl) => {
    const query = ollamaUrl ? `?ollama_url=${encodeURIComponent(ollamaUrl)}` : '';
    return requestJson(`/settings/ollama-models${query}`);
  },

  // Live Stream Engine & Live DB Ingestion
  getStreamStatus: () => requestJson('/stream/status'),

  getStreamMetrics: () => requestJson('/stream/metrics'),

  getStreamCategories: () => requestJson('/stream/categories'),

  startStream: (speed = 1.0, autoCyclePhases) => {
    const body =
      typeof speed === 'object' && speed !== null
        ? speed
        : {
            speed,
            ...(typeof autoCyclePhases === 'boolean'
              ? { auto_cycle_phases: autoCyclePhases }
              : {}),
          };
    return requestJson('/stream/start', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  pauseStream: () =>
    requestJson('/stream/pause', {
      method: 'POST',
    }),

  resumeStream: () =>
    requestJson('/stream/resume', {
      method: 'POST',
    }),

  resetStream: (clearCustom = false) => {
    const query = clearCustom ? '?clear_custom=true' : '';
    return requestJson(`/stream/reset${query}`, {
      method: 'POST',
    });
  },

  triggerSpike: (categories) => {
    const categoryList = Array.isArray(categories)
      ? categories
      : categories
        ? [categories]
        : [];
    return requestJson('/stream/trigger-spike', {
      method: 'POST',
      body: JSON.stringify({ categories: categoryList }),
    });
  },

  ingestLiveEvents: ({ events, source_id, source_name, index_vectors = true }) =>
    requestJson('/stream/ingest', {
      method: 'POST',
      body: JSON.stringify({ events, source_id, source_name, index_vectors }),
    }),

  getLiveEvents: ({ source_id, event_type, entity, limit = 50 } = {}) => {
    const params = new URLSearchParams();
    if (source_id) params.set('source_id', source_id);
    if (event_type) params.set('event_type', event_type);
    if (entity) params.set('entity', entity);
    if (limit) params.set('limit', String(limit));
    return requestJson(`/stream/events?${params.toString()}`);
  },

  getLiveSources: () => requestJson('/stream/sources'),

  createLiveSource: (payload) =>
    requestJson('/stream/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleLiveSource: (sourceId, isActive) =>
    requestJson(`/stream/sources/${encodeURIComponent(sourceId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_active: isActive }),
    }),

  syncLiveSource: (sourceId) =>
    requestJson(`/stream/sources/${encodeURIComponent(sourceId)}/sync`, {
      method: 'POST',
    }),

  deleteLiveSource: (sourceId) =>
    requestJson(`/stream/sources/${encodeURIComponent(sourceId)}`, {
      method: 'DELETE',
    }),

  askStreamQuestion: async (question, provider, options = {}) => {
    const payload = { question, ...options };
    if (provider && provider !== 'auto') payload.provider = provider;

    try {
      return await requestJson('/stream/ask', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    } catch {
      const fallbackPayload = {
        question,
        source_type_filter: 'live_stream',
        ...options,
      };
      if (provider && provider !== 'auto') fallbackPayload.provider = provider;
      return requestJson('/chat/ask', {
        method: 'POST',
        body: JSON.stringify(fallbackPayload),
      });
    }
  },
};

export default api;
