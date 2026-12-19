import * as ragService from '../services/ragService.js';

/**
 * GET /api/settings
 */
export async function getSettings(_req, res, next) {
  try {
    const result = await ragService.getSettings();
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * PUT /api/settings
 */
export async function updateSettings(req, res, next) {
  try {
    const result = await ragService.updateSettings(req.body || {});
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/settings/ollama-models
 */
export async function getOllamaModels(req, res, next) {
  try {
    const result = await ragService.getOllamaModels(req.query?.ollama_url);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export default {
  getSettings,
  updateSettings,
  getOllamaModels,
};
