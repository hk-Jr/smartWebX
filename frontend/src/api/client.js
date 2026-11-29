const API_BASE = '/api';

export const api = {
  // Health
  checkHealth: async () => {
    const res = await fetch(`${API_BASE}/health`);
    if (!res.ok) throw new Error('Health check failed');
    return res.json();
  },

  // Dashboard
  getDashboardStats: async () => {
    const res = await fetch(`${API_BASE}/dashboard/stats`);
    if (!res.ok) throw new Error('Failed to fetch dashboard statistics');
    return res.json();
  },

  // Documents
  getDocuments: async () => {
    const res = await fetch(`${API_BASE}/documents`);
    if (!res.ok) throw new Error('Failed to fetch documents');
    return res.json();
  },

  getDocument: async (id) => {
    const res = await fetch(`${API_BASE}/documents/${id}`);
    if (!res.ok) throw new Error('Failed to fetch document details');
    return res.json();
  },

  uploadDocuments: async (files) => {
    const formData = new FormData();
    files.forEach((file) => formData.append('files', file));

    const res = await fetch(`${API_BASE}/documents/upload`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Upload failed' }));
      throw new Error(err.detail || 'Upload failed');
    }
    return res.json();
  },

  deleteDocument: async (id) => {
    const res = await fetch(`${API_BASE}/documents/${id}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error('Failed to delete document');
  },

  reprocessDocument: async (id) => {
    const res = await fetch(`${API_BASE}/documents/${id}/reprocess`, {
      method: 'POST',
    });
    if (!res.ok) throw new Error('Failed to reprocess document');
    return res.json();
  },

  // Chat
  askQuestion: async ({ question, conversation_id, top_k, similarity_threshold, document_ids, provider, model, source_type_filter }) => {
    const res = await fetch(`${API_BASE}/chat/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, conversation_id, top_k, similarity_threshold, document_ids, provider, model, source_type_filter }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to answer question' }));
      throw new Error(err.detail || 'Failed to answer question');
    }
    return res.json();
  },

  // Live Stream
  getStreamStatus: async () => {
    const res = await fetch(`${API_BASE}/stream/status`);
    if (!res.ok) throw new Error('Failed to fetch stream status');
    return res.json();
  },

  getStreamMetrics: async () => {
    const res = await fetch(`${API_BASE}/stream/metrics`);
    if (!res.ok) throw new Error('Failed to fetch stream metrics');
    return res.json();
  },

  startStream: async (speed = 1.0) => {
    const res = await fetch(`${API_BASE}/stream/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speed }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to start stream' }));
      throw new Error(err.detail || 'Failed to start stream');
    }
    return res.json();
  },

  pauseStream: async () => {
    const res = await fetch(`${API_BASE}/stream/pause`, {
      method: 'POST',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to pause stream' }));
      throw new Error(err.detail || 'Failed to pause stream');
    }
    return res.json();
  },

  resetStream: async () => {
    const res = await fetch(`${API_BASE}/stream/reset`, {
      method: 'POST',
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to reset stream' }));
      throw new Error(err.detail || 'Failed to reset stream');
    }
    return res.json();
  },

  triggerSpike: async (categories) => {
    const categoryList = Array.isArray(categories) ? categories : [categories];
    const res = await fetch(`${API_BASE}/stream/trigger-spike`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categories: categoryList }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to trigger spike' }));
      throw new Error(err.detail || 'Failed to trigger spike');
    }
    return res.json();
  },

  askStreamQuestion: async (question) => {
    // Attempt /api/stream/ask first
    try {
      const res = await fetch(`${API_BASE}/stream/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Fall through to /chat/ask
    }

    // Fallback to /api/chat/ask with source_type_filter: 'live_stream'
    const res = await fetch(`${API_BASE}/chat/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, source_type_filter: 'live_stream' }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Failed to answer stream question' }));
      throw new Error(err.detail || 'Failed to answer stream question');
    }
    return res.json();
  },

  getConversations: async () => {
    const res = await fetch(`${API_BASE}/chat/conversations`);
    if (!res.ok) throw new Error('Failed to fetch conversations');
    return res.json();
  },

  getConversation: async (id) => {
    const res = await fetch(`${API_BASE}/chat/conversations/${id}`);
    if (!res.ok) throw new Error('Failed to fetch conversation history');
    return res.json();
  },

  createConversation: async (title) => {
    const res = await fetch(`${API_BASE}/chat/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: title || 'New Conversation' }),
    });
    if (!res.ok) throw new Error('Failed to create conversation');
    return res.json();
  },

  deleteConversation: async (id) => {
    const res = await fetch(`${API_BASE}/chat/conversations/${id}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error('Failed to delete conversation');
  },

  clearConversations: async () => {
    const res = await fetch(`${API_BASE}/chat/conversations`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error('Failed to clear conversations');
  },

  // Search Explorer
  search: async ({ query, top_k, similarity_threshold, document_ids }) => {
    const res = await fetch(`${API_BASE}/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, top_k, similarity_threshold, document_ids }),
    });
    if (!res.ok) throw new Error('Search failed');
    return res.json();
  },

  // Settings
  getSettings: async () => {
    const res = await fetch(`${API_BASE}/settings`);
    if (!res.ok) throw new Error('Failed to fetch settings');
    return res.json();
  },

  updateSettings: async (settings) => {
    const res = await fetch(`${API_BASE}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    if (!res.ok) throw new Error('Failed to update settings');
    return res.json();
  },
};

