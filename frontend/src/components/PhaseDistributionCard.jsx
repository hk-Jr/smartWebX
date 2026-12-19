import React, { useMemo } from 'react';
import { Activity, Layers, TrendingDown, TrendingUp } from 'lucide-react';
import {
  STREAM_PHASES,
  createZeroPhaseProbabilities,
  getPhaseMeta,
} from '../constants/streamPhases.js';

function normalizeDistributionFromCounts(phaseCounts, totalFrames) {
  const base = createZeroPhaseProbabilities();
  if (!phaseCounts || typeof phaseCounts !== 'object') return base;

  const rawValues = STREAM_PHASES.map((phase) =>
    Math.max(0, Number(phaseCounts[phase] || 0))
  );
  const sum = rawValues.reduce((acc, v) => acc + v, 0);
  const denom = sum > 0 ? sum : Math.max(0, Number(totalFrames || 0));
  if (denom <= 0) return base;

  STREAM_PHASES.forEach((phase, idx) => {
    base[phase] = rawValues[idx] / denom;
  });
  return base;
}

function normalizeDistribution(distribution) {
  if (!distribution) return null;
  const counts = createZeroPhaseProbabilities();
  let total = 0;

  if (Array.isArray(distribution)) {
    if (distribution.length === 0) return null;
    for (const item of distribution) {
      const key = item?._id || item?.phase || item?.dominantPhase;
      const count = Number(item?.count || 0);
      if (key && Object.prototype.hasOwnProperty.call(counts, key)) {
        counts[key] += count;
        total += count;
      }
    }
  } else if (typeof distribution === 'object') {
    for (const phase of STREAM_PHASES) {
      const count = Math.max(0, Number(distribution[phase] || 0));
      counts[phase] = count;
      total += count;
    }
  }

  if (total <= 0) return null;
  const probs = createZeroPhaseProbabilities();
  STREAM_PHASES.forEach((p) => {
    probs[p] = counts[p] / total;
  });
  return probs;
}

export function PhaseDistributionCard({
  prediction = null,
  isStreaming = false,
  inspectedSession = null,
  distribution = null,
}) {
  const state = useMemo(() => {
    if (prediction) {
      const dominantPhase = prediction.dominantPhase || 'STEADY_PHASE';
      return {
        mode: isStreaming ? 'live' : 'snapshot',
        dominantPhase,
        confidence: Math.max(0, Math.min(1, Number(prediction.confidence ?? 0))),
        probabilities: {
          ...createZeroPhaseProbabilities(),
          ...(prediction.probabilities || {}),
        },
        surgingCategories: Array.isArray(prediction.surgingCategories)
          ? prediction.surgingCategories
          : [],
        dormantCategories: Array.isArray(prediction.dormantCategories)
          ? prediction.dormantCategories
          : [],
        categoryVelocities: prediction.categoryVelocities || {},
        narrative: prediction.narrative || null,
        totalVelocity: Number(prediction.totalVelocity ?? 0),
        totalOrders: Number(prediction.totalOrders ?? 0),
      };
    }

    const sessionData = inspectedSession?.session || inspectedSession;
    if (sessionData) {
      const dominantPhase = sessionData.dominantPhase || 'STEADY_PHASE';
      return {
        mode: 'inspected',
        dominantPhase,
        confidence: Math.max(
          0,
          Math.min(1, Number(sessionData.avgConfidence ?? 0))
        ),
        probabilities: normalizeDistributionFromCounts(
          sessionData.phaseCounts,
          sessionData.totalFramesAnalyzed
        ),
        surgingCategories: [],
        dormantCategories: [],
        categoryVelocities: {},
        narrative: `Session "${sessionData.label || 'Telemetry Session'}" · ${Number(
          sessionData.totalFramesAnalyzed ?? 0
        ).toLocaleString()} frames persisted in MongoDB.`,
        totalVelocity: Number(sessionData.latestVelocity ?? 0),
        totalOrders: Number(sessionData.totalOrders ?? 0),
      };
    }

    const distProbs = normalizeDistribution(distribution);
    if (distProbs) {
      let topPhase = 'STEADY_PHASE';
      let topScore = -1;
      for (const phase of STREAM_PHASES) {
        if (distProbs[phase] > topScore) {
          topScore = distProbs[phase];
          topPhase = phase;
        }
      }
      return {
        mode: 'aggregate',
        dominantPhase: topPhase,
        confidence: Math.max(0, topScore),
        probabilities: distProbs,
        surgingCategories: [],
        dormantCategories: [],
        categoryVelocities: {},
        narrative: 'Aggregate phase distribution across persisted MongoDB logs.',
        totalVelocity: 0,
        totalOrders: 0,
      };
    }

    return {
      mode: 'standby',
      dominantPhase: null,
      confidence: 0,
      probabilities: createZeroPhaseProbabilities(),
      surgingCategories: [],
      dormantCategories: [],
      categoryVelocities: {},
      narrative: null,
      totalVelocity: 0,
      totalOrders: 0,
    };
  }, [prediction, isStreaming, inspectedSession, distribution]);

  const activeMeta = state.dominantPhase
    ? getPhaseMeta(state.dominantPhase)
    : null;
  const isStandby = state.mode === 'standby';

  const modeBadgeLabel =
    state.mode === 'live'
      ? 'LIVE CLASSIFICATION'
      : state.mode === 'inspected'
        ? 'SESSION SUMMARY'
        : state.mode === 'aggregate'
          ? 'HISTORY AGGREGATE'
          : state.mode === 'snapshot'
            ? 'LAST FRAME'
            : 'STANDBY';

  return (
    <section className="card phase-hero-card">
      <div className="card-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="card-title">
            <Layers size={17} style={{ color: activeMeta?.color || 'var(--accent-cyan)' }} />
            <span>Operational Phase Distribution</span>
          </h2>
          <p className="card-subtitle">
            Real-time classifier probabilities across all 4 operational phases
          </p>
        </div>
        <span
          className={`badge ${
            state.mode === 'live'
              ? 'badge-ok'
              : state.mode === 'inspected'
                ? 'badge-info'
                : 'badge-neutral'
          }`}
        >
          {modeBadgeLabel}
        </span>
      </div>

      {/* Dominant Phase Hero Banner */}
      <div
        className="phase-hero-banner"
        style={
          activeMeta
            ? {
                backgroundColor: activeMeta.bg,
                borderColor: activeMeta.border,
              }
            : undefined
        }
      >
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex-1">
            <div className="flex items-center gap-2 flex-wrap mb-2">
              <span
                className="phase-tag-pill"
                style={
                  activeMeta
                    ? {
                        color: activeMeta.color,
                        backgroundColor: 'rgba(7, 11, 19, 0.55)',
                        border: `1px solid ${activeMeta.border}`,
                      }
                    : {
                        color: 'var(--text-muted)',
                        backgroundColor: 'var(--bg-input)',
                        border: '1px solid var(--border-subtle)',
                      }
                }
              >
                <Activity size={11} aria-hidden="true" />
                <span>{activeMeta ? activeMeta.tag : 'AWAITING STREAM'}</span>
              </span>
              {state.dominantPhase && (
                <span
                  className="mono"
                  style={{ fontSize: '11px', color: 'var(--text-secondary)' }}
                >
                  {state.dominantPhase}
                </span>
              )}
            </div>

            <div
              className="font-display"
              style={{
                fontSize: '21px',
                fontWeight: 700,
                color: 'var(--text-primary)',
                lineHeight: 1.2,
              }}
            >
              {activeMeta ? activeMeta.label : 'Standby — No Active Stream'}
            </div>

            {state.narrative && (
              <p
                style={{
                  margin: '8px 0 0',
                  fontSize: '12px',
                  color: 'var(--text-secondary)',
                  lineHeight: 1.5,
                }}
              >
                {state.narrative}
              </p>
            )}
          </div>

          <div style={{ textAlign: 'right' }}>
            <div
              style={{
                fontSize: '10.5px',
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                color: 'var(--text-secondary)',
                marginBottom: '2px',
              }}
            >
              {state.mode === 'inspected' ? 'Avg Confidence' : 'Confidence'}
            </div>
            <div
              className="phase-confidence"
              style={{
                color: activeMeta ? activeMeta.color : 'var(--text-muted)',
              }}
            >
              {isStandby ? '—' : `${Math.round(state.confidence * 100)}%`}
            </div>
            {!isStandby && state.totalVelocity > 0 && (
              <div
                className="mono"
                style={{
                  fontSize: '11px',
                  color: 'var(--text-secondary)',
                  marginTop: '3px',
                }}
              >
                {state.totalVelocity.toFixed(1)} u/s
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Animated Probability Bars Across All 4 STREAM_PHASES */}
      <div className="phase-bars" aria-label="Phase probabilities">
        {STREAM_PHASES.map((phase) => {
          const meta = getPhaseMeta(phase);
          const prob = Math.max(
            0,
            Math.min(1, Number(state.probabilities[phase] ?? 0))
          );
          const pct = prob * 100;
          const isDominant = state.dominantPhase === phase;

          return (
            <div key={phase} className="phase-bar-row">
              <div className="phase-bar-header">
                <span
                  style={{
                    fontWeight: isDominant ? 700 : 500,
                    color: isDominant ? 'var(--text-primary)' : 'var(--text-secondary)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '7px',
                  }}
                >
                  <span
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      backgroundColor: meta.color,
                      display: 'inline-block',
                    }}
                    aria-hidden="true"
                  />
                  <span>{meta.label}</span>
                </span>
                <span
                  className="mono"
                  style={{
                    fontWeight: 600,
                    color: isDominant ? meta.color : 'var(--text-secondary)',
                  }}
                >
                  {pct.toFixed(1)}%
                </span>
              </div>
              <div
                className="phase-bar-track"
                role="progressbar"
                aria-label={meta.label}
                aria-valuenow={Math.round(pct)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="phase-bar-fill"
                  style={{
                    width: `${pct}%`,
                    backgroundColor: meta.color,
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Surging & Dormant Category Chips */}
      <div
        style={{
          borderTop: '1px solid var(--border-subtle)',
          paddingTop: '14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <div>
          <div
            className="flex items-center gap-1 mb-2"
            style={{
              fontSize: '11px',
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              color: 'var(--text-muted)',
            }}
          >
            <TrendingUp size={13} style={{ color: '#fbbf24' }} />
            <span>Top Surging Categories</span>
          </div>
          {state.surgingCategories.length > 0 ? (
            <div className="category-chips">
              {state.surgingCategories.slice(0, 5).map((cat) => {
                const vel = state.categoryVelocities?.[cat];
                return (
                  <span key={cat} className="category-chip surging">
                    <span>{cat}</span>
                    {vel !== undefined && (
                      <span className="mono">{Number(vel).toFixed(0)}/s</span>
                    )}
                  </span>
                );
              })}
            </div>
          ) : (
            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              {isStandby
                ? 'Start the WS stream or trigger a spike to surface surging categories.'
                : 'No categories currently surging above nominal threshold.'}
            </div>
          )}
        </div>

        <div>
          <div
            className="flex items-center gap-1 mb-2"
            style={{
              fontSize: '11px',
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              color: 'var(--text-muted)',
            }}
          >
            <TrendingDown size={13} style={{ color: 'var(--text-muted)' }} />
            <span>Dormant Categories</span>
          </div>
          {state.dormantCategories.length > 0 ? (
            <div className="category-chips">
              {state.dormantCategories.slice(0, 5).map((cat) => {
                const vel = state.categoryVelocities?.[cat];
                return (
                  <span key={cat} className="category-chip dormant">
                    <span>{cat}</span>
                    {vel !== undefined && (
                      <span className="mono">{Number(vel).toFixed(0)}/s</span>
                    )}
                  </span>
                );
              })}
            </div>
          ) : (
            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              {isStandby
                ? 'Dormant categories appear here during inversion or scatter frames.'
                : 'All 10 product categories are actively transacting.'}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export default PhaseDistributionCard;
