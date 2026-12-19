import * as ragService from '../services/ragService.js';

/**
 * POST /api/search
 */
export async function vectorSearch(req, res, next) {
  try {
    const result = await ragService.vectorSearch(req.body || {});
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export default {
  vectorSearch,
};
