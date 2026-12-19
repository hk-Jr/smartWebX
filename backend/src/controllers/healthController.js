import { getDatabaseStatus } from '../config/db.js';
import { getAiServiceHealth } from '../services/aiClient.js';

/**
 * Composite readiness endpoint aggregating Express, MongoDB, and upstream AI service status.
 * Returns HTTP 200 when both MongoDB is connected and AI service is reachable with loaded models;
 * otherwise returns HTTP 503 with partial component statuses (`status: 'degraded'`).
 */
export async function getHealth(_req, res, next) {
  try {
    const mongodb = getDatabaseStatus();
    const aiHealth = await getAiServiceHealth();

    const aiService = {
      reachable: Boolean(aiHealth?.reachable),
      status: aiHealth?.status || 'down',
      modelLoaded: Boolean(aiHealth?.modelLoaded),
      stage1: aiHealth?.stage1 ?? null,
      stage2: aiHealth?.stage2 ?? null,
      ...(aiHealth?.error ? { error: aiHealth.error } : {}),
    };

    const isHealthy = Boolean(
      mongodb?.connected && aiService.reachable && aiService.modelLoaded
    );

    const payload = {
      status: isHealthy ? 'ok' : 'degraded',
      service: 'backend',
      timestamp: new Date().toISOString(),
      services: {
        express: {
          status: 'ok',
          uptimeSec: Number(process.uptime().toFixed(2)),
        },
        mongodb,
        aiService,
      },
    };

    return res.status(isHealthy ? 200 : 503).json(payload);
  } catch (err) {
    return next(err);
  }
}

export default {
  getHealth,
};
