import { createHttpError } from '../middleware/errorHandler.js';
import { Session, StreamLog } from '../models/index.js';
import {
  buildSessionLookupFilter,
  ensureSession,
} from '../services/telemetryService.js';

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

function serializeLeanDoc(doc) {
  if (!doc) return null;
  return {
    ...doc,
    id: String(doc._id),
  };
}

/**
 * POST /api/sessions — Create a new active telemetry session in MongoDB.
 */
export async function createSession(req, res, next) {
  try {
    const rawLabel = req.body?.label;
    const label =
      typeof rawLabel === 'string' && rawLabel.trim()
        ? rawLabel.trim()
        : undefined;
    const requestedSessionId =
      typeof req.body?.sessionId === 'string' && req.body.sessionId.trim()
        ? req.body.sessionId.trim()
        : undefined;

    const session = await ensureSession({
      sessionId: requestedSessionId,
      label,
    });
    return res.status(201).json(session);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/sessions?limit=20 — List recent telemetry sessions newest first.
 */
export async function listSessions(req, res, next) {
  try {
    const limit = parseBoundedInt(req.query?.limit, 20, 1, 100);
    const sessions = await Session.find({})
      .sort({ startedAt: -1, createdAt: -1 })
      .limit(limit)
      .lean();

    return res.status(200).json(sessions.map(serializeLeanDoc));
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/sessions/:sessionId?limit=120 — Return session metadata plus chronological logs (oldest -> newest).
 */
export async function getSessionDetail(req, res, next) {
  try {
    const filter = buildSessionLookupFilter(req.params.sessionId);
    if (!filter) {
      throw createHttpError(400, 'Invalid sessionId');
    }

    const sessionDoc = await Session.findOne(filter).lean();
    if (!sessionDoc) {
      throw createHttpError(404, 'Session not found');
    }

    const limit = parseBoundedInt(req.query?.limit, 120, 1, 500);
    const recentLogsDesc = await StreamLog.find({
      sessionId: { $in: [sessionDoc.sessionId, String(sessionDoc._id)] },
    })
      .sort({ timestamp: -1, createdAt: -1 })
      .limit(limit)
      .lean();

    const logs = recentLogsDesc.reverse().map((log) => ({
      ...log,
      id: String(log._id),
      logId: String(log._id),
    }));

    return res.status(200).json({
      session: serializeLeanDoc(sessionDoc),
      logs,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * PATCH /api/sessions/:sessionId/end — Mark an active telemetry session as ended.
 */
export async function endSession(req, res, next) {
  try {
    const filter = buildSessionLookupFilter(req.params.sessionId);
    if (!filter) {
      throw createHttpError(400, 'Invalid sessionId');
    }

    const session = await Session.findOneAndUpdate(
      filter,
      { $set: { status: 'ended', endedAt: new Date() } },
      { new: true }
    );

    if (!session) {
      throw createHttpError(404, 'Session not found');
    }

    return res.status(200).json(session);
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/sessions/:sessionId — Delete session and cascade delete its StreamLog records.
 */
export async function deleteSession(req, res, next) {
  try {
    const filter = buildSessionLookupFilter(req.params.sessionId);
    if (!filter) {
      throw createHttpError(400, 'Invalid sessionId');
    }

    const session = await Session.findOne(filter);
    if (!session) {
      throw createHttpError(404, 'Session not found');
    }

    const [logsResult] = await Promise.all([
      StreamLog.deleteMany({
        sessionId: { $in: [session.sessionId, String(session._id)] },
      }),
      Session.deleteOne({ _id: session._id }),
    ]);

    return res.status(200).json({
      message: 'Session deleted',
      deleted: true,
      sessionId: session.sessionId,
      deletedLogsCount: logsResult?.deletedCount ?? 0,
    });
  } catch (err) {
    return next(err);
  }
}

export default {
  createSession,
  listSessions,
  getSessionDetail,
  endSession,
  deleteSession,
};
