import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, buildStreamWsUrl } from '../services/api.js';
import {
  PHASE_META,
  PRODUCT_CATEGORIES,
  createZeroPhaseProbabilities,
} from '../constants/streamPhases.js';

const CAPTURE_INTERVAL_MS = Math.max(
  50,
  Number(import.meta.env.VITE_CAPTURE_INTERVAL_MS) || 200
);
const JPEG_QUALITY = Math.min(
  1,
  Math.max(0.1, Number(import.meta.env.VITE_JPEG_QUALITY) || 0.7)
);
const MAX_TIMELINE_POINTS = 120;
const HZ_WINDOW_MS = 2000;
const TEXT_ENCODER = new TextEncoder();

const DEFAULT_METRICS = {
  framesAnalyzed: 0,
  skippedTicks: 0,
  aiInferenceMs: 0,
  gatewayLatencyMs: 0,
  wsRttMs: 0,
  effectiveHz: 0,
  totalOrders: 0,
  totalVelocity: 0,
  lastFrameAt: null,
};

function normalizePredictionPayload(raw, fallbackSessionId, wsRttMs) {
  const probabilities = {
    ...createZeroPhaseProbabilities(),
    ...(raw?.probabilities || {}),
  };
  const dominantPhase =
    raw?.dominantPhase ?? raw?.dominant_phase ?? 'STEADY_PHASE';

  return {
    type: raw?.type || 'prediction',
    logId: raw?.logId ?? raw?._id ?? null,
    sessionId: raw?.sessionId ?? raw?.session_id ?? fallbackSessionId ?? null,
    timestamp: raw?.timestamp || new Date().toISOString(),
    persisted: Boolean(raw?.persisted),
    activeStream: raw?.activeStream ?? raw?.active_stream ?? true,
    dominantPhase,
    confidence: Number(raw?.confidence ?? 0),
    probabilities,
    categoryVelocities:
      raw?.categoryVelocities ?? raw?.category_velocities ?? {},
    categoryShares: raw?.categoryShares ?? raw?.category_shares ?? {},
    surgingCategories: Array.isArray(
      raw?.surgingCategories ?? raw?.surging_categories
    )
      ? raw.surgingCategories ?? raw.surging_categories
      : [],
    dormantCategories: Array.isArray(
      raw?.dormantCategories ?? raw?.dormant_categories
    )
      ? raw.dormantCategories ?? raw.dormant_categories
      : [],
    totalVelocity: Number(raw?.totalVelocity ?? raw?.total_velocity ?? 0),
    totalOrders: Number(raw?.totalOrders ?? raw?.total_orders ?? 0),
    narrative: raw?.narrative ?? null,
    vectorId: raw?.vectorId ?? raw?.vector_id ?? null,
    aiInferenceMs: Number(
      raw?.aiInferenceMs ?? raw?.ai_inference_ms ?? raw?.inference_ms ?? 0
    ),
    gatewayLatencyMs: Number(
      raw?.gatewayLatencyMs ?? raw?.gateway_latency_ms ?? 0
    ),
    wsRttMs,
    stage1Processor:
      raw?.stage1Processor ??
      raw?.stage1_processor ??
      'StreamFeaturePreprocessor',
    stage2Model:
      raw?.stage2Model ?? raw?.stage2_model ?? 'StreamPhaseClassifier',
    sessionStats: raw?.sessionStats ?? null,
  };
}

function drawTelemetryCanvas(canvas, prediction, isStreaming) {
  if (!canvas || typeof window === 'undefined') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const rect = canvas.getBoundingClientRect();
  const width = Math.max(320, Math.floor(rect.width || canvas.clientWidth || 640));
  const height = Math.max(220, Math.floor(rect.height || canvas.clientHeight || 280));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Obsidian background
  ctx.fillStyle = '#060a12';
  ctx.fillRect(0, 0, width, height);

  const phaseMeta = prediction?.dominantPhase
    ? PHASE_META[prediction.dominantPhase] || PHASE_META.STEADY_PHASE
    : null;
  const accentColor = phaseMeta ? phaseMeta.color : '#38bdf8';

  // Subtle ambient glow
  const glow = ctx.createRadialGradient(
    width * 0.78,
    height * 0.15,
    10,
    width * 0.78,
    height * 0.15,
    width * 0.65
  );
  glow.addColorStop(0, phaseMeta ? `${accentColor}24` : 'rgba(56, 189, 248, 0.10)');
  glow.addColorStop(1, 'rgba(6, 10, 18, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  // Technical telemetry grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
  ctx.lineWidth = 1;
  for (let x = 40; x < width; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = 36; y < height; y += 36) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  const velocities = prediction?.categoryVelocities || {};
  const shares = prediction?.categoryShares || {};
  const surgingSet = new Set(prediction?.surgingCategories || []);
  const dormantSet = new Set(prediction?.dormantCategories || []);

  const numericValues = PRODUCT_CATEGORIES.map((cat) => Number(velocities[cat] || 0));
  const maxVelocity = Math.max(25, ...numericValues);

  const topPad = 42;
  const bottomPad = 14;
  const leftPad = 14;
  const rightPad = 14;
  const compact = width < 480;
  const labelWidth = compact ? 132 : 186;
  const valueWidth = compact ? 70 : 94;
  const trackX = leftPad + labelWidth + 8;
  const trackWidth = Math.max(60, width - trackX - valueWidth - rightPad);
  const usableHeight = height - topPad - bottomPad;
  const rowStep = usableHeight / PRODUCT_CATEGORIES.length;
  const barHeight = Math.max(7, Math.min(12, rowStep - 7));

  ctx.textBaseline = 'middle';

  PRODUCT_CATEGORIES.forEach((cat, idx) => {
    const val = Number(velocities[cat] || 0);
    const share = Number(shares[cat] || 0);
    const ratio = Math.min(1, Math.max(0, val / maxVelocity));
    const yCenter = topPad + idx * rowStep + rowStep / 2;
    const yBar = yCenter - barHeight / 2;

    const isSurging = surgingSet.has(cat);
    const isDormant = dormantSet.has(cat);

    // Category label
    ctx.font = compact
      ? '500 10px Inter, system-ui, sans-serif'
      : '500 11px Inter, system-ui, sans-serif';
    ctx.fillStyle = isSurging ? '#fde68a' : isDormant ? '#64748b' : '#cbd5e1';
    let displayLabel = cat;
    if (compact && displayLabel.length > 18) {
      displayLabel = `${displayLabel.slice(0, 17)}…`;
    }
    ctx.textAlign = 'left';
    ctx.fillText(displayLabel, leftPad, yCenter);

    // Bar track
    ctx.fillStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(trackX, yBar, trackWidth, barHeight, 4);
    } else {
      ctx.rect(trackX, yBar, trackWidth, barHeight);
    }
    ctx.fill();

    // Active bar fill
    const fillW = prediction ? Math.max(val > 0 ? 4 : 0, trackWidth * ratio) : 0;
    if (fillW > 0) {
      const grad = ctx.createLinearGradient(trackX, 0, trackX + trackWidth, 0);
      if (isSurging) {
        grad.addColorStop(0, '#f59e0b');
        grad.addColorStop(1, '#fb7185');
      } else if (isDormant) {
        grad.addColorStop(0, '#334155');
        grad.addColorStop(1, '#475569');
      } else {
        grad.addColorStop(0, '#0284c7');
        grad.addColorStop(1, accentColor);
      }
      ctx.fillStyle = grad;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(trackX, yBar, fillW, barHeight, 4);
      } else {
        ctx.rect(trackX, yBar, fillW, barHeight);
      }
      ctx.fill();

      if (isSurging) {
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(trackX + fillW, yCenter, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Value readout
    ctx.font = '600 10.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.fillStyle = isSurging ? '#fbbf24' : prediction ? '#e2e8f0' : '#475569';
    const valText = compact
      ? `${val.toFixed(0)}/s`
      : `${val.toFixed(1)}/s · ${Math.round(share * 100)}%`;
    ctx.fillText(valText, width - rightPad, yCenter);
  });

  if (!prediction && !isStreaming) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    const bannerW = Math.min(width - 48, 350);
    const bannerH = 34;
    const bx = (width - bannerW) / 2;
    const by = height / 2 - bannerH / 2 + 12;
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(bx, by, bannerW, bannerH, 8);
    } else {
      ctx.rect(bx, by, bannerW, bannerH);
    }
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.stroke();

    ctx.font = '500 11.5px "JetBrains Mono", monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'center';
    ctx.fillText(
      `STANDBY · WS BINARY STREAM (${CAPTURE_INTERVAL_MS}ms LOCK)`,
      width / 2,
      by + bannerH / 2
    );
  }
}

export function useLiveTelemetryStream({ onResultRecorded } = {}) {
  const [isStreaming, setIsStreaming] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isInFlight, setIsInFlight] = useState(false);
  const [error, setError] = useState(null);
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [prediction, setPrediction] = useState(null);
  const [metrics, setMetrics] = useState(DEFAULT_METRICS);
  const [timeline, setTimeline] = useState([]);
  const [speed, setSpeed] = useState(1.0);
  const [autoCyclePhases, setAutoCyclePhases] = useState(false);

  const canvasElementRef = useRef(null);
  const wsRef = useRef(null);
  const intervalRef = useRef(null);
  const isInFlightRef = useRef(false);
  const sentAtRef = useRef(0);
  const hzTimestampsRef = useRef([]);
  const speedRef = useRef(speed);
  const autoCycleRef = useRef(autoCyclePhases);
  const sessionIdRef = useRef(null);
  const manualStopRef = useRef(false);
  const pendingCommandRef = useRef(null);
  const customPayloadRef = useRef(null);
  const metricsRef = useRef(DEFAULT_METRICS);
  const predictionRef = useRef(null);
  const isStreamingRef = useRef(false);
  const onResultRecordedRef = useRef(onResultRecorded);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    autoCycleRef.current = autoCyclePhases;
  }, [autoCyclePhases]);

  useEffect(() => {
    onResultRecordedRef.current = onResultRecorded;
  }, [onResultRecorded]);

  useEffect(() => {
    predictionRef.current = prediction;
    isStreamingRef.current = isStreaming;
    if (canvasElementRef.current) {
      drawTelemetryCanvas(canvasElementRef.current, prediction, isStreaming);
    }
  }, [prediction, isStreaming]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleResize = () => {
      if (canvasElementRef.current) {
        drawTelemetryCanvas(
          canvasElementRef.current,
          predictionRef.current,
          isStreamingRef.current
        );
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const canvasRef = useMemo(
    () => ({
      get current() {
        return canvasElementRef.current;
      },
      set current(el) {
        canvasElementRef.current = el;
        if (el) {
          requestAnimationFrame(() => {
            drawTelemetryCanvas(el, predictionRef.current, isStreamingRef.current);
          });
        }
      },
    }),
    []
  );

  const clearTimersAndSocket = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close(1000, 'Stream stopped');
      }
    }
    isInFlightRef.current = false;
    setIsInFlight(false);
  }, []);

  const dispatchTick = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    if (isInFlightRef.current) {
      setMetrics((prev) => {
        const next = { ...prev, skippedTicks: prev.skippedTicks + 1 };
        metricsRef.current = next;
        return next;
      });
      return;
    }

    isInFlightRef.current = true;
    setIsInFlight(true);
    sentAtRef.current = performance.now();

    const pending = pendingCommandRef.current;
    pendingCommandRef.current = null;
    const baseCustom = customPayloadRef.current || {};

    const framePayload = {
      command: pending?.command || baseCustom.command || 'tick',
      speed: speedRef.current,
      auto_cycle_phases: autoCycleRef.current,
      categories: pending?.categories || baseCustom.categories || [],
      quality: JPEG_QUALITY,
      metrics_snapshot: {
        totalOrders: metricsRef.current.totalOrders,
        totalVelocity: metricsRef.current.totalVelocity,
        ...(baseCustom.metrics_snapshot || {}),
      },
    };

    try {
      const uint8Array = TEXT_ENCODER.encode(JSON.stringify(framePayload));
      ws.send(uint8Array);
    } catch (err) {
      isInFlightRef.current = false;
      setIsInFlight(false);
      setError(err?.message || 'Failed to transmit binary telemetry frame.');
    }
  }, []);

  const stopStream = useCallback(async () => {
    manualStopRef.current = true;
    clearTimersAndSocket();
    setIsStreaming(false);
    setIsStarting(false);

    const sid = sessionIdRef.current;
    if (sid) {
      await Promise.allSettled([api.endSession(sid), api.pauseStream()]);
    } else {
      await api.pauseStream().catch(() => null);
    }
  }, [clearTimersAndSocket]);

  const startStream = useCallback(
    async (sessionLabel, customPayload) => {
      if (isStreamingRef.current || isStarting || wsRef.current) return null;

      manualStopRef.current = false;
      setIsStarting(true);
      setError(null);
      customPayloadRef.current =
        customPayload && typeof customPayload === 'object' ? customPayload : null;

      try {
        const label =
          typeof sessionLabel === 'string' && sessionLabel.trim()
            ? sessionLabel.trim()
            : 'Live Telemetry Session';
        const session = await api.createSession({ label });
        if (manualStopRef.current) {
          setIsStarting(false);
          return null;
        }
        const sessionId = session?.sessionId || session?.id || session?._id;
        if (!sessionId) {
          throw new Error('Backend did not return a valid session ID.');
        }

        sessionIdRef.current = sessionId;
        setActiveSessionId(sessionId);
        hzTimestampsRef.current = [];
        isInFlightRef.current = false;
        setIsInFlight(false);

        await api
          .startStream(speedRef.current, autoCycleRef.current)
          .catch(() => null);
        if (manualStopRef.current) {
          setIsStarting(false);
          return null;
        }

        const wsUrl = buildStreamWsUrl(sessionId, true);
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onopen = () => {
          if (manualStopRef.current || wsRef.current !== ws) {
            ws.close(1000, 'Cancelled');
            return;
          }
          ws.send(JSON.stringify({ type: 'session', sessionId }));
          setIsStarting(false);
          setIsStreaming(true);
          dispatchTick();
          intervalRef.current = setInterval(dispatchTick, CAPTURE_INTERVAL_MS);
        };

        ws.onmessage = (event) => {
          let raw;
          try {
            raw =
              typeof event.data === 'string'
                ? JSON.parse(event.data)
                : JSON.parse(new TextDecoder().decode(event.data));
          } catch {
            return;
          }

          if (!raw || raw.type === 'pong' || raw.type === 'session_ack') {
            return;
          }

          if (raw.type === 'error') {
            isInFlightRef.current = false;
            setIsInFlight(false);
            if (raw.code === 429 || /busy/i.test(raw.error || '')) {
              setMetrics((prev) => {
                const next = { ...prev, skippedTicks: prev.skippedTicks + 1 };
                metricsRef.current = next;
                return next;
              });
            } else {
              setError(raw.error || raw.message || 'Telemetry analysis error.');
            }
            return;
          }

          isInFlightRef.current = false;
          setIsInFlight(false);

          const wsRttMs =
            sentAtRef.current > 0
              ? Math.max(
                  0,
                  Math.round((performance.now() - sentAtRef.current) * 100) / 100
                )
              : 0;

          const nowMs = performance.now();
          const cutoff = nowMs - HZ_WINDOW_MS;
          const windowTimestamps = hzTimestampsRef.current.filter(
            (ts) => ts >= cutoff
          );
          windowTimestamps.push(nowMs);
          hzTimestampsRef.current = windowTimestamps;
          const effectiveHz =
            Math.round((windowTimestamps.length / (HZ_WINDOW_MS / 1000)) * 10) /
            10;

          const normalized = normalizePredictionPayload(
            raw,
            sessionIdRef.current,
            wsRttMs
          );

          setPrediction(normalized);
          setMetrics((prev) => {
            const next = {
              ...prev,
              framesAnalyzed:
                normalized.sessionStats?.totalFramesAnalyzed ??
                prev.framesAnalyzed + 1,
              aiInferenceMs: normalized.aiInferenceMs,
              gatewayLatencyMs: normalized.gatewayLatencyMs,
              wsRttMs,
              effectiveHz,
              totalOrders: normalized.totalOrders,
              totalVelocity: normalized.totalVelocity,
              lastFrameAt: normalized.timestamp,
            };
            metricsRef.current = next;
            return next;
          });

          const point = {
            timestamp: normalized.timestamp,
            timeLabel: new Date(normalized.timestamp).toLocaleTimeString([], {
              hour12: false,
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }),
            dominantPhase: normalized.dominantPhase,
            confidence: normalized.confidence,
            totalVelocity: normalized.totalVelocity,
            totalOrders: normalized.totalOrders,
            aiInferenceMs: normalized.aiInferenceMs,
            wsRttMs,
            probabilities: normalized.probabilities,
            logId: normalized.logId,
          };

          setTimeline((prev) => [...prev.slice(-(MAX_TIMELINE_POINTS - 1)), point]);

          if (onResultRecordedRef.current) {
            onResultRecordedRef.current(normalized);
          }
        };

        ws.onerror = () => {
          if (!manualStopRef.current) {
            setError('WebSocket connection error on /ws/stream.');
          }
        };

        ws.onclose = (closeEvent) => {
          if (intervalRef.current) {
            clearInterval(intervalRef.current);
            intervalRef.current = null;
          }
          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          isInFlightRef.current = false;
          setIsInFlight(false);
          setIsStreaming(false);
          setIsStarting(false);

          if (!manualStopRef.current && closeEvent.code !== 1000) {
            setError(
              closeEvent.reason ||
                `Telemetry WebSocket closed unexpectedly (code ${closeEvent.code}).`
            );
          }
        };

        return sessionId;
      } catch (err) {
        clearTimersAndSocket();
        setIsStarting(false);
        setIsStreaming(false);
        setError(err?.message || 'Failed to start telemetry stream.');
        return null;
      }
    },
    [clearTimersAndSocket, dispatchTick, isStarting]
  );

  const triggerSpike = useCallback(
    async (categories) => {
      const categoryList = Array.isArray(categories)
        ? categories
        : categories
          ? [categories]
          : [PRODUCT_CATEGORIES[0]];

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        pendingCommandRef.current = {
          command: 'spike',
          categories: categoryList,
        };
        if (!isInFlightRef.current) {
          dispatchTick();
        }
        return {
          status: 'spike_triggered',
          surging_categories: categoryList,
        };
      }

      return api.triggerSpike(categoryList);
    },
    [dispatchTick]
  );

  const resetStream = useCallback(
    async (clearCustom = false) => {
      if (wsRef.current || isStreamingRef.current) {
        await stopStream();
      }
      const res = await api.resetStream(clearCustom);
      setPrediction(null);
      setTimeline([]);
      setMetrics(DEFAULT_METRICS);
      metricsRef.current = DEFAULT_METRICS;
      hzTimestampsRef.current = [];
      setActiveSessionId(null);
      sessionIdRef.current = null;
      setError(null);
      return res;
    },
    [stopStream]
  );

  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    return () => {
      manualStopRef.current = true;
      clearTimersAndSocket();
    };
  }, [clearTimersAndSocket]);

  return {
    canvasRef,
    isStreaming,
    isStarting,
    isInFlight,
    error,
    activeSessionId,
    prediction,
    metrics,
    timeline,
    speed,
    setSpeed,
    autoCyclePhases,
    setAutoCyclePhases,
    startStream,
    stopStream,
    triggerSpike,
    resetStream,
    clearError,
  };
}

export default useLiveTelemetryStream;
