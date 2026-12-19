import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Globe,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Square,
  Trash2,
  Zap,
} from 'lucide-react';
import { api } from '../services/api.js';
import {
  PRODUCT_CATEGORIES,
  getPhaseMeta,
} from '../constants/streamPhases.js';

const LIVE_INGEST_PRESETS = [
  {
    label: 'Order Batch',
    data: {
      source_name: 'Orders Live DB',
      event_type: 'order',
      entity: 'Laptops & Workstations',
      metric_value: '245',
      unit: 'orders/min',
      summary_text:
        'Enterprise workstation order batch: 245 orders/min recorded in live order database.',
    },
  },
  {
    label: 'Price & Stock',
    data: {
      source_name: 'Dealer Live DB',
      event_type: 'price_update',
      entity: 'Creta SX(O) Diesel AT',
      metric_value: '19.99',
      unit: 'Lakh INR',
      summary_text:
        'Live dealer database update: Hyundai Creta SX(O) Diesel AT ex-showroom price 19.99 Lakh INR, 4 units ready.',
    },
  },
  {
    label: 'GPU Telemetry',
    data: {
      source_name: 'System Monitor DB',
      event_type: 'telemetry',
      entity: 'RTX 5050 GPU',
      metric_value: '5118',
      unit: 'MiB VRAM',
      summary_text:
        'GPU inference node active: llama3.1:8b loaded at 100% GPU offload (5118 MiB / 8151 MiB VRAM).',
    },
  },
];

const QA_PRESETS = [
  'Summarize the latest records in the live database.',
  'What updates were recorded from active sources?',
  'What is the current live stream status and volume?',
];

export function StreamFeedCard({
  canvasRef,
  isStreaming = false,
  isStarting = false,
  isInFlight = false,
  error = null,
  activeSessionId = null,
  prediction = null,
  metrics = {},
  speed = 1.0,
  setSpeed,
  autoCyclePhases = false,
  setAutoCyclePhases,
  startStream,
  onStartStream,
  stopStream,
  onStopStream,
  triggerSpike,
  onTriggerSpike,
  resetStream,
  onResetStream,
  clearError,
  onClearError,
  liveSources,
  onRefreshLiveData,
  onLiveDataUpdated,
}) {
  const [sessionLabel, setSessionLabel] = useState('Live Telemetry Session');
  const [spikeCategory, setSpikeCategory] = useState('AUTO_PAIR');
  const [actionLoading, setActionLoading] = useState(false);
  const [localError, setLocalError] = useState(null);

  // Live data ingestion state
  const [ingestTab, setIngestTab] = useState('manual'); // 'manual' | 'connector'
  const [ingestForm, setIngestForm] = useState({
    source_name: 'Live Push Feed',
    event_type: 'order',
    entity: '',
    metric_value: '',
    unit: '',
    summary_text: '',
  });
  const [ingestLoading, setIngestLoading] = useState(false);
  const [ingestFeedback, setIngestFeedback] = useState(null);

  const [sourceForm, setSourceForm] = useState({
    name: '',
    source_type: 'api_poll',
    endpoint_or_path: '',
    poll_interval_sec: 15,
  });
  const [sourceLoading, setSourceLoading] = useState(false);
  const [fallbackSources, setFallbackSources] = useState([]);

  // Live Stream Grounded Q&A state
  const [qaQuery, setQaQuery] = useState('');
  const [qaProvider, setQaProvider] = useState('auto');
  const [qaLoading, setQaLoading] = useState(false);
  const [qaError, setQaError] = useState(null);
  const [qaResponse, setQaResponse] = useState(null);
  const [qaCopied, setQaCopied] = useState(false);
  const [expandedCiteIdx, setExpandedCiteIdx] = useState(null);

  const spikeRotationRef = useRef(0);

  const handleStart = onStartStream || startStream;
  const handleStop = onStopStream || stopStream;
  const handleTriggerSpikeFn = onTriggerSpike || triggerSpike;
  const handleResetFn = onResetStream || resetStream;
  const handleClearError = onClearError || clearError;
  const notifyLiveDataChanged = onRefreshLiveData || onLiveDataUpdated;

  const resolvedSources = useMemo(
    () => (Array.isArray(liveSources) ? liveSources : fallbackSources),
    [liveSources, fallbackSources]
  );

  const refreshSources = useCallback(async () => {
    if (notifyLiveDataChanged) {
      await notifyLiveDataChanged();
    }
    if (!Array.isArray(liveSources)) {
      const data = await api.getLiveSources().catch(() => null);
      if (Array.isArray(data)) {
        setFallbackSources(data);
      }
    }
  }, [liveSources, notifyLiveDataChanged]);

  useEffect(() => {
    if (Array.isArray(liveSources)) return undefined;
    let cancelled = false;
    api
      .getLiveSources()
      .then((data) => {
        if (!cancelled && Array.isArray(data)) {
          setFallbackSources(data);
        }
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [liveSources]);

  const handleStartClick = async () => {
    if (!handleStart || isStarting || isStreaming) return;
    setLocalError(null);
    await handleStart(sessionLabel);
  };

  const handleStopClick = async () => {
    if (!handleStop) return;
    setLocalError(null);
    await handleStop();
  };

  const handleSpikeClick = async () => {
    if (!handleTriggerSpikeFn || actionLoading) return;
    setActionLoading(true);
    setLocalError(null);
    try {
      let targets;
      if (spikeCategory === 'AUTO_PAIR') {
        const idx = spikeRotationRef.current;
        spikeRotationRef.current += 1;
        targets = [
          PRODUCT_CATEGORIES[idx % PRODUCT_CATEGORIES.length],
          PRODUCT_CATEGORIES[(idx + 3) % PRODUCT_CATEGORIES.length],
        ];
      } else {
        targets = [spikeCategory];
      }
      await handleTriggerSpikeFn(targets);
    } catch (err) {
      setLocalError(err?.message || 'Failed to trigger category spike.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleResetClick = async () => {
    if (!handleResetFn || actionLoading) return;
    setActionLoading(true);
    setLocalError(null);
    try {
      await handleResetFn(false);
      setQaResponse(null);
      setQaError(null);
      await refreshSources();
    } catch (err) {
      setLocalError(err?.message || 'Failed to reset telemetry stream.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleIngestEvent = async (e) => {
    e.preventDefault();
    if (!ingestForm.entity.trim() || ingestLoading) return;
    setIngestLoading(true);
    setIngestFeedback(null);
    try {
      const eventPayload = {
        event_type: ingestForm.event_type.trim() || 'event',
        entity: ingestForm.entity.trim(),
        metric_value:
          ingestForm.metric_value !== ''
            ? Number(ingestForm.metric_value)
            : null,
        unit: ingestForm.unit.trim() || null,
        summary_text: ingestForm.summary_text.trim() || null,
      };
      const res = await api.ingestLiveEvents({
        source_name: ingestForm.source_name.trim() || 'Live Push Feed',
        events: [eventPayload],
        index_vectors: true,
      });
      setIngestFeedback({
        type: 'success',
        text: `Saved ${res?.ingested_count ?? 1} record(s) to MongoDB and indexed into ChromaDB.`,
      });
      setIngestForm((prev) => ({
        ...prev,
        entity: '',
        metric_value: '',
        unit: '',
        summary_text: '',
      }));
      await refreshSources();
    } catch (err) {
      setIngestFeedback({
        type: 'error',
        text: err?.message || 'Failed to ingest live record.',
      });
    } finally {
      setIngestLoading(false);
    }
  };

  const handleCreateSource = async (e) => {
    e.preventDefault();
    if (
      !sourceForm.name.trim() ||
      !sourceForm.endpoint_or_path.trim() ||
      sourceLoading
    ) {
      return;
    }
    setSourceLoading(true);
    setIngestFeedback(null);
    try {
      const created = await api.createLiveSource({
        name: sourceForm.name.trim(),
        source_type: sourceForm.source_type,
        endpoint_or_path: sourceForm.endpoint_or_path.trim(),
        poll_interval_sec: Math.max(
          5,
          Math.min(3600, Number(sourceForm.poll_interval_sec) || 15)
        ),
        is_active: true,
      });
      setSourceForm({
        name: '',
        source_type: 'api_poll',
        endpoint_or_path: '',
        poll_interval_sec: 15,
      });
      setIngestFeedback({
        type: created?.last_error ? 'error' : 'success',
        text: created?.last_error
          ? `Connector saved with sync warning: ${created.last_error}`
          : `Connected "${created?.name || 'Source'}" (${created?.event_count ?? 0} events synced).`,
      });
      await refreshSources();
    } catch (err) {
      setIngestFeedback({
        type: 'error',
        text: err?.message || 'Failed to connect URL/File source.',
      });
    } finally {
      setSourceLoading(false);
    }
  };

  const handleSyncSource = async (sourceId) => {
    setIngestFeedback(null);
    try {
      const res = await api.syncLiveSource(sourceId);
      setIngestFeedback({
        type: 'success',
        text: `Synced ${res?.ingested_count ?? 0} new record(s) (${res?.skipped_duplicates ?? 0} duplicates skipped).`,
      });
      await refreshSources();
    } catch (err) {
      setIngestFeedback({
        type: 'error',
        text: err?.message || 'Source sync failed.',
      });
      await refreshSources();
    }
  };

  const handleToggleSource = async (src) => {
    const sid = src?.id || src?._id;
    if (!sid) return;
    try {
      await api.toggleLiveSource(sid, !src.is_active);
      await refreshSources();
    } catch (err) {
      setIngestFeedback({
        type: 'error',
        text: err?.message || 'Failed to toggle source status.',
      });
    }
  };

  const handleDeleteSource = async (sourceId) => {
    try {
      await api.deleteLiveSource(sourceId);
      await refreshSources();
    } catch (err) {
      setIngestFeedback({
        type: 'error',
        text: err?.message || 'Failed to delete source.',
      });
    }
  };

  const handleAskStreamQa = async (queryText) => {
    const question = (queryText ?? qaQuery).trim();
    if (!question || qaLoading) return;
    setQaLoading(true);
    setQaError(null);
    setExpandedCiteIdx(null);
    const started = performance.now();

    try {
      const result = await api.askStreamQuestion(question, qaProvider);
      const elapsed = Math.round(performance.now() - started);
      setQaResponse({
        question,
        answer:
          result?.answer || result?.response || 'No grounded answer returned.',
        latency: result?.latency_ms ?? elapsed,
        model: result?.model_used || result?.model || 'Live RAG Engine',
        citations: Array.isArray(result?.citations) ? result.citations : [],
      });
    } catch (err) {
      setQaError(
        err?.message || 'Unable to query live stream knowledge base right now.'
      );
    } finally {
      setQaLoading(false);
    }
  };

  const handleCopyQa = async () => {
    if (!qaResponse?.answer) return;
    try {
      await navigator.clipboard.writeText(qaResponse.answer);
      setQaCopied(true);
      setTimeout(() => setQaCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts
    }
  };

  const activePhaseMeta = prediction?.dominantPhase
    ? getPhaseMeta(prediction.dominantPhase)
    : null;

  const aiInferenceMs = Number(metrics?.aiInferenceMs ?? 0);
  const gatewayLatencyMs = Number(metrics?.gatewayLatencyMs ?? 0);
  const wsRttMs = Number(metrics?.wsRttMs ?? 0);
  const framesAnalyzed = Number(metrics?.framesAnalyzed ?? 0);
  const skippedTicks = Number(metrics?.skippedTicks ?? 0);
  const effectiveHz = Number(metrics?.effectiveHz ?? 0);
  const totalOrders = Number(
    metrics?.totalOrders ?? prediction?.totalOrders ?? 0
  );
  const totalVelocity = Number(
    metrics?.totalVelocity ?? prediction?.totalVelocity ?? 0
  );
  const activeError = error || localError;

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <Radio size={17} style={{ color: 'var(--accent-cyan)' }} />
            <span>Live Telemetry Stream &amp; Data Feed</span>
          </h2>
          <p className="card-subtitle">
            {activeSessionId
              ? `Active session ${activeSessionId.slice(0, 8)}… · Binary WS 200ms lock`
              : 'Binary WebSocket telemetry · MongoDB + ChromaDB live ingestion'}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {isStreaming ? (
            <span className="badge badge-ok">
              <span className="pulse-dot" aria-hidden="true" />
              Streaming
            </span>
          ) : isStarting ? (
            <span className="badge badge-warn">Connecting…</span>
          ) : (
            <span className="badge badge-neutral">Standby</span>
          )}
        </div>
      </div>

      {activeError && (
        <div className="alert alert-error mb-3" role="alert">
          <div className="flex items-center gap-2">
            <AlertCircle size={15} style={{ flexShrink: 0 }} />
            <span>{activeError}</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setLocalError(null);
              handleClearError?.();
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Stream Controls Bar */}
      <div className="stream-controls">
        <input
          type="text"
          className="input"
          aria-label="Telemetry session label"
          placeholder="Session label (e.g. Peak Retail Run)"
          value={sessionLabel}
          onChange={(e) => setSessionLabel(e.target.value)}
          disabled={isStreaming || isStarting}
          style={{ flex: '1 1 170px', minWidth: '140px' }}
        />

        <select
          className="select"
          aria-label="Stream simulation speed"
          value={String(speed)}
          onChange={(e) => setSpeed?.(Number(e.target.value))}
          style={{ width: 'auto', minWidth: '100px' }}
        >
          <option value="0.5">0.5x Speed</option>
          <option value="1">1.0x Speed</option>
          <option value="2">2.0x Speed</option>
          <option value="5">5.0x Speed</option>
        </select>

        <button
          type="button"
          className={`btn btn-sm ${autoCyclePhases ? 'btn-primary' : 'btn-secondary'}`}
          aria-pressed={autoCyclePhases}
          onClick={() => setAutoCyclePhases?.(!autoCyclePhases)}
          title="Automatically cycle across operational phases"
        >
          Auto-Cycle: {autoCyclePhases ? 'On' : 'Off'}
        </button>

        {!isStreaming ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={isStarting}
            onClick={handleStartClick}
          >
            <Play size={14} aria-hidden="true" />
            <span>{isStarting ? 'Starting…' : 'Start WS Stream'}</span>
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleStopClick}
          >
            <Square size={14} aria-hidden="true" />
            <span>Stop WS Stream</span>
          </button>
        )}

        <select
          className="select"
          aria-label="Spike target categories"
          value={spikeCategory}
          onChange={(e) => setSpikeCategory(e.target.value)}
          style={{ width: 'auto', maxWidth: '165px' }}
        >
          <option value="AUTO_PAIR">Spike: Auto Pair</option>
          {PRODUCT_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="btn btn-warning"
          disabled={isStarting || actionLoading}
          onClick={handleSpikeClick}
        >
          <Zap size={14} aria-hidden="true" />
          <span>Trigger Spike</span>
        </button>

        <button
          type="button"
          className="btn btn-secondary"
          disabled={isStarting || actionLoading}
          onClick={handleResetClick}
        >
          <RotateCcw size={14} aria-hidden="true" />
          <span>Reset</span>
        </button>
      </div>

      {/* Native DPR-Aware Canvas + HUD Overlay */}
      <div className="telemetry-canvas-wrap">
        <canvas
          ref={canvasRef}
          className="telemetry-canvas"
          aria-label="Real-time 10-category velocity telemetry chart"
        />

        <div className="canvas-hud-top">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`hud-badge ${isStreaming ? 'locked' : 'idle'}`}>
              {isStreaming ? 'STREAM LOCKED' : 'STANDBY'}
            </span>
            {isInFlight && (
              <span className="hud-badge inflight">IN-FLIGHT</span>
            )}
            {activePhaseMeta && (
              <span
                className="hud-badge"
                style={{
                  color: activePhaseMeta.color,
                  borderColor: activePhaseMeta.border,
                  backgroundColor: activePhaseMeta.bg,
                }}
              >
                {activePhaseMeta.label} ·{' '}
                {Math.round(Number(prediction?.confidence ?? 0) * 100)}%
              </span>
            )}
          </div>

          <span className="hud-badge rate">
            {effectiveHz.toFixed(1)} req/s
          </span>
        </div>

        <div className="canvas-hud-bottom">
          <span className="hud-badge">
            {Math.round(totalVelocity).toLocaleString()} u/s ·{' '}
            {totalOrders.toLocaleString()} orders
          </span>
        </div>
      </div>

      {/* 4-Metric Strip */}
      <div className="metric-strip">
        <div className="metric-tile">
          <div className="metric-label">AI Latency</div>
          <div className="metric-value">{aiInferenceMs.toFixed(1)} ms</div>
          <div className="metric-sub">
            Gateway {gatewayLatencyMs.toFixed(1)} ms
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">WebSocket RTT</div>
          <div className="metric-value">{wsRttMs.toFixed(1)} ms</div>
          <div className="metric-sub">{effectiveHz.toFixed(1)} req/s</div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">Frames Analyzed</div>
          <div className="metric-value">{framesAnalyzed.toLocaleString()}</div>
          <div className="metric-sub">{totalOrders.toLocaleString()} orders</div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">Lock Skips</div>
          <div className="metric-value">{skippedTicks.toLocaleString()}</div>
          <div className="metric-sub">200ms in-flight guard</div>
        </div>
      </div>

      {/* Compact Tabbed Live Data Ingestion & Stream Grounded Q&A */}
      <div className="live-subpanels">
        <div>
          <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
            <div>
              <div
                className="font-display"
                style={{ fontSize: '13.5px', fontWeight: 700 }}
              >
                Live Data Ingestion
              </div>
              <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                Push records to MongoDB &amp; ChromaDB or connect REST / file feeds
              </div>
            </div>

            <div className="pill-tabs" role="tablist" aria-label="Live data ingestion mode">
              <button
                type="button"
                role="tab"
                aria-selected={ingestTab === 'manual'}
                className={`pill-tab ${ingestTab === 'manual' ? 'active' : ''}`}
                onClick={() => setIngestTab('manual')}
              >
                Push Record
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={ingestTab === 'connector'}
                className={`pill-tab ${ingestTab === 'connector' ? 'active' : ''}`}
                onClick={() => setIngestTab('connector')}
              >
                URL / File Connector ({resolvedSources.length})
              </button>
            </div>
          </div>

          {ingestFeedback && (
            <div
              className={`alert ${
                ingestFeedback.type === 'error'
                  ? 'alert-error'
                  : 'alert-success'
              } mb-3`}
            >
              <div className="flex items-center gap-2">
                {ingestFeedback.type === 'error' ? (
                  <AlertCircle size={15} style={{ flexShrink: 0 }} />
                ) : (
                  <CheckCircle2 size={15} style={{ flexShrink: 0 }} />
                )}
                <span>{ingestFeedback.text}</span>
              </div>
            </div>
          )}

          {ingestTab === 'manual' ? (
            <div className="flex-col gap-3">
              <div className="preset-row">
                {LIVE_INGEST_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className="preset-pill"
                    onClick={() => setIngestForm(preset.data)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <form onSubmit={handleIngestEvent} className="flex-col gap-2">
                <div className="form-grid">
                  <div className="form-group">
                    <label className="form-label" htmlFor="ingest-source-name">
                      Source
                    </label>
                    <input
                      id="ingest-source-name"
                      type="text"
                      className="input"
                      value={ingestForm.source_name}
                      onChange={(e) =>
                        setIngestForm((prev) => ({
                          ...prev,
                          source_name: e.target.value,
                        }))
                      }
                      placeholder="Live Push Feed"
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="ingest-event-type">
                      Event Type
                    </label>
                    <input
                      id="ingest-event-type"
                      type="text"
                      className="input"
                      value={ingestForm.event_type}
                      onChange={(e) =>
                        setIngestForm((prev) => ({
                          ...prev,
                          event_type: e.target.value,
                        }))
                      }
                      placeholder="order / price_update"
                    />
                  </div>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1.5fr 1fr 0.9fr',
                    gap: '10px',
                  }}
                >
                  <div className="form-group">
                    <label className="form-label" htmlFor="ingest-entity">
                      Entity *
                    </label>
                    <input
                      id="ingest-entity"
                      type="text"
                      required
                      className="input"
                      value={ingestForm.entity}
                      onChange={(e) =>
                        setIngestForm((prev) => ({
                          ...prev,
                          entity: e.target.value,
                        }))
                      }
                      placeholder="e.g. Creta SX(O)"
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="ingest-metric-val">
                      Value
                    </label>
                    <input
                      id="ingest-metric-val"
                      type="number"
                      step="any"
                      className="input"
                      value={ingestForm.metric_value}
                      onChange={(e) =>
                        setIngestForm((prev) => ({
                          ...prev,
                          metric_value: e.target.value,
                        }))
                      }
                      placeholder="19.99"
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="ingest-unit">
                      Unit
                    </label>
                    <input
                      id="ingest-unit"
                      type="text"
                      className="input"
                      value={ingestForm.unit}
                      onChange={(e) =>
                        setIngestForm((prev) => ({
                          ...prev,
                          unit: e.target.value,
                        }))
                      }
                      placeholder="INR / ms"
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="ingest-summary">
                    Summary
                  </label>
                  <textarea
                    id="ingest-summary"
                    rows={2}
                    className="textarea"
                    style={{ minHeight: '54px' }}
                    value={ingestForm.summary_text}
                    onChange={(e) =>
                      setIngestForm((prev) => ({
                        ...prev,
                        summary_text: e.target.value,
                      }))
                    }
                    placeholder="Optional summary indexed into ChromaDB..."
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={ingestLoading || !ingestForm.entity.trim()}
                  >
                    <Database size={13} aria-hidden="true" />
                    <span>
                      {ingestLoading
                        ? 'Saving…'
                        : 'Save to MongoDB & ChromaDB'}
                    </span>
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div className="flex-col gap-3">
              <form onSubmit={handleCreateSource} className="flex-col gap-2">
                <div className="form-grid">
                  <div className="form-group">
                    <label className="form-label" htmlFor="source-name">
                      Feed Name *
                    </label>
                    <input
                      id="source-name"
                      type="text"
                      required
                      className="input"
                      value={sourceForm.name}
                      onChange={(e) =>
                        setSourceForm((prev) => ({
                          ...prev,
                          name: e.target.value,
                        }))
                      }
                      placeholder="e.g. Inventory JSON Feed"
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="source-type">
                      Connector Type
                    </label>
                    <select
                      id="source-type"
                      className="select"
                      value={sourceForm.source_type}
                      onChange={(e) =>
                        setSourceForm((prev) => ({
                          ...prev,
                          source_type: e.target.value,
                        }))
                      }
                    >
                      <option value="api_poll">REST URL (JSON Poll)</option>
                      <option value="file_watch">Local File (JSON / CSV)</option>
                    </select>
                  </div>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '2fr 0.85fr',
                    gap: '10px',
                  }}
                >
                  <div className="form-group">
                    <label className="form-label" htmlFor="source-endpoint">
                      URL or File Path *
                    </label>
                    <input
                      id="source-endpoint"
                      type="text"
                      required
                      className="input"
                      value={sourceForm.endpoint_or_path}
                      onChange={(e) =>
                        setSourceForm((prev) => ({
                          ...prev,
                          endpoint_or_path: e.target.value,
                        }))
                      }
                      placeholder={
                        sourceForm.source_type === 'api_poll'
                          ? 'https://api.example.com/events.json'
                          : 'C:\\data\\live_feed.csv'
                      }
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label" htmlFor="source-interval">
                      Interval (s)
                    </label>
                    <input
                      id="source-interval"
                      type="number"
                      min={5}
                      max={3600}
                      className="input"
                      value={sourceForm.poll_interval_sec}
                      onChange={(e) =>
                        setSourceForm((prev) => ({
                          ...prev,
                          poll_interval_sec: Number(e.target.value),
                        }))
                      }
                    />
                  </div>
                </div>

                <div>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={
                      sourceLoading ||
                      !sourceForm.name.trim() ||
                      !sourceForm.endpoint_or_path.trim()
                    }
                  >
                    <Globe size={13} aria-hidden="true" />
                    <span>
                      {sourceLoading ? 'Connecting…' : 'Connect URL / File'}
                    </span>
                  </button>
                </div>
              </form>

              {resolvedSources.length > 0 && (
                <div className="connector-list">
                  {resolvedSources.map((src) => {
                    const sid = src.id || src._id;
                    const canSync =
                      src.source_type === 'api_poll' ||
                      src.source_type === 'file_watch';
                    return (
                      <div key={sid} className="connector-item">
                        <div className="flex-1" style={{ minWidth: 0 }}>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              style={{
                                fontWeight: 600,
                                fontSize: '12.5px',
                                color: 'var(--text-primary)',
                              }}
                            >
                              {src.name}
                            </span>
                            <span className="badge badge-neutral">
                              {src.source_type}
                            </span>
                          </div>
                          <div
                            className="truncate"
                            style={{
                              fontSize: '11px',
                              color: src.last_error
                                ? '#fda4af'
                                : 'var(--text-muted)',
                              marginTop: '2px',
                            }}
                            title={
                              src.last_error ||
                              src.endpoint_or_path ||
                              'Direct push'
                            }
                          >
                            {src.endpoint_or_path || 'Direct push'} ·{' '}
                            {src.event_count ?? 0} events
                            {src.last_error ? ` · ${src.last_error}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          {canSync && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => handleSyncSource(sid)}
                              title="Sync source now"
                              aria-label={`Sync ${src.name}`}
                            >
                              <RefreshCw size={12} />
                            </button>
                          )}
                          <button
                            type="button"
                            className={`btn btn-sm ${
                              src.is_active ? 'btn-success' : 'btn-secondary'
                            }`}
                            onClick={() => handleToggleSource(src)}
                          >
                            {src.is_active ? 'Active' : 'Paused'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => handleDeleteSource(sid)}
                            title="Delete source"
                            aria-label={`Delete ${src.name}`}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Live Stream Grounded Q&A */}
        <div className="qa-box">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Sparkles size={15} style={{ color: 'var(--accent-cyan)' }} />
              <span
                className="font-display"
                style={{ fontSize: '13.5px', fontWeight: 700 }}
              >
                Live Stream Grounded Q&amp;A
              </span>
            </div>

            <select
              className="select"
              aria-label="Live stream Q&A LLM provider"
              value={qaProvider}
              onChange={(e) => setQaProvider(e.target.value)}
              style={{ width: 'auto', padding: '5px 10px', fontSize: '12px' }}
            >
              <option value="auto">LLM: Auto</option>
              <option value="smart_local">Smart Local</option>
              <option value="ollama">Ollama (Local)</option>
              <option value="gemini">Google Gemini</option>
              <option value="openai">OpenAI</option>
            </select>
          </div>

          <div className="preset-row">
            {QA_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className="preset-pill"
                disabled={qaLoading}
                onClick={() => {
                  setQaQuery(preset);
                  handleAskStreamQa(preset);
                }}
              >
                <Search
                  size={11}
                  style={{ display: 'inline', marginRight: '5px' }}
                />
                {preset}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleAskStreamQa();
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              className="input flex-1"
              aria-label="Ask AI about live stream and MongoDB records"
              placeholder="Ask AI about live MongoDB records or stream phases..."
              value={qaQuery}
              onChange={(e) => setQaQuery(e.target.value)}
              disabled={qaLoading}
            />
            <button
              type="submit"
              className="btn btn-primary"
              disabled={qaLoading || !qaQuery.trim()}
            >
              {qaLoading ? (
                <span className="spinner" style={{ width: 14, height: 14 }} />
              ) : (
                <Send size={13} aria-hidden="true" />
              )}
              <span>{qaLoading ? 'Asking…' : 'Ask AI'}</span>
            </button>
          </form>

          {qaError && (
            <div className="alert alert-error" role="alert">
              <span>{qaError}</span>
            </div>
          )}

          {qaResponse && (
            <div className="qa-answer-card">
              <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                <div className="flex items-center gap-2">
                  <span className="badge badge-info">{qaResponse.model}</span>
                  <span
                    className="mono"
                    style={{ fontSize: '11px', color: 'var(--text-secondary)' }}
                  >
                    {qaResponse.latency} ms
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleCopyQa}
                  >
                    {qaCopied ? <Check size={12} /> : <Copy size={12} />}
                    <span>{qaCopied ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setQaResponse(null);
                      setExpandedCiteIdx(null);
                    }}
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div
                style={{
                  fontSize: '11.5px',
                  color: 'var(--text-secondary)',
                  marginBottom: '6px',
                  fontWeight: 600,
                }}
              >
                Q: {qaResponse.question}
              </div>

              <div style={{ color: 'var(--text-primary)' }}>
                {qaResponse.answer}
              </div>

              {qaResponse.citations.length > 0 && (
                <div
                  style={{
                    marginTop: '10px',
                    paddingTop: '8px',
                    borderTop: '1px solid var(--border-subtle)',
                  }}
                >
                  <div
                    style={{
                      fontSize: '10.5px',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                      color: 'var(--text-muted)',
                      marginBottom: '6px',
                    }}
                  >
                    Citations ({qaResponse.citations.length})
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {qaResponse.citations.map((cite, idx) => {
                      const label =
                        cite.document_name ||
                        cite.document_title ||
                        'live_stream';
                      const scorePct =
                        cite.similarity_score !== undefined
                          ? `${Math.round(cite.similarity_score * 100)}%`
                          : null;
                      const isOpen = expandedCiteIdx === idx;
                      return (
                        <button
                          key={`${cite.document_id || 'cite'}_${cite.chunk_index ?? idx}`}
                          type="button"
                          className="citation-chip"
                          onClick={() =>
                            setExpandedCiteIdx(isOpen ? null : idx)
                          }
                          title={cite.content_snippet}
                        >
                          <span>
                            {label} #{cite.chunk_index ?? idx}
                          </span>
                          {scorePct && (
                            <span className="mono" style={{ color: 'var(--accent-emerald)' }}>
                              {scorePct}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {expandedCiteIdx !== null &&
                    qaResponse.citations[expandedCiteIdx] && (
                      <div
                        className="code-block mt-2"
                        style={{ fontSize: '11.5px' }}
                      >
                        {qaResponse.citations[expandedCiteIdx].content_snippet}
                      </div>
                    )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export default StreamFeedCard;
