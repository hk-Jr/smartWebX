import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { STREAM_PHASES } from '../constants/streamPhases.js';
import { Session, StreamLog } from '../models/index.js';
import { normalizeAiAnalysis } from './aiClient.js';

/**
 * Build a MongoDB filter matching a session by either its UUID `sessionId` or ObjectId `_id`.
 * @param {string | null | undefined} identifier
 */
export function buildSessionLookupFilter(identifier) {
  if (!identifier) {
    return null;
  }
  const trimmed = String(identifier).trim();
  if (!trimmed) {
    return null;
  }
  if (mongoose.Types.ObjectId.isValid(trimmed) && String(new mongoose.Types.ObjectId(trimmed)) === trimmed) {
    return { $or: [{ sessionId: trimmed }, { _id: trimmed }] };
  }
  return { sessionId: trimmed };
}

function computeDominantPhase(phaseCounts, fallbackPhase = null) {
  let bestPhase = null;
  let bestCount = 0;

  for (const phase of STREAM_PHASES) {
    const count = Number(phaseCounts?.[phase] || 0);
    if (count > bestCount) {
      bestCount = count;
      bestPhase = phase;
    }
  }

  return bestPhase || (STREAM_PHASES.includes(fallbackPhase) ? fallbackPhase : null);
}

/**
 * Find an existing telemetry Session by `sessionId` / `_id`, or create a new active one.
 * Supports either `ensureSession(sessionId, label)` or `ensureSession({ sessionId, label })`.
 */
export async function ensureSession(sessionIdOrOptions, maybeLabel) {
  let sessionId = null;
  let label = 'Live Stream Session';

  if (sessionIdOrOptions && typeof sessionIdOrOptions === 'object') {
    sessionId = sessionIdOrOptions.sessionId ?? sessionIdOrOptions.id ?? null;
    if (typeof sessionIdOrOptions.label === 'string' && sessionIdOrOptions.label.trim()) {
      label = sessionIdOrOptions.label.trim();
    }
  } else {
    sessionId = sessionIdOrOptions ?? null;
    if (typeof maybeLabel === 'string' && maybeLabel.trim()) {
      label = maybeLabel.trim();
    }
  }

  const filter = buildSessionLookupFilter(sessionId);
  if (filter) {
    const existing = await Session.findOne(filter);
    if (existing) {
      return existing;
    }
  }

  const canonicalSessionId =
    sessionId && !mongoose.Types.ObjectId.isValid(String(sessionId).trim())
      ? String(sessionId).trim()
      : crypto.randomUUID();

  try {
    return await Session.create({
      sessionId: canonicalSessionId,
      label,
      status: 'active',
    });
  } catch (err) {
    // Handle concurrent creation race for the same UUID sessionId.
    if (err?.code === 11000) {
      const raced = await Session.findOne({ sessionId: canonicalSessionId });
      if (raced) return raced;
    }
    throw err;
  }
}

/**
 * Persist stream telemetry into MongoDB (`Session` atomic `$inc` + recomputed averages + `StreamLog`)
 * and return the unified camelCase prediction payload emitted to WebSocket clients.
 */
export async function recordStreamTelemetry({
  sessionId,
  aiResult,
  gatewayLatencyMs = 0,
  persist = true,
}) {
  const normalized =
    aiResult && 'dominantPhase' in aiResult && 'aiInferenceMs' in aiResult
      ? aiResult
      : normalizeAiAnalysis(aiResult);
  const resolvedGatewayLatencyMs = Math.max(0, Number(gatewayLatencyMs) || 0);
  const now = new Date();

  if (!persist) {
    return {
      logId: null,
      sessionId: sessionId || null,
      timestamp: now.toISOString(),
      persisted: false,
      ...normalized,
      gatewayLatencyMs: resolvedGatewayLatencyMs,
      sessionStats: null,
    };
  }

  const session = await ensureSession(sessionId);
  const incUpdate = {
    totalFramesAnalyzed: 1,
    detectionsCount: normalized.activeStream ? 1 : 0,
    confidenceSum: normalized.confidence,
    inferenceMsSum: normalized.aiInferenceMs,
  };
  if (normalized.dominantPhase && STREAM_PHASES.includes(normalized.dominantPhase)) {
    incUpdate[`phaseCounts.${normalized.dominantPhase}`] = 1;
  }

  const updatedSession = await Session.findOneAndUpdate(
    { _id: session._id },
    {
      $inc: incUpdate,
      $set: {
        totalOrders: normalized.totalOrders,
        latestVelocity: normalized.totalVelocity,
        lastFrameAt: now,
      },
    },
    { new: true }
  );

  const frameCount = Math.max(1, updatedSession.totalFramesAnalyzed || 1);
  updatedSession.avgConfidence = Number((updatedSession.confidenceSum / frameCount).toFixed(4));
  updatedSession.avgInferenceMs = Number((updatedSession.inferenceMsSum / frameCount).toFixed(2));
  updatedSession.dominantPhase = computeDominantPhase(
    updatedSession.phaseCounts,
    normalized.dominantPhase
  );

  const [, createdLog] = await Promise.all([
    updatedSession.save(),
    StreamLog.create({
      sessionId: updatedSession.sessionId,
      timestamp: now,
      activeStream: normalized.activeStream,
      dominantPhase: normalized.dominantPhase,
      confidence: normalized.confidence,
      probabilities: normalized.probabilities,
      categoryVelocities: normalized.categoryVelocities,
      categoryShares: normalized.categoryShares,
      surgingCategories: normalized.surgingCategories,
      dormantCategories: normalized.dormantCategories,
      totalVelocity: normalized.totalVelocity,
      totalOrders: normalized.totalOrders,
      narrative: normalized.narrative,
      vectorId: normalized.vectorId,
      aiInferenceMs: normalized.aiInferenceMs,
      gatewayLatencyMs: resolvedGatewayLatencyMs,
      stage1Processor: normalized.stage1Processor,
      stage2Model: normalized.stage2Model,
    }),
  ]);

  return {
    logId: String(createdLog._id),
    sessionId: updatedSession.sessionId,
    timestamp: createdLog.timestamp.toISOString(),
    persisted: true,
    ...normalized,
    gatewayLatencyMs: resolvedGatewayLatencyMs,
    sessionStats: {
      totalFramesAnalyzed: updatedSession.totalFramesAnalyzed,
      detectionsCount: updatedSession.detectionsCount,
      avgConfidence: updatedSession.avgConfidence,
      avgInferenceMs: updatedSession.avgInferenceMs,
      dominantPhase: updatedSession.dominantPhase,
      phaseCounts: updatedSession.phaseCounts,
      totalOrders: updatedSession.totalOrders,
      latestVelocity: updatedSession.latestVelocity,
    },
  };
}

export default {
  buildSessionLookupFilter,
  ensureSession,
  recordStreamTelemetry,
};
