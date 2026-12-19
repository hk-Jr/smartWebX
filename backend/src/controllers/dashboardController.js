import * as ragService from '../services/ragService.js';

/**
 * GET /api/dashboard/stats
 */
export async function getDashboardStats(_req, res, next) {
  try {
    const stats = await ragService.getDashboardStats();
    return res.status(200).json(stats);
  } catch (err) {
    return next(err);
  }
}

export default {
  getDashboardStats,
};
