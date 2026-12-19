import * as ragService from '../services/ragService.js';

/**
 * POST /api/chat/ask
 */
export async function askQuestion(req, res, next) {
  try {
    const result = await ragService.askQuestion(req.body || {});
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/chat/conversations
 */
export async function listConversations(_req, res, next) {
  try {
    const result = await ragService.listConversations();
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/chat/conversations/:conversationId
 */
export async function getConversation(req, res, next) {
  try {
    const result = await ragService.getConversation(req.params.conversationId);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/chat/conversations
 */
export async function createConversation(req, res, next) {
  try {
    const result = await ragService.createConversation(req.body || {});
    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/chat/conversations/:conversationId
 */
export async function deleteConversation(req, res, next) {
  try {
    const result = await ragService.deleteConversation(req.params.conversationId);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/chat/conversations
 */
export async function clearConversations(_req, res, next) {
  try {
    const result = await ragService.clearConversations();
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export default {
  askQuestion,
  listConversations,
  getConversation,
  createConversation,
  deleteConversation,
  clearConversations,
};
