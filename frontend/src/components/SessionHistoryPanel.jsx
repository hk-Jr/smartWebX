import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Database,
  Download,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { api } from '../services/api.js';
import {
  PHASE_META,
  STREAM_PHASES,
  getPhaseMeta,
} from '../constants/streamPhases.js';

function formatShortTime(value) {
  if (!value) return '—';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return String(value);
  return dt.toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDateTime(value) {
  if (!value) return '—';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return String(value);
  return dt.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function exportLogsViaBlob(logs, selectedSessionId, phaseFilter) {
  const payload = {
    exportedAt: new Date().toISOString(),
    sessionId: selectedSessionId || null,
    phaseFilter: phaseFilter || 'ALL',
    count: logs.length,
    logs,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `smartxweb-telemetry-${selectedSessionId ? selectedSessionId.slice(0, 8) : 'all'}-${Date.now()}.json`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function SessionHistoryPanel({
  sessions = [],
  selectedSessionId = null,
  activeSessionId = null,
  onSelectSession,
  onDeleteSession,
  historyLogs = [],
  phaseFilter = 'ALL',
  onPhaseFilterChange,
  onExportJson,
  onClearHistory,
  liveEvents,
  onRefreshLiveData,
  onLiveDataUpdated,
  liveDataVersion = 0,
  loading = false,
  loadingHistory = false,
}) {
  const [rightTab, setRightTab] = useState('logs'); // 'logs' | 'records'
  const [fallbackEvents, setFallbackEvents] = useState([]);
  const [refreshingRecords, setRefreshingRecords] = useState(false);

  const notifyRefresh = onRefreshLiveData || onLiveDataUpdated;

  const resolvedEvents = useMemo(
    () => (Array.isArray(liveEvents) ? liveEvents : fallbackEvents),
    [liveEvents, fallbackEvents]
  );

  const loadFallbackEvents = useCallback(async () => {
    const events = await api.getLiveEvents({ limit: 50 }).catch(() => null);
    if (Array.isArray(events)) {
      setFallbackEvents(events);
    }
  }, []);

  useEffect(() => {
    if (Array.isArray(liveEvents)) return undefined;
    let cancelled = false;
    api
      .getLiveEvents({ limit: 50 })
      .then((data) => {
        if (!cancelled && Array.isArray(data)) {
          setFallbackEvents(data);
        }
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [liveEvents, liveDataVersion]);

  const handleRefreshRecords = async () => {
    setRefreshingRecords(true);
    try {
      if (notifyRefresh) {
        await notifyRefresh();
      }
      if (!Array.isArray(liveEvents)) {
        await loadFallbackEvents();
      }
    } finally {
      setRefreshingRecords(false);
    }
  };

  const visibleLogs = useMemo(() => {
    const list = Array.isArray(historyLogs) ? historyLogs : [];
    if (!phaseFilter || phaseFilter === 'ALL') return list;
    return list.filter(
      (item) => (item?.dominantPhase || item?.phase) === phaseFilter
    );
  }, [historyLogs, phaseFilter]);

  const handleExportClick = () => {
    if (onExportJson) {
      onExportJson();
      return;
    }
    exportLogsViaBlob(visibleLogs, selectedSessionId, phaseFilter);
  };

  const isLoadingLogs = loading || loadingHistory;

  return (
    <section className="card telemetry-span-full">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <Database size={17} style={{ color: 'var(--accent-cyan)' }} />
            <span>MongoDB Sessions &amp; Persisted Telemetry History</span>
          </h2>
          <p className="card-subtitle">
            Inspect historical WebSocket sessions, filter phase logs, export
            JSON, and browse live DB records
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="badge badge-neutral">
            {sessions.length} Sessions
          </span>
          <span className="badge badge-info">
            {resolvedEvents.length} Live Records
          </span>
        </div>
      </div>

      <div className="history-grid">
        {/* Left Column: Clickable & Keyboard-Accessible MongoDB Sessions List */}
        <div>
          <div
            className="flex items-center justify-between gap-2 mb-3"
            style={{
              fontSize: '11.5px',
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              color: 'var(--text-muted)',
            }}
          >
            <span>Persisted Sessions ({sessions.length})</span>
            {selectedSessionId && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => onSelectSession?.(null)}
              >
                Show All Logs
              </button>
            )}
          </div>

          {sessions.length === 0 ? (
            <div
              className="empty-state"
              style={{
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-input)',
              }}
            >
              <Clock size={18} />
              <span>
                No MongoDB sessions yet. Start a WebSocket telemetry stream to
                record a session.
              </span>
            </div>
          ) : (
            <div className="session-list" role="list" aria-label="Telemetry sessions">
              {sessions.map((session) => {
                const sid = session.sessionId || session._id || session.id;
                const isSelected = selectedSessionId === sid;
                const isActive =
                  activeSessionId === sid || session.status === 'active';
                const phaseMeta = session.dominantPhase
                  ? getPhaseMeta(session.dominantPhase)
                  : null;
                const label = session.label || 'Live Telemetry Session';
                const frames = Number(session.totalFramesAnalyzed ?? 0);
                const avgConf = Math.round(
                  Number(session.avgConfidence ?? 0) * 100
                );

                return (
                  <div
                    key={sid}
                    role="listitem"
                    className={`session-item ${isSelected ? 'active' : ''}`}
                    style={{ padding: 0 }}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectSession?.(sid)}
                      aria-pressed={isSelected}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        textAlign: 'left',
                        background: 'transparent',
                        border: 'none',
                        color: 'inherit',
                        padding: '11px 12px',
                        cursor: 'pointer',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span
                          className="truncate"
                          style={{ fontWeight: 600, fontSize: '13px' }}
                        >
                          {label}
                        </span>
                        <span
                          className={`badge ${
                            isActive ? 'badge-ok' : 'badge-neutral'
                          }`}
                        >
                          {isActive ? 'ACTIVE' : 'ENDED'}
                        </span>
                      </div>

                      <div
                        className="flex items-center justify-between gap-2 flex-wrap"
                        style={{
                          fontSize: '11.5px',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <div className="flex items-center gap-2">
                          {phaseMeta && (
                            <span
                              style={{
                                color: phaseMeta.color,
                                fontWeight: 600,
                              }}
                            >
                              {phaseMeta.label}
                            </span>
                          )}
                          <span className="mono">
                            {frames.toLocaleString()} frames · {avgConf}%
                          </span>
                        </div>
                        <span style={{ color: 'var(--text-muted)' }}>
                          {formatDateTime(session.startedAt || session.createdAt)}
                        </span>
                      </div>
                    </button>

                    <button
                      type="button"
                      className="session-delete-btn"
                      style={{ marginRight: '8px' }}
                      onClick={() => onDeleteSession?.(sid)}
                      aria-label={`Delete session ${label}`}
                      title="Delete session and cascade stream logs"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Column: Filterable & JSON-Exportable Sticky-Header Log Table + Live DB Records */}
        <div>
          <div className="history-toolbar">
            <div className="pill-tabs" role="tablist" aria-label="History view tabs">
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'logs'}
                className={`pill-tab ${rightTab === 'logs' ? 'active' : ''}`}
                onClick={() => setRightTab('logs')}
              >
                Telemetry Logs ({visibleLogs.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'records'}
                className={`pill-tab ${rightTab === 'records' ? 'active' : ''}`}
                onClick={() => setRightTab('records')}
              >
                Live DB Records ({resolvedEvents.length})
              </button>
            </div>

            {rightTab === 'logs' ? (
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  className="select"
                  aria-label="Filter telemetry logs by phase"
                  value={phaseFilter}
                  onChange={(e) => onPhaseFilterChange?.(e.target.value)}
                  style={{
                    width: 'auto',
                    minWidth: '150px',
                    padding: '6px 10px',
                    fontSize: '12px',
                  }}
                >
                  <option value="ALL">All Phases</option>
                  {STREAM_PHASES.map((phase) => (
                    <option key={phase} value={phase}>
                      {PHASE_META[phase].label}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleExportClick}
                  disabled={visibleLogs.length === 0}
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Export JSON</span>
                </button>

                {onClearHistory && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={onClearHistory}
                    disabled={visibleLogs.length === 0}
                    title="Clear telemetry logs"
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>Clear</span>
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleRefreshRecords}
                disabled={refreshingRecords}
              >
                <RefreshCw
                  size={13}
                  className={refreshingRecords ? 'spin' : ''}
                  aria-hidden="true"
                />
                <span>Refresh Records</span>
              </button>
            )}
          </div>

          {rightTab === 'logs' ? (
            <div className="table-scroll">
              {isLoadingLogs && visibleLogs.length === 0 ? (
                <div className="empty-state">
                  <span className="spinner" />
                  <span>Loading telemetry logs…</span>
                </div>
              ) : visibleLogs.length === 0 ? (
                <div className="empty-state">
                  <span>
                    No telemetry logs match the current session/phase filter.
                  </span>
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Phase</th>
                      <th>Confidence</th>
                      <th>AI / GW</th>
                      <th>Velocity</th>
                      <th>Surging / Narrative</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleLogs.map((log, idx) => {
                      const rowKey =
                        log.logId ||
                        log._id ||
                        log.id ||
                        `${log.timestamp || 'row'}-${idx}`;
                      const phase =
                        log.dominantPhase || log.phase || 'STEADY_PHASE';
                      const meta = getPhaseMeta(phase);
                      const confPct = Math.round(
                        Number(log.confidence ?? 0) * 100
                      );
                      const aiMs = Number(
                        log.aiInferenceMs ?? log.ai_inference_ms ?? 0
                      );
                      const gwMs = Number(
                        log.gatewayLatencyMs ?? log.gateway_latency_ms ?? 0
                      );
                      const velocity = Number(
                        log.totalVelocity ?? log.total_velocity ?? 0
                      );
                      const surging = Array.isArray(log.surgingCategories)
                        ? log.surgingCategories
                        : [];

                      return (
                        <tr key={rowKey}>
                          <td
                            className="mono"
                            style={{
                              whiteSpace: 'nowrap',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {formatShortTime(log.timestamp)}
                          </td>
                          <td>
                            <span
                              className="badge"
                              style={{
                                color: meta.color,
                                backgroundColor: meta.bg,
                                borderColor: meta.border,
                              }}
                            >
                              {meta.label}
                            </span>
                          </td>
                          <td className="mono" style={{ fontWeight: 600 }}>
                            {confPct}%
                          </td>
                          <td
                            className="mono"
                            style={{
                              whiteSpace: 'nowrap',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {aiMs.toFixed(1)} / {gwMs.toFixed(1)} ms
                          </td>
                          <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                            {velocity.toFixed(1)}/s
                          </td>
                          <td style={{ maxWidth: '280px' }}>
                            {surging.length > 0 ? (
                              <div className="truncate" title={surging.join(', ')}>
                                <span style={{ color: '#fbbf24' }}>
                                  {surging.slice(0, 2).join(', ')}
                                </span>
                                {log.narrative ? ` · ${log.narrative}` : ''}
                              </div>
                            ) : (
                              <div
                                className="truncate"
                                title={log.narrative || '—'}
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                {log.narrative || '—'}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          ) : (
            <div className="table-scroll">
              {resolvedEvents.length === 0 ? (
                <div className="empty-state">
                  <span>
                    No live MongoDB records yet. Push a record or connect a
                    URL/file feed in the Live Data Ingestion card.
                  </span>
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Source</th>
                      <th>Entity</th>
                      <th>Value</th>
                      <th>Summary</th>
                      <th>Vector</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resolvedEvents.map((ev, idx) => {
                      const eid = ev.id || ev._id || `ev-${idx}`;
                      return (
                        <tr key={eid}>
                          <td
                            className="mono"
                            style={{
                              whiteSpace: 'nowrap',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            {formatShortTime(
                              ev.event_timestamp || ev.createdAt
                            )}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {ev.source_name || '—'}
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>
                              {ev.entity || '—'}
                            </div>
                            <div
                              style={{
                                fontSize: '11px',
                                color: 'var(--text-muted)',
                              }}
                            >
                              {ev.event_type || 'event'}
                            </div>
                          </td>
                          <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                            {ev.metric_value !== null &&
                            ev.metric_value !== undefined
                              ? `${ev.metric_value}${ev.unit ? ` ${ev.unit}` : ''}`
                              : '—'}
                          </td>
                          <td style={{ maxWidth: '240px' }}>
                            <div
                              className="truncate"
                              title={ev.summary_text || ''}
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {ev.summary_text || '—'}
                            </div>
                          </td>
                          <td>
                            {ev.indexed_in_vector ? (
                              <span className="badge badge-ok">Indexed</span>
                            ) : (
                              <span className="badge badge-neutral">
                                MongoDB
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export default SessionHistoryPanel;
