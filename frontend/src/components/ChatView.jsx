import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  MessageSquare,
  Plus,
  Trash2,
  Copy,
  Check,
  BookOpen,
  Filter,
  Clock,
  Search,
  BrainCircuit,
  ArrowUp,
  Code,
  PenTool,
  Sparkles,
  ArrowRight,
} from 'lucide-react';
import { api } from '../services/api.js';
import { CitationModal } from './CitationModal.jsx';

const COMMAND_SUGGESTIONS = {
  learn: [
    'Summarize the key principles across the uploaded documents',
    'Explain the methodology and architecture details',
    'What are the main experimental or technical results?',
  ],
  code: [
    'Find code or algorithm specifications mentioned in the documents',
    'Extract API parameters, configurations, and schemas',
    'What are the software requirements and system constraints?',
  ],
  write: [
    'Draft an executive briefing based on the ingested documentation',
    'Create a quick question-and-answer guide from the sources',
    'Summarize the security and compliance policies',
  ],
};

function createLocalMessageStamp() {
  return {
    nowMs: Date.now(),
    iso: new Date().toISOString(),
  };
}

export function ChatView({ documents }) {
  const [conversations, setConversations] = useState([]);
  const [activeConvId, setActiveConvId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [inputText, setInputText] = useState('');
  const [loading, setLoading] = useState(false);
  const [selectedDocFilter, setSelectedDocFilter] = useState('all');
  const [selectedProvider, setSelectedProvider] = useState('auto');
  const [selectedCitation, setSelectedCitation] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const [activeHeroCategory, setActiveHeroCategory] = useState(null);

  const [searchEnabled, setSearchEnabled] = useState(true);
  const [deepResearchEnabled, setDeepResearchEnabled] = useState(false);
  const [reasonEnabled, setReasonEnabled] = useState(true);

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const skipFetchForConvRef = useRef(null);

  const safeDocs = Array.isArray(documents) ? documents : [];

  const refreshConversations = useCallback(async (selectFirstIfEmpty = false) => {
    try {
      const convs = await api.getConversations();
      const list = Array.isArray(convs) ? convs : [];
      setConversations(list);
      if (selectFirstIfEmpty && list.length > 0) {
        setActiveConvId((prev) => prev || list[0].id);
      }
    } catch (err) {
      console.error('Failed to load conversations:', err);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function initConversations() {
      try {
        const convs = await api.getConversations();
        if (cancelled) return;
        const list = Array.isArray(convs) ? convs : [];
        setConversations(list);
        if (list.length > 0) {
          setActiveConvId((prev) => prev || list[0].id);
        }
      } catch (err) {
        console.error('Failed to load conversations:', err);
      }
    }
    initConversations();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!activeConvId) {
      return undefined;
    }

    if (skipFetchForConvRef.current === activeConvId) {
      skipFetchForConvRef.current = null;
      return undefined;
    }

    async function loadMessages() {
      try {
        const conv = await api.getConversation(activeConvId);
        if (!cancelled) {
          setMessages(Array.isArray(conv?.messages) ? conv.messages : []);
        }
      } catch (err) {
        console.error('Failed to load messages:', err);
      }
    }

    loadMessages();
    return () => {
      cancelled = true;
    };
  }, [activeConvId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const handleSelectConversation = (id) => {
    if (id === activeConvId) return;
    setActiveConvId(id);
  };

  const handleNewConversation = async () => {
    try {
      const newConv = await api.createConversation('New Question');
      setConversations((prev) => [newConv, ...prev]);
      skipFetchForConvRef.current = newConv.id;
      setActiveConvId(newConv.id);
      setMessages([]);
      inputRef.current?.focus();
    } catch (err) {
      console.error('Failed to create new conversation:', err);
    }
  };

  const handleDeleteConversation = async (e, id) => {
    e.stopPropagation();
    try {
      await api.deleteConversation(id);
      const remaining = conversations.filter((c) => c.id !== id);
      setConversations(remaining);
      if (activeConvId === id) {
        const nextId = remaining.length > 0 ? remaining[0].id : null;
        setActiveConvId(nextId);
        if (!nextId) {
          setMessages([]);
        }
      }
    } catch (err) {
      console.error('Failed to delete conversation:', err);
    }
  };

  const handleClearAll = async () => {
    if (!window.confirm('Are you sure you want to clear all conversation history?')) return;
    try {
      await api.clearConversations();
      setConversations([]);
      setActiveConvId(null);
      setMessages([]);
    } catch (err) {
      console.error('Failed to clear conversations:', err);
    }
  };

  const handleSend = useCallback(
    async (overrideText) => {
      const textToSend = overrideText !== undefined ? overrideText : inputText;
      if (!String(textToSend).trim() || loading) return;

      const userText = String(textToSend).trim();
      setInputText('');

      const userStamp = createLocalMessageStamp();
      const tempUserMsg = {
        id: `temp_u_${userStamp.nowMs}`,
        conversation_id: activeConvId || 'new',
        role: 'user',
        content: userText,
        created_at: userStamp.iso,
      };
      setMessages((prev) => [...prev, tempUserMsg]);
      setLoading(true);

      try {
        let docIds;
        let sourceTypeFilter = 'all';
        if (selectedDocFilter === '__live_stream__') {
          sourceTypeFilter = 'live_stream';
        } else if (selectedDocFilter === '__documents__') {
          sourceTypeFilter = 'document';
        } else if (selectedDocFilter !== 'all') {
          sourceTypeFilter = 'document';
          docIds = [selectedDocFilter];
        }

        const topKValue = deepResearchEnabled ? 6 : 4;
        const providerParam = selectedProvider === 'auto' ? undefined : selectedProvider;

        const res = await api.askQuestion({
          question: userText,
          conversation_id: activeConvId || undefined,
          document_ids: docIds,
          top_k: topKValue,
          provider: providerParam,
          source_type_filter: sourceTypeFilter,
        });

        if (!activeConvId || activeConvId !== res.conversation_id) {
          skipFetchForConvRef.current = res.conversation_id;
          setActiveConvId(res.conversation_id);
          refreshConversations(false);
        }

        const assistantStamp = createLocalMessageStamp();
        const assistantMsg = {
          id: res.assistant_message_id || `asst_${assistantStamp.nowMs}`,
          conversation_id: res.conversation_id,
          role: 'assistant',
          content: res.answer,
          citations: Array.isArray(res.citations) ? res.citations : [],
          created_at: assistantStamp.iso,
          latency_ms: res.latency_ms,
          model_used: res.model_used,
        };

        setMessages((prev) => [...prev, assistantMsg]);
      } catch (err) {
        const errStamp = createLocalMessageStamp();
        const errorMsg = {
          id: `err_${errStamp.nowMs}`,
          conversation_id: activeConvId || 'error',
          role: 'assistant',
          content: `Error: ${err?.message || 'Failed to retrieve grounded answer.'}`,
          created_at: errStamp.iso,
        };
        setMessages((prev) => [...prev, errorMsg]);
      } finally {
        setLoading(false);
      }
    },
    [
      activeConvId,
      deepResearchEnabled,
      inputText,
      loading,
      refreshConversations,
      selectedDocFilter,
      selectedProvider,
    ]
  );

  const handleCopy = (id, text) => {
    navigator.clipboard?.writeText(text || '');
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="knowledge-container" style={{ maxWidth: '1380px' }}>
      <div className="chat-layout">
        {/* Left Conversation Sidebar */}
        <aside className="chat-sidebar">
          <div className="chat-sidebar-header">
            <span className="metric-label">Conversations</span>
            <button
              type="button"
              onClick={handleNewConversation}
              className="btn btn-primary btn-icon"
              title="Start new conversation"
              aria-label="Start new conversation"
              style={{ width: '28px', height: '28px', borderRadius: '9999px' }}
            >
              <Plus size={14} />
            </button>
          </div>

          <div className="chat-conv-list">
            {conversations.length === 0 ? (
              <div className="empty-state" style={{ padding: '28px 12px' }}>
                <span>No chats yet.</span>
              </div>
            ) : (
              conversations.map((conv) => {
                const active = conv.id === activeConvId;
                return (
                  <div
                    key={conv.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleSelectConversation(conv.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectConversation(conv.id);
                      }
                    }}
                    className={`chat-conv-item ${active ? 'active' : ''}`}
                  >
                    <div className="flex items-center gap-2" style={{ minWidth: 0, flex: 1 }}>
                      <MessageSquare
                        size={14}
                        style={{
                          color: active ? 'var(--accent-cyan)' : 'var(--text-muted)',
                          flexShrink: 0,
                        }}
                      />
                      <span className="truncate">{conv.title || 'Conversation'}</span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteConversation(e, conv.id)}
                      className="session-delete-btn"
                      title="Delete chat"
                      aria-label={`Delete conversation ${conv.title || 'Conversation'}`}
                      style={{ width: '24px', height: '24px' }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {conversations.length > 0 && (
            <div className="chat-sidebar-footer">
              <button
                type="button"
                onClick={handleClearAll}
                className="btn btn-ghost btn-sm"
                style={{ width: '100%' }}
              >
                <Trash2 size={13} />
                <span>Clear All History</span>
              </button>
            </div>
          )}
        </aside>

        {/* Main Chat Interface */}
        <section className="chat-main">
          {/* Knowledge Scope & Provider Header */}
          <div className="chat-scope-bar">
            <div className="flex items-center gap-2 flex-wrap">
              <Filter size={14} style={{ color: 'var(--accent-cyan)' }} />
              <label htmlFor="chat-scope-select" className="text-secondary" style={{ fontWeight: 600 }}>
                Knowledge Scope:
              </label>
              <select
                id="chat-scope-select"
                value={selectedDocFilter}
                onChange={(e) => setSelectedDocFilter(e.target.value)}
                className="select"
                style={{ width: 'auto', minWidth: '210px', padding: '5px 10px', fontSize: '12px' }}
              >
                <option value="all">All Knowledge ({safeDocs.length} Docs + Live DB)</option>
                <option value="__documents__">Uploaded Documents Only ({safeDocs.length})</option>
                <option value="__live_stream__">Live Database &amp; Stream Logs</option>
                {safeDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.original_name}
                  </option>
                ))}
              </select>

              <label htmlFor="chat-provider-select" className="text-secondary" style={{ fontWeight: 600 }}>
                LLM Router:
              </label>
              <select
                id="chat-provider-select"
                value={selectedProvider}
                onChange={(e) => setSelectedProvider(e.target.value)}
                className="select"
                style={{ width: 'auto', minWidth: '210px', padding: '5px 10px', fontSize: '12px' }}
              >
                <option value="auto">Auto (Task-Based Intent Router)</option>
                <option value="gemini">Google Gemini (Gemini 2.5 Flash)</option>
                <option value="ollama">Ollama (Local Models / CodeLlama)</option>
                <option value="openai">OpenAI (GPT-4o-mini)</option>
                <option value="smart_local">Smart Local Grounded Engine</option>
              </select>
            </div>

            <span className="badge badge-ok">
              <span className="pulse-dot" />
              <span>Zero Hallucination Grounded Mode</span>
            </span>
          </div>

          {/* Messages Thread */}
          <div className="chat-messages">
            {messages.length === 0 ? (
              <div className="chat-hero">
                <div style={{ width: '64px', height: '64px' }} aria-hidden="true">
                  <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 200 200" width="100%" height="100%">
                    <defs>
                      <linearGradient id="smartxChatGrad" x1="0" y1="0" x2="200" y2="200" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#38bdf8" />
                        <stop offset="50%" stopColor="#3b82f6" />
                        <stop offset="100%" stopColor="#a78bfa" />
                      </linearGradient>
                    </defs>
                    <circle cx="100" cy="100" r="74" stroke="url(#smartxChatGrad)" strokeWidth="28" opacity="0.9" />
                    <circle cx="100" cy="100" r="40" stroke="#38bdf8" strokeWidth="3" strokeDasharray="8 8" opacity="0.55" />
                  </svg>
                </div>

                <div>
                  <h2
                    style={{
                      fontSize: '24px',
                      fontWeight: 700,
                      background: 'linear-gradient(135deg, #38bdf8 0%, #60a5fa 60%, #a78bfa 100%)',
                      WebkitBackgroundClip: 'text',
                      WebkitTextFillColor: 'transparent',
                    }}
                  >
                    Ready to assist you
                  </h2>
                  <p className="text-secondary" style={{ fontSize: '13px', maxWidth: '460px', marginTop: '6px' }}>
                    Ask grounded questions across your uploaded documents and live stream telemetry, or pick a prompt category below.
                  </p>
                </div>

                <div className="chat-hero-grid">
                  <button
                    type="button"
                    onClick={() =>
                      setActiveHeroCategory((prev) => (prev === 'learn' ? null : 'learn'))
                    }
                    className={`chat-command-card ${activeHeroCategory === 'learn' ? 'active' : ''}`}
                  >
                    <BookOpen size={20} style={{ color: 'var(--accent-cyan)' }} />
                    <span>Learn</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setActiveHeroCategory((prev) => (prev === 'code' ? null : 'code'))
                    }
                    className={`chat-command-card ${activeHeroCategory === 'code' ? 'active' : ''}`}
                  >
                    <Code size={20} style={{ color: 'var(--accent-cyan)' }} />
                    <span>Code &amp; Specs</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setActiveHeroCategory((prev) => (prev === 'write' ? null : 'write'))
                    }
                    className={`chat-command-card ${activeHeroCategory === 'write' ? 'active' : ''}`}
                  >
                    <PenTool size={20} style={{ color: 'var(--accent-cyan)' }} />
                    <span>Synthesize</span>
                  </button>
                </div>

                {activeHeroCategory && (
                  <div className="chat-prompts-list">
                    {COMMAND_SUGGESTIONS[activeHeroCategory].map((suggestion, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleSend(suggestion)}
                        className="btn btn-secondary"
                        style={{
                          width: '100%',
                          justifyContent: 'space-between',
                          padding: '10px 14px',
                          textAlign: 'left',
                          whiteSpace: 'normal',
                        }}
                      >
                        <span className="flex items-center gap-2">
                          <Sparkles size={14} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
                          <span>{suggestion}</span>
                        </span>
                        <ArrowRight size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              messages.map((m) => {
                const isUser = m.role === 'user';
                const citations = Array.isArray(m.citations) ? m.citations : [];
                return (
                  <div key={m.id} className={`chat-bubble-wrap ${isUser ? 'user' : 'assistant'}`}>
                    <div className="chat-bubble">
                      <div>{m.content}</div>
                      {!isUser && (
                        <div className="chat-bubble-meta">
                          <div className="flex items-center gap-2 flex-wrap">
                            {m.model_used && <span className="badge badge-info">{m.model_used}</span>}
                            {m.latency_ms !== undefined && (
                              <span className="flex items-center gap-1 mono">
                                <Clock size={11} />
                                <span>{m.latency_ms} ms</span>
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopy(m.id, m.content)}
                            className="btn btn-ghost btn-sm"
                            style={{ padding: '2px 8px' }}
                          >
                            {copiedId === m.id ? (
                              <>
                                <Check size={12} style={{ color: 'var(--accent-emerald)' }} />
                                <span style={{ color: 'var(--accent-emerald)' }}>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy size={12} />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>

                    {!isUser && citations.length > 0 && (
                      <div className="chat-citations">
                        {citations.map((cite, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setSelectedCitation(cite)}
                            className="citation-chip"
                          >
                            <BookOpen size={12} style={{ color: 'var(--accent-cyan)' }} />
                            <span className="truncate" style={{ maxWidth: '150px' }}>
                              {cite.document_name}
                            </span>
                            <span className="text-muted">• P.{cite.page_number ?? 1}</span>
                            <span className="badge badge-info" style={{ padding: '0 6px', fontSize: '10px' }}>
                              {Math.round((cite.similarity_score || 0) * 100)}%
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {loading && (
              <div className="flex items-center gap-2 text-secondary" style={{ fontSize: '12.5px' }}>
                <div className="spinner" style={{ width: '16px', height: '16px', borderWidth: '2px' }} />
                <span>Retrieving relevant chunks and synthesizing grounded answer...</span>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Input Composer */}
          <div className="chat-composer-wrap">
            <div className="chat-composer">
              <input
                ref={inputRef}
                type="text"
                placeholder="Ask me anything about your documents or live stream..."
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={loading}
                className="chat-composer-input"
              />

              <div className="chat-composer-actions">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setSearchEnabled(!searchEnabled)}
                    className={`pill-tab ${searchEnabled ? 'active' : ''}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <Search size={13} />
                    <span>Search</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDeepResearchEnabled(!deepResearchEnabled)}
                    className={`pill-tab ${deepResearchEnabled ? 'active' : ''}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      border: '1px solid var(--border-subtle)',
                    }}
                    title="Toggle deeper Top-K (6 chunks instead of 4)"
                  >
                    <Sparkles size={13} />
                    <span>Deep Research ({deepResearchEnabled ? 'Top-6' : 'Top-4'})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setReasonEnabled(!reasonEnabled)}
                    className={`pill-tab ${reasonEnabled ? 'active' : ''}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <BrainCircuit size={13} />
                    <span>Reason</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => handleSend()}
                  disabled={!inputText.trim() || loading}
                  className="btn btn-primary btn-icon"
                  title="Send Question"
                  aria-label="Send Question"
                  style={{ borderRadius: '9999px' }}
                >
                  <ArrowUp size={16} />
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      <CitationModal citation={selectedCitation} onClose={() => setSelectedCitation(null)} />
    </div>
  );
}

export default ChatView;
