import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './services/api.js';
import { useLiveTelemetryStream } from './hooks/useLiveTelemetryStream.js';
import { HeaderBar } from './components/HeaderBar.jsx';
import { StreamFeedCard } from './components/StreamFeedCard.jsx';
import { PhaseDistributionCard } from './components/PhaseDistributionCard.jsx';
import { StreamTimelineCard } from './components/StreamTimelineCard.jsx';
import { SessionHistoryPanel } from './components/SessionHistoryPanel.jsx';
import { DashboardView } from './components/DashboardView.jsx';
import { DocumentsView } from './components/DocumentsView.jsx';
import { ChatView } from './components/ChatView.jsx';
import { SearchView } from './components/SearchView.jsx';
import { SettingsView } from './components/SettingsView.jsx';

const HEALTH_POLL_MS = 10000;

function formatTimeLabel(value) {
  const dt = new Date(value || Date.now());
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function mapLogToTimelinePoint(log) {
  const ts = log?.timestamp || log?.createdAt || new Date().toISOString();
  return {
    timestamp: ts,
    timeLabel: formatTimeLabel(ts),
    dominantPhase: log?.dominantPhase || log?.dominant_phase || 'STEADY_PHASE',
    confidence: Number(log?.confidence ?? 0),
    totalVelocity: Number(log?.totalVelocity ?? log?.total_velocity ?? 0),
    totalOrders: Number(log?.totalOrders ?? log?.total_orders ?? 0),
    aiInferenceMs: Number(log?.aiInferenceMs ?? log?.ai_inference_ms ?? 0),
    wsRttMs: Number(log?.wsRttMs ?? log?.gatewayLatencyMs ?? 0),
    probabilities: log?.probabilities || {},
    logId: log?.logId || log?._id || log?.id || null,
  };
}

function buildOptimisticLog(result) {
  const fallbackId = `opt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  return {
    _id: result?.logId || fallbackId,
    logId: result?.logId || null,
    sessionId: result?.sessionId || null,
    timestamp: result?.timestamp || new Date().toISOString(),
    dominantPhase: result?.dominantPhase || 'STEADY_PHASE',
    confidence: Number(result?.confidence ?? 0),
    probabilities: result?.probabilities || {},
    totalVelocity: Number(result?.totalVelocity ?? 0),
    totalOrders: Number(result?.totalOrders ?? 0),
    aiInferenceMs: Number(result?.aiInferenceMs ?? 0),
    gatewayLatencyMs: Number(result?.gatewayLatencyMs ?? 0),
    wsRttMs: Number(result?.wsRttMs ?? 0),
    narrative: result?.narrative || null,
    surgingCategories: Array.isArray(result?.surgingCategories)
      ? result.surgingCategories
      : [],
    dormantCategories: Array.isArray(result?.dormantCategories)
      ? result.dormantCategories
      : [],
    persisted: Boolean(result?.persisted),
  };
}

function createExportTimestamp() {
  return {
    iso: new Date().toISOString(),
    epochMs: Date.now(),
  };
}

export function App() {
  const [currentTab, setCurrentTab] = useState('telemetry');

  // Gateway & service health
  const [health, setHealth] = useState(null);
  const [healthError, setHealthError] = useState(null);

  // Knowledge base state (Dashboard, Documents, Chat, Search, Settings)
  const [stats, setStats] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [systemSettings, setSystemSettings] = useState(null);
  const [loadingKnowledge, setLoadingKnowledge] = useState(true);

  // Telemetry history & session inspection state
  const [sessions, setSessions] = useState([]);
  const [selectedSessionId, setSelectedSessionId] = useState(null);
  const [inspectedSession, setInspectedSession] = useState(null);
  const [inspectedTimeline, setInspectedTimeline] = useState([]);
  const [historyLogs, setHistoryLogs] = useState([]);
  const [historyDistribution, setHistoryDistribution] = useState(null);
  const [phaseFilter, setPhaseFilter] = useState('ALL');
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [liveDataVersion, setLiveDataVersion] = useState(0);

  const phaseFilterRef = useRef(phaseFilter);
  const selectedSessionRef = useRef(selectedSessionId);
  const wasStreamingRef = useRef(false);

  useEffect(() => {
    phaseFilterRef.current = phaseFilter;
  }, [phaseFilter]);

  useEffect(() => {
    selectedSessionRef.current = selectedSessionId;
  }, [selectedSessionId]);

  const loadKnowledgeData = useCallback(async () => {
    setLoadingKnowledge(true);
    try {
      const [statsRes, docsRes, settingsRes] = await Promise.all([
        api.getDashboardStats().catch(() => null),
        api.getDocuments().catch(() => []),
        api.getSettings().catch(() => null),
      ]);
      setStats(statsRes);
      setDocuments(Array.isArray(docsRes) ? docsRes : docsRes?.items || []);
      setSystemSettings(settingsRes);
    } finally {
      setLoadingKnowledge(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    const list = await api.getSessions(20).catch(() => null);
    if (Array.isArray(list)) {
      setSessions(list);
    }
  }, []);

  const loadHistoryLogs = useCallback(async (sessionId, phase) => {
    setLoadingHistory(true);
    try {
      const res = await api
        .getStreamHistory({
          sessionId: sessionId || undefined,
          phase,
          page: 1,
          limit: 25,
        })
        .catch(() => null);
      if (res) {
        const items = Array.isArray(res.items)
          ? res.items
          : Array.isArray(res)
            ? res
            : [];
        setHistoryLogs(items);
        if (res.distribution !== undefined) {
          setHistoryDistribution(res.distribution);
        }
      }
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  const handleResultRecorded = useCallback((result) => {
    if (!result) return;
    const activeFilter = phaseFilterRef.current;
    const activeSelected = selectedSessionRef.current;
    const matchesPhase =
      !activeFilter ||
      activeFilter === 'ALL' ||
      activeFilter === result.dominantPhase;
    const matchesSession =
      !activeSelected || activeSelected === result.sessionId;

    if (matchesPhase && matchesSession) {
      const optimisticLog = buildOptimisticLog(result);
      setHistoryLogs((prev) => [optimisticLog, ...prev].slice(0, 49));
    }

    if (result.sessionId && result.sessionStats) {
      setSessions((prev) =>
        prev.map((sess) => {
          const sid = sess.sessionId || sess._id || sess.id;
          if (sid !== result.sessionId) return sess;
          return {
            ...sess,
            totalFramesAnalyzed:
              result.sessionStats.totalFramesAnalyzed ?? sess.totalFramesAnalyzed,
            avgConfidence:
              result.sessionStats.avgConfidence ?? sess.avgConfidence,
            dominantPhase:
              result.sessionStats.dominantPhase ?? result.dominantPhase ?? sess.dominantPhase,
            totalOrders: result.totalOrders ?? sess.totalOrders,
            latestVelocity: result.totalVelocity ?? sess.latestVelocity,
          };
        })
      );
    }
  }, []);

  const stream = useLiveTelemetryStream({
    onResultRecorded: handleResultRecorded,
  });

  // Poll /api/health on mount and every 10000ms
  useEffect(() => {
    let cancelled = false;

    async function pollHealth() {
      try {
        const data = await api.checkHealth();
        if (!cancelled) {
          setHealth(data);
          setHealthError(null);
        }
      } catch (err) {
        if (cancelled) return;
        if (err?.payload?.services) {
          // 503 degraded payload still carries Express/MongoDB/AI partial statuses
          setHealth(err.payload);
          setHealthError(null);
        } else {
          setHealth(null);
          setHealthError(err?.message || 'Express gateway unreachable');
        }
      }
    }

    pollHealth();
    const timer = setInterval(pollHealth, HEALTH_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  // Load initial Knowledge data and recent MongoDB sessions on mount
  useEffect(() => {
    let cancelled = false;

    async function initDashboard() {
      const [statsRes, docsRes, settingsRes, sessionsRes] = await Promise.all([
        api.getDashboardStats().catch(() => null),
        api.getDocuments().catch(() => []),
        api.getSettings().catch(() => null),
        api.getSessions(20).catch(() => []),
      ]);
      if (cancelled) return;
      setStats(statsRes);
      setDocuments(Array.isArray(docsRes) ? docsRes : docsRes?.items || []);
      setSystemSettings(settingsRes);
      setSessions(Array.isArray(sessionsRes) ? sessionsRes : []);
      setLoadingKnowledge(false);
    }

    initDashboard();
    return () => {
      cancelled = true;
    };
  }, []);

  // Reload filtered stream history whenever selectedSessionId or phaseFilter changes
  useEffect(() => {
    let cancelled = false;

    async function fetchFilteredHistory() {
      setLoadingHistory(true);
      try {
        const res = await api
          .getStreamHistory({
            sessionId: selectedSessionId || undefined,
            phase: phaseFilter,
            page: 1,
            limit: 25,
          })
          .catch(() => null);
        if (!cancelled && res) {
          const items = Array.isArray(res.items)
            ? res.items
            : Array.isArray(res)
              ? res
              : [];
          setHistoryLogs(items);
          if (res.distribution !== undefined) {
            setHistoryDistribution(res.distribution);
          }
        }
      } finally {
        if (!cancelled) {
          setLoadingHistory(false);
        }
      }
    }

    fetchFilteredHistory();
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId, phaseFilter]);

  const handleClearInspection = useCallback(() => {
    selectedSessionRef.current = null;
    setSelectedSessionId(null);
    setInspectedSession(null);
    setInspectedTimeline([]);
  }, []);

  const handleStartStream = useCallback(
    async (sessionLabel, customPayload) => {
      handleClearInspection();
      return stream.startStream(sessionLabel, customPayload);
    },
    [handleClearInspection, stream]
  );

  // Keep MongoDB sessions synced when a live WS stream starts or finishes
  useEffect(() => {
    let cancelled = false;
    const activeId = stream.activeSessionId;
    const streaming = stream.isStreaming;

    if (activeId || (wasStreamingRef.current && !streaming)) {
      api
        .getSessions(20)
        .then((list) => {
          if (!cancelled && Array.isArray(list)) {
            setSessions(list);
          }
        })
        .catch(() => null);
    }

    if (wasStreamingRef.current && !streaming) {
      api
        .getStreamHistory({
          sessionId: selectedSessionRef.current || undefined,
          phase: phaseFilterRef.current,
          page: 1,
          limit: 25,
        })
        .then((res) => {
          if (!cancelled && res) {
            const items = Array.isArray(res.items)
              ? res.items
              : Array.isArray(res)
                ? res
                : [];
            setHistoryLogs(items);
            if (res.distribution !== undefined) {
              setHistoryDistribution(res.distribution);
            }
          }
        })
        .catch(() => null);
    }

    wasStreamingRef.current = streaming;
    return () => {
      cancelled = true;
    };
  }, [stream.activeSessionId, stream.isStreaming]);

  const handleSelectSession = useCallback(
    async (sessionId) => {
      if (!sessionId) {
        handleClearInspection();
        return;
      }

      selectedSessionRef.current = sessionId;
      setSelectedSessionId(sessionId);
      try {
        const detail = await api.getSessionDetail(sessionId, 120);
        if (selectedSessionRef.current !== sessionId) return;
        setInspectedSession(detail || null);
        const logs = Array.isArray(detail?.logs) ? detail.logs : [];
        setInspectedTimeline(logs.slice(-120).map(mapLogToTimelinePoint));
      } catch (err) {
        console.error('Failed to load session detail:', err);
        if (selectedSessionRef.current === sessionId) {
          setInspectedSession(null);
          setInspectedTimeline([]);
        }
      }
    },
    [handleClearInspection]
  );

  const handleDeleteSession = useCallback(
    async (sessionId) => {
      if (!sessionId) return;
      try {
        await api.deleteSession(sessionId);
        setSessions((prev) =>
          prev.filter((s) => (s.sessionId || s._id || s.id) !== sessionId)
        );
        if (selectedSessionRef.current === sessionId) {
          handleClearInspection();
        }
        await Promise.all([
          loadSessions(),
          loadHistoryLogs(
            selectedSessionRef.current === sessionId ? null : selectedSessionRef.current,
            phaseFilterRef.current
          ),
        ]);
      } catch (err) {
        console.error('Failed to delete session:', err);
      }
    },
    [handleClearInspection, loadHistoryLogs, loadSessions]
  );

  const handleClearHistory = useCallback(async () => {
    try {
      await api.deleteStreamHistory(selectedSessionRef.current || undefined);
      setHistoryLogs([]);
      if (selectedSessionRef.current) {
        setInspectedTimeline([]);
      }
      await Promise.all([
        loadSessions(),
        loadHistoryLogs(selectedSessionRef.current, phaseFilterRef.current),
      ]);
    } catch (err) {
      console.error('Failed to clear stream history:', err);
    }
  }, [loadHistoryLogs, loadSessions]);

  const handleResetStream = useCallback(
    async (clearCustom = false) => {
      const res = await stream.resetStream(clearCustom);
      handleClearInspection();
      setLiveDataVersion((v) => v + 1);
      await Promise.all([
        loadSessions(),
        loadHistoryLogs(null, phaseFilterRef.current),
      ]);
      return res;
    },
    [handleClearInspection, loadHistoryLogs, loadSessions, stream]
  );

  const handleLiveDataUpdated = useCallback(async () => {
    setLiveDataVersion((v) => v + 1);
    const statsRes = await api.getDashboardStats().catch(() => null);
    if (statsRes) {
      setStats(statsRes);
    }
  }, []);

  const activeTimeline = useMemo(() => {
    if (stream.isStreaming) return stream.timeline;
    if (selectedSessionId) return inspectedTimeline;
    return stream.timeline;
  }, [stream.isStreaming, stream.timeline, selectedSessionId, inspectedTimeline]);

  const selectedSessionMeta = useMemo(() => {
    if (!selectedSessionId) return null;
    return (
      inspectedSession?.session ||
      sessions.find((s) => (s.sessionId || s._id || s.id) === selectedSessionId) ||
      null
    );
  }, [selectedSessionId, inspectedSession, sessions]);

  const handleExportJson = useCallback(() => {
    const stamp = createExportTimestamp();
    const exportPayload = {
      exportedAt: stamp.iso,
      selectedSessionId: selectedSessionId || null,
      phaseFilter,
      session: selectedSessionMeta,
      timeline: activeTimeline,
      count: historyLogs.length,
      logs: historyLogs,
    };
    const blob = new Blob([JSON.stringify(exportPayload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `smartxweb-telemetry-${selectedSessionId ? selectedSessionId.slice(0, 8) : 'all'}-${stamp.epochMs}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }, [activeTimeline, historyLogs, phaseFilter, selectedSessionId, selectedSessionMeta]);

  const activePrediction = stream.isStreaming
    ? stream.prediction
    : selectedSessionId
      ? null
      : stream.prediction;

  const activeInspectedSession =
    !stream.isStreaming && selectedSessionId ? selectedSessionMeta : null;

  return (
    <div className="app-shell">
      <HeaderBar
        currentTab={currentTab}
        onTabChange={setCurrentTab}
        isStreaming={stream.isStreaming}
        documentCount={documents.length}
        health={health}
        healthError={healthError}
      />

      <main className="main-container">
        {currentTab === 'telemetry' && (
          <div className="telemetry-grid">
            <StreamFeedCard
              {...stream}
              startStream={handleStartStream}
              onStartStream={handleStartStream}
              resetStream={handleResetStream}
              onResetStream={handleResetStream}
              onLiveDataUpdated={handleLiveDataUpdated}
            />

            <PhaseDistributionCard
              prediction={activePrediction}
              isStreaming={stream.isStreaming}
              inspectedSession={activeInspectedSession}
              distribution={historyDistribution}
            />

            <StreamTimelineCard
              timeline={activeTimeline}
              isStreaming={stream.isStreaming}
              selectedSession={!stream.isStreaming ? selectedSessionMeta : null}
              onClearInspection={handleClearInspection}
            />

            <SessionHistoryPanel
              sessions={sessions}
              selectedSessionId={selectedSessionId}
              activeSessionId={stream.activeSessionId}
              onSelectSession={handleSelectSession}
              onDeleteSession={handleDeleteSession}
              historyLogs={historyLogs}
              phaseFilter={phaseFilter}
              onPhaseFilterChange={setPhaseFilter}
              onExportJson={handleExportJson}
              onClearHistory={handleClearHistory}
              liveDataVersion={liveDataVersion}
              loading={loadingHistory}
            />
          </div>
        )}

        {currentTab === 'dashboard' && (
          <DashboardView
            stats={stats}
            loading={loadingKnowledge}
            onNavigate={setCurrentTab}
            onUploadSuccess={loadKnowledgeData}
          />
        )}

        {currentTab === 'documents' && (
          <DocumentsView
            documents={documents}
            loading={loadingKnowledge}
            onRefresh={loadKnowledgeData}
          />
        )}

        {currentTab === 'chat' && <ChatView documents={documents} />}

        {currentTab === 'search' && <SearchView documents={documents} />}

        {currentTab === 'settings' && (
          <SettingsView
            settings={systemSettings}
            onSettingsUpdated={loadKnowledgeData}
          />
        )}
      </main>
    </div>
  );
}

export default App;
