import React, { useState } from 'react';
import {
  Key,
  Sliders,
  CheckCircle2,
  Sparkles,
  Save,
  Info,
  RefreshCw,
  AlertCircle,
  Cpu,
} from 'lucide-react';
import { api } from '../services/api.js';

const PROVIDERS = [
  { id: 'smart_local', name: 'Smart Local RAG', desc: 'Zero keys needed, built-in', defaultModel: null },
  { id: 'gemini', name: 'Google Gemini', desc: 'Gemini 2.5 Flash / Pro', defaultModel: 'gemini-2.5-flash' },
  { id: 'openai', name: 'OpenAI', desc: 'GPT-4o / GPT-4o mini', defaultModel: 'gpt-4o-mini' },
  { id: 'ollama', name: 'Local Ollama', desc: 'Llama 3 / Mistral / Auto', defaultModel: 'auto' },
];

export function SettingsView({ settings, onSettingsUpdated }) {
  const [draft, setDraft] = useState({});
  const [geminiKey, setGeminiKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');

  const [saving, setSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [saveError, setSaveError] = useState(null);

  const [discoveringOllama, setDiscoveringOllama] = useState(false);
  const [ollamaModels, setOllamaModels] = useState([]);
  const [ollamaDiscoveryNote, setOllamaDiscoveryNote] = useState(null);
  const [ollamaError, setOllamaError] = useState(null);

  const provider = draft.llm_provider ?? settings?.llm_provider ?? 'smart_local';
  const model = draft.llm_model ?? settings?.llm_model ?? 'gemini-2.5-flash';
  const chunkSize = draft.chunk_size ?? settings?.chunk_size ?? 500;
  const chunkOverlap = draft.chunk_overlap ?? settings?.chunk_overlap ?? 50;
  const topK = draft.top_k ?? settings?.top_k ?? 4;
  const threshold = draft.similarity_threshold ?? settings?.similarity_threshold ?? 0.3;
  const ollamaUrl = draft.ollama_base_url ?? settings?.ollama_base_url ?? 'http://localhost:11434';

  const patchDraft = (updates) => {
    setDraft((prev) => ({ ...prev, ...updates }));
  };

  const handleDiscoverOllamaModels = async () => {
    setDiscoveringOllama(true);
    setOllamaError(null);
    setOllamaDiscoveryNote(null);
    try {
      const res = await api.getOllamaModels(ollamaUrl.trim() || undefined);
      const models = Array.isArray(res?.available_models) ? res.available_models : [];
      setOllamaModels(models);
      setOllamaDiscoveryNote(
        models.length > 0
          ? `Discovered ${models.length} local Ollama model${models.length === 1 ? '' : 's'}. Click any tag to select.`
          : `Reachable at ${res?.ollama_url || ollamaUrl}, but no pulled models were reported.`
      );
    } catch (err) {
      setOllamaModels([]);
      setOllamaError(err?.message || 'Unable to query Ollama models endpoint.');
    } finally {
      setDiscoveringOllama(false);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setSavedSuccess(false);
    setSaveError(null);

    try {
      const payload = {
        llm_provider: provider,
        llm_model: model,
        chunk_size: chunkSize,
        chunk_overlap: chunkOverlap,
        top_k: topK,
        similarity_threshold: threshold,
        ollama_base_url: ollamaUrl,
      };

      if (geminiKey.trim()) payload.gemini_api_key = geminiKey.trim();
      if (openaiKey.trim()) payload.openai_api_key = openaiKey.trim();

      await api.updateSettings(payload);
      setDraft({});
      setGeminiKey('');
      setOpenaiKey('');
      setSavedSuccess(true);
      if (onSettingsUpdated) {
        await onSettingsUpdated();
      }
      setTimeout(() => setSavedSuccess(false), 3000);
    } catch (err) {
      setSaveError(err?.message || 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="settings-container">
      <div>
        <h2 className="card-title" style={{ fontSize: '18px' }}>
          System Settings &amp; Model Configuration
        </h2>
        <p className="card-subtitle">
          Configure AI providers, embeddings, chunking strategies, and retrieval thresholds.
        </p>
      </div>

      <form onSubmit={handleSave} className="flex-col gap-4">
        {/* Generative AI Provider */}
        <section className="settings-section">
          <div className="flex items-center gap-2">
            <Sparkles size={17} style={{ color: 'var(--accent-cyan)' }} />
            <h3 className="card-title">Generative AI Provider</h3>
          </div>

          <div className="provider-grid">
            {PROVIDERS.map((p) => {
              const active = provider === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    patchDraft({
                      llm_provider: p.id,
                      ...(p.defaultModel ? { llm_model: p.defaultModel } : {}),
                    });
                  }}
                  className={`provider-card ${active ? 'active' : ''}`}
                >
                  <div
                    style={{
                      fontWeight: 700,
                      fontSize: '13px',
                      color: active ? 'var(--accent-cyan)' : 'var(--text-primary)',
                    }}
                  >
                    {p.name}
                  </div>
                  <div className="text-secondary" style={{ fontSize: '11.5px', marginTop: '3px' }}>
                    {p.desc}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="form-group">
            <label htmlFor="settings-model-id" className="form-label">
              Model Identifier
            </label>
            <input
              id="settings-model-id"
              type="text"
              value={model}
              onChange={(e) => patchDraft({ llm_model: e.target.value })}
              className="input mono"
            />
          </div>
        </section>

        {/* API Credentials & Ollama Discovery */}
        <section className="settings-section">
          <div className="flex items-center gap-2">
            <Key size={17} style={{ color: 'var(--accent-cyan)' }} />
            <h3 className="card-title">API Keys &amp; Endpoints</h3>
          </div>

          {/* Gemini API Key */}
          <div className="form-group">
            <div className="form-label">
              <label htmlFor="settings-gemini-key">Google Gemini API Key</label>
              {settings?.has_gemini_key ? (
                <span className="badge badge-ok">
                  <CheckCircle2 size={11} />
                  <span>Key Stored &amp; Active</span>
                </span>
              ) : (
                <span className="badge badge-neutral">Not configured</span>
              )}
            </div>
            <input
              id="settings-gemini-key"
              type="password"
              placeholder={
                settings?.has_gemini_key
                  ? '•••••••••••••••• (Leave blank to keep existing)'
                  : 'Enter GEMINI_API_KEY'
              }
              value={geminiKey}
              onChange={(e) => setGeminiKey(e.target.value)}
              className="input"
            />
          </div>

          {/* OpenAI API Key */}
          <div className="form-group">
            <div className="form-label">
              <label htmlFor="settings-openai-key">OpenAI API Key</label>
              {settings?.has_openai_key ? (
                <span className="badge badge-ok">
                  <CheckCircle2 size={11} />
                  <span>Key Stored &amp; Active</span>
                </span>
              ) : (
                <span className="badge badge-neutral">Not configured</span>
              )}
            </div>
            <input
              id="settings-openai-key"
              type="password"
              placeholder={
                settings?.has_openai_key
                  ? '•••••••••••••••• (Leave blank to keep existing)'
                  : 'Enter sk-... API Key'
              }
              value={openaiKey}
              onChange={(e) => setOpenaiKey(e.target.value)}
              className="input"
            />
          </div>

          {/* Ollama Base URL + Live Model Discovery */}
          <div className="form-group">
            <label htmlFor="settings-ollama-url" className="form-label">
              Ollama Base URL &amp; Live Model Discovery
            </label>
            <div className="ollama-row">
              <input
                id="settings-ollama-url"
                type="text"
                value={ollamaUrl}
                onChange={(e) => patchDraft({ ollama_base_url: e.target.value })}
                className="input mono"
                placeholder="http://localhost:11434"
              />
              <button
                type="button"
                onClick={handleDiscoverOllamaModels}
                disabled={discoveringOllama}
                className="btn btn-secondary"
              >
                <RefreshCw size={14} className={discoveringOllama ? 'spin' : ''} />
                <span>{discoveringOllama ? 'Discovering...' : 'Discover Models'}</span>
              </button>
            </div>

            {ollamaDiscoveryNote && (
              <div className="text-secondary mt-2" style={{ fontSize: '12px' }}>
                {ollamaDiscoveryNote}
              </div>
            )}

            {ollamaError && (
              <div className="alert alert-warn mt-2">
                <div className="flex items-center gap-2">
                  <AlertCircle size={14} />
                  <span>{ollamaError}</span>
                </div>
              </div>
            )}

            {ollamaModels.length > 0 && (
              <div className="preset-row mt-2">
                {ollamaModels.map((mName) => {
                  const selected = provider === 'ollama' && model === mName;
                  return (
                    <button
                      key={mName}
                      type="button"
                      onClick={() => patchDraft({ llm_provider: 'ollama', llm_model: mName })}
                      className={`preset-pill ${selected ? 'active' : ''}`}
                      style={
                        selected
                          ? {
                              borderColor: 'rgba(56, 189, 248, 0.5)',
                              color: 'var(--accent-cyan)',
                              background: 'rgba(56, 189, 248, 0.14)',
                            }
                          : undefined
                      }
                    >
                      <Cpu size={12} style={{ marginRight: '4px', verticalAlign: '-2px' }} />
                      <span className="mono">{mName}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Chunking & Retrieval Parameters */}
        <section className="settings-section">
          <div className="flex items-center gap-2">
            <Sliders size={17} style={{ color: 'var(--accent-cyan)' }} />
            <h3 className="card-title">Chunking &amp; Retrieval Parameters</h3>
          </div>

          <div className="settings-params-grid">
            <div className="form-group">
              <div className="form-label">
                <span>Chunk Size (characters)</span>
                <span className="mono" style={{ color: 'var(--accent-cyan)' }}>
                  {chunkSize} chars
                </span>
              </div>
              <input
                type="range"
                min="200"
                max="2000"
                step="50"
                value={chunkSize}
                onChange={(e) => patchDraft({ chunk_size: Number(e.target.value) })}
                className="range-input"
              />
              <span className="text-muted" style={{ fontSize: '11.5px' }}>
                Recommended: 500 characters
              </span>
            </div>

            <div className="form-group">
              <div className="form-label">
                <span>Chunk Overlap (characters)</span>
                <span className="mono" style={{ color: 'var(--accent-cyan)' }}>
                  {chunkOverlap} chars
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="300"
                step="10"
                value={chunkOverlap}
                onChange={(e) => patchDraft({ chunk_overlap: Number(e.target.value) })}
                className="range-input"
              />
              <span className="text-muted" style={{ fontSize: '11.5px' }}>
                Preserves context across chunk boundaries
              </span>
            </div>

            <div className="form-group">
              <div className="form-label">
                <span>Top-K Chunks Retrieved</span>
                <span className="mono" style={{ color: 'var(--accent-cyan)' }}>
                  {topK}
                </span>
              </div>
              <input
                type="range"
                min="1"
                max="10"
                value={topK}
                onChange={(e) => patchDraft({ top_k: Number(e.target.value) })}
                className="range-input"
              />
              <span className="text-muted" style={{ fontSize: '11.5px' }}>
                Number of nearest neighbor chunks
              </span>
            </div>

            <div className="form-group">
              <div className="form-label">
                <span>Similarity Threshold</span>
                <span className="mono" style={{ color: 'var(--accent-cyan)' }}>
                  {Math.round(threshold * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="0.8"
                step="0.05"
                value={threshold}
                onChange={(e) => patchDraft({ similarity_threshold: Number(e.target.value) })}
                className="range-input"
              />
              <span className="text-muted" style={{ fontSize: '11.5px' }}>
                Minimum similarity to prevent hallucination
              </span>
            </div>
          </div>
        </section>

        {/* Submit Bar */}
        {saveError && (
          <div className="alert alert-error">
            <div className="flex items-center gap-2">
              <AlertCircle size={14} />
              <span>{saveError}</span>
            </div>
          </div>
        )}

        <div className="settings-footer">
          {savedSuccess ? (
            <div className="badge badge-ok" style={{ padding: '6px 12px', fontSize: '12px' }}>
              <CheckCircle2 size={14} />
              <span>Settings saved successfully!</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-secondary" style={{ fontSize: '12px' }}>
              <Info size={14} />
              <span>Keys are saved securely on backend</span>
            </div>
          )}

          <button type="submit" disabled={saving} className="btn btn-primary">
            <Save size={15} />
            <span>{saving ? 'Saving...' : 'Save Configuration'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

export default SettingsView;
