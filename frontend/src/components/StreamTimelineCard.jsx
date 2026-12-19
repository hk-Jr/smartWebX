import React, { useMemo } from 'react';
import { BarChart3, X } from 'lucide-react';
import {
  PHASE_META,
  STREAM_PHASES,
  getPhaseMeta,
} from '../constants/streamPhases.js';

const SVG_WIDTH = 640;
const SVG_HEIGHT = 120;
const PAD_LEFT = 36;
const PAD_RIGHT = 12;
const PAD_TOP = 12;
const PAD_BOTTOM = 16;
const PLOT_W = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_H = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;

const QUARTILES = [0, 0.25, 0.5, 0.75, 1];

function formatPointTime(value) {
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

export function StreamTimelineCard({
  timeline = [],
  isStreaming = false,
  selectedSession = null,
  onClearInspection = null,
}) {
  const { points, confidenceLine, velocityLine, maxVelocity } = useMemo(() => {
    const sliced = Array.isArray(timeline) ? timeline.slice(-120) : [];
    if (sliced.length === 0) {
      return {
        points: [],
        confidenceLine: '',
        velocityLine: '',
        maxVelocity: 100,
      };
    }

    const velocities = sliced.map((item) =>
      Math.max(0, Number(item?.totalVelocity ?? item?.total_velocity ?? 0))
    );
    const peakVel = Math.max(50, ...velocities);
    const n = sliced.length;

    const computed = sliced.map((item, idx) => {
      const phase = item?.dominantPhase || item?.phase || 'STEADY_PHASE';
      const meta = getPhaseMeta(phase);
      const confidence = Math.max(
        0,
        Math.min(1, Number(item?.confidence ?? 0))
      );
      const velocity = velocities[idx];
      const x =
        n === 1 ? PAD_LEFT + PLOT_W / 2 : PAD_LEFT + (idx / (n - 1)) * PLOT_W;
      const yConf = PAD_TOP + PLOT_H * (1 - confidence);
      const yVel = PAD_TOP + PLOT_H * (1 - Math.min(1, velocity / peakVel));
      const timeLabel = item?.timeLabel || formatPointTime(item?.timestamp);
      const orders = Number(item?.totalOrders ?? item?.total_orders ?? 0);
      const aiMs = Number(
        item?.aiInferenceMs ?? item?.ai_inference_ms ?? item?.inference_ms ?? 0
      );

      return {
        key: item?.logId || item?._id || item?.id || `${idx}-${timeLabel}`,
        phase,
        meta,
        confidence,
        velocity,
        orders,
        aiMs,
        timeLabel,
        x: Math.round(x * 100) / 100,
        yConf: Math.round(yConf * 100) / 100,
        yVel: Math.round(yVel * 100) / 100,
      };
    });

    const confPts = computed.map((p) => `${p.x},${p.yConf}`).join(' ');
    const velPts = computed.map((p) => `${p.x},${p.yVel}`).join(' ');

    return {
      points: computed,
      confidenceLine: confPts,
      velocityLine: velPts,
      maxVelocity: peakVel,
    };
  }, [timeline]);

  const isInspecting = !isStreaming && Boolean(selectedSession);

  return (
    <section className="card timeline-card telemetry-span-full">
      <div className="card-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="card-title">
            <BarChart3 size={17} style={{ color: 'var(--accent-cyan)' }} />
            <span>Confidence &amp; Velocity Timeline</span>
          </h2>
          <p className="card-subtitle">
            {isStreaming
              ? `Live 120-frame rolling window (${points.length} frames captured)`
              : isInspecting
                ? `Inspecting session "${selectedSession.label || 'Session'}" (${points.length} frames)`
                : 'Rolling 120-frame confidence & velocity history with frame-by-frame phase strip'}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {isStreaming ? (
            <span className="badge badge-ok">
              <span className="pulse-dot" aria-hidden="true" />
              Live WS
            </span>
          ) : isInspecting ? (
            <>
              <span className="badge badge-info">Historical Session</span>
              {onClearInspection && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={onClearInspection}
                >
                  <X size={13} />
                  <span>Clear</span>
                </button>
              )}
            </>
          ) : (
            <span className="badge badge-neutral">
              {points.length} / 120 Frames
            </span>
          )}
        </div>
      </div>

      {/* Inline Zero-Dependency SVG Polyline Chart */}
      <div className="timeline-svg-wrap">
        {points.length === 0 ? (
          <div className="empty-state" style={{ padding: '26px 12px' }}>
            <span>
              No timeline frames yet. Start the WebSocket stream or select a
              MongoDB session below to inspect its frame sequence.
            </span>
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            className="timeline-svg"
            role="img"
            aria-label="Stream confidence and velocity timeline chart"
          >
            {/* Dashed Quartile Gridlines */}
            {QUARTILES.map((q) => {
              const y = PAD_TOP + PLOT_H * (1 - q);
              return (
                <g key={q}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={y}
                    stroke="rgba(148, 163, 184, 0.16)"
                    strokeDasharray="4 4"
                    strokeWidth="1"
                  />
                  <text
                    x={PAD_LEFT - 6}
                    y={y + 3}
                    textAnchor="end"
                    fill="#64748b"
                    fontSize="9"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {Math.round(q * 100)}%
                  </text>
                </g>
              );
            })}

            {/* Secondary Normalized Velocity Polyline */}
            {points.length >= 2 && (
              <polyline
                fill="none"
                stroke="rgba(245, 158, 11, 0.55)"
                strokeWidth="1.5"
                strokeDasharray="3 3"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={velocityLine}
              />
            )}

            {/* Primary Confidence Polyline */}
            {points.length >= 2 && (
              <polyline
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={confidenceLine}
              />
            )}

            {/* Color-Coded Data Points with Native SVG <title> Tooltips */}
            {points.map((pt) => (
              <circle
                key={pt.key}
                cx={pt.x}
                cy={pt.yConf}
                r={points.length > 75 ? 2.6 : 3.8}
                fill={pt.meta.color}
                stroke="#090e19"
                strokeWidth="1.2"
              >
                <title>
                  {`${pt.timeLabel} · ${pt.meta.label} · Confidence ${Math.round(
                    pt.confidence * 100
                  )}% · Velocity ${pt.velocity.toFixed(1)} u/s · AI ${pt.aiMs.toFixed(1)} ms`}
                </title>
              </circle>
            ))}
          </svg>
        )}
      </div>

      {/* Frame-by-Frame Phase Strip Ribbon */}
      <div>
        <div
          className="flex items-center justify-between gap-2 flex-wrap mb-2"
          style={{ fontSize: '11px', color: 'var(--text-secondary)' }}
        >
          <span>Frame-by-Frame Phase Strip</span>
          <div className="flex items-center gap-3 flex-wrap">
            {STREAM_PHASES.map((phase) => {
              const meta = PHASE_META[phase];
              return (
                <span
                  key={phase}
                  className="flex items-center gap-1"
                  style={{ fontSize: '11px' }}
                >
                  <span
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '2px',
                      backgroundColor: meta.color,
                      display: 'inline-block',
                    }}
                    aria-hidden="true"
                  />
                  <span>{meta.label}</span>
                </span>
              );
            })}
            <span className="flex items-center gap-1" style={{ fontSize: '11px' }}>
              <span
                style={{
                  width: '12px',
                  borderTop: '2px dashed #f59e0b',
                  display: 'inline-block',
                }}
                aria-hidden="true"
              />
              <span>Velocity (peak {Math.round(maxVelocity)} u/s)</span>
            </span>
          </div>
        </div>

        <div className="phase-strip" aria-label="Frame-by-frame phase strip">
          {points.length === 0 ? (
            <div
              style={{
                width: '100%',
                height: '100%',
                background: 'rgba(148, 163, 184, 0.08)',
                borderRadius: '3px',
              }}
            />
          ) : (
            points.map((pt) => (
              <div
                key={`strip-${pt.key}`}
                className="phase-strip-cell"
                style={{ backgroundColor: pt.meta.color }}
                title={`${pt.timeLabel} · ${pt.meta.label} (${Math.round(
                  pt.confidence * 100
                )}%)`}
              />
            ))
          )}
        </div>
      </div>
    </section>
  );
}

export default StreamTimelineCard;
