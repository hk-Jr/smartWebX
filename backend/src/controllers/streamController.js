import {
  STREAM_PHASES,
  createPhaseZeroMap,
} from '../constants/streamPhases.js';
import { createHttpError } from '../middleware/errorHandler.js';
import { Session, StreamLog } from '../models/index.js';
import * as streamCoordinator from '../services/streamCoordinator.js';
import { buildSessionLookupFilter } from '../services/telemetryService.js';

function parseBoundedInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

function parseOptionalBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
  }
  return undefined;
}

async function resolveSessionLogFilter(rawSessionId) {
  const trimmed = String(rawSessionId || '').trim();
  if (!trimmed) return null;

  const lookup = buildSessionLookupFilter(trimmed);
  const sessionDoc = lookup
    ? await Session.findOne(lookup).select('sessionId _id').lean()
    : null;

  if (sessionDoc) {
    return {
      $in: [...new Set([sessionDoc.sessionId, String(sessionDoc._id), trimmed])],
    };
  }
  return trimmed;
}

/**
 * GET /api/streams/history?sessionId=&phase=&page=1&limit=25
 * Returns paginated StreamLog entries plus MongoDB `$group` phase distribution.
 */
export async function getStreamHistory(req, res, next) {
  try {
    const page = parseBoundedInt(req.query?.page, 1, 1, 100000);
    const limit = parseBoundedInt(req.query?.limit, 25, 1, 200);
    const rawSessionId = req.query?.sessionId
      ? String(req.query.sessionId).trim()
      : '';
    const rawPhase = req.query?.phase ? String(req.query.phase).trim() : '';

    const baseMatch = {};
    if (rawSessionId) {
      baseMatch.sessionId = await resolveSessionLogFilter(rawSessionId);
    }

    const match = { ...baseMatch };
    if (rawPhase && rawPhase.toUpperCase() !== 'ALL') {
      match.dominantPhase = rawPhase;
    }

    const [items, total, groupedDistribution] = await Promise.all([
      StreamLog.find(match)
        .sort({ timestamp: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      StreamLog.countDocuments(match),
      StreamLog.aggregate([
        { $match: baseMatch },
        { $group: { _id: '$dominantPhase', count: { $sum: 1 } } },
      ]),
    ]);

    const distribution = createPhaseZeroMap();
    for (const entry of groupedDistribution) {
      const phaseKey = entry?._id;
      if (phaseKey && STREAM_PHASES.includes(phaseKey)) {
        distribution[phaseKey] = Number(entry.count || 0);
      }
    }

    return res.status(200).json({
      items: items.map((log) => ({
        ...log,
        id: String(log._id),
        logId: String(log._id),
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      distribution,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/streams/history?sessionId=
 * Bulk deletes StreamLog documents (all logs or scoped to a session).
 */
export async function deleteStreamHistory(req, res, next) {
  try {
    const rawSessionId = req.query?.sessionId
      ? String(req.query.sessionId).trim()
      : '';
    const filter = {};
    if (rawSessionId) {
      filter.sessionId = await resolveSessionLogFilter(rawSessionId);
    }

    const result = await StreamLog.deleteMany(filter);
    return res.status(200).json({
      message: 'Stream history cleared',
      deleted: true,
      deletedCount: result?.deletedCount ?? 0,
      sessionId: rawSessionId || null,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/stream/start
 */
export async function startStream(req, res, next) {
  try {
    const speed =
      req.body?.speed !== undefined && req.body?.speed !== null
        ? req.body.speed
        : req.query?.speed;
    const autoCyclePhases =
      parseOptionalBoolean(req.body?.autoCyclePhases) ??
      parseOptionalBoolean(req.body?.auto_cycle_phases) ??
      parseOptionalBoolean(req.query?.auto_cycle_phases);

    const result = await streamCoordinator.startStream({
      speed,
      autoCyclePhases,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/stream/pause
 */
export async function pauseStream(_req, res, next) {
  try {
    const result = await streamCoordinator.pauseStream();
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/stream/resume
 */
export async function resumeStream(_req, res, next) {
  try {
    const result = await streamCoordinator.resumeStream();
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/stream/reset?clear_custom=false
 */
export async function resetStream(req, res, next) {
  try {
    const clearCustom =
      parseOptionalBoolean(req.query?.clear_custom) ??
      parseOptionalBoolean(req.query?.clearCustom) ??
      parseOptionalBoolean(req.body?.clear_custom) ??
      parseOptionalBoolean(req.body?.clearCustom) ??
      false;

    const result = await streamCoordinator.resetStream({ clearCustom });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/stream/status
 */
export async function getStreamStatus(_req, res, next) {
  try {
    const result = await streamCoordinator.getStreamStatus();
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/stream/metrics
 */
export async function getStreamMetrics(_req, res, next) {
  try {
    const result = await streamCoordinator.getStreamMetrics();
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/stream/categories
 */
export function getStreamCategories(_req, res) {
  return res.status(200).json(streamCoordinator.getStreamCategories());
}

/**
 * POST /api/stream/trigger-spike
 */
export async function triggerSpike(req, res, next) {
  try {
    const result = await streamCoordinator.triggerSpike({
      categories: req.body?.categories,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/stream/ingest
 */
export async function ingestLiveEvents(req, res, next) {
  try {
    const result = await streamCoordinator.ingestLiveEvents(req.body || {});
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/stream/events
 */
export async function listLiveEvents(req, res, next) {
  try {
    const result = await streamCoordinator.listLiveEvents({
      source_id: req.query?.source_id,
      event_type: req.query?.event_type,
      entity: req.query?.entity,
      limit: req.query?.limit,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/stream/sources
 */
export async function listLiveSources(_req, res, next) {
  try {
    const result = await streamCoordinator.listLiveSources();
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/stream/sources
 */
export async function createLiveSource(req, res, next) {
  try {
    const result = await streamCoordinator.createLiveSource(req.body || {});
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * PATCH /api/stream/sources/:sourceId
 */
export async function toggleLiveSource(req, res, next) {
  try {
    if (typeof req.body?.is_active !== 'boolean') {
      throw createHttpError(400, 'is_active boolean field is required');
    }
    const result = await streamCoordinator.toggleLiveSource(
      req.params.sourceId,
      req.body.is_active
    );
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/stream/sources/:sourceId/sync
 */
export async function syncLiveSource(req, res, next) {
  try {
    const result = await streamCoordinator.syncLiveSource(req.params.sourceId);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/stream/sources/:sourceId
 */
export async function deleteLiveSource(req, res, next) {
  try {
    const result = await streamCoordinator.deleteLiveSource(req.params.sourceId);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/stream/ask
 */
export async function askStreamQuestion(req, res, next) {
  try {
    const result = await streamCoordinator.askStreamQuestion(req.body || {});
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export default {
  getStreamHistory,
  deleteStreamHistory,
  startStream,
  pauseStream,
  resumeStream,
  resetStream,
  getStreamStatus,
  getStreamMetrics,
  getStreamCategories,
  triggerSpike,
  ingestLiveEvents,
  listLiveEvents,
  listLiveSources,
  createLiveSource,
  toggleLiveSource,
  syncLiveSource,
  deleteLiveSource,
  askStreamQuestion,
};
