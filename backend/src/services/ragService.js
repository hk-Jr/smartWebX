import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHttpError } from '../middleware/errorHandler.js';
import {
  Conversation,
  DEFAULT_SYSTEM_SETTINGS,
  Document,
  DocumentChunk,
  LiveEvent,
  Message,
  StreamLog,
  SystemSetting,
} from '../models/index.js';
import * as aiClient from './aiClient.js';
import { buildLiveDbContext } from './streamCoordinator.js';

const OPERATIONAL_HINT_REGEX =
  /\b(live|stream|event|events|order|orders|velocity|spike|phase|telemetry|inventory|sensor|gpu|feed|database|anomaly|surging|dormant)\b/i;

function toIso(dateVal) {
  if (!dateVal) return null;
  const d = dateVal instanceof Date ? dateVal : new Date(dateVal);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function serializeDocument(doc) {
  return {
    id: String(doc._id),
    filename: doc.filename,
    original_name: doc.originalName,
    file_type: doc.fileType,
    file_size: doc.fileSize,
    status: doc.status,
    error_message: doc.errorMessage ?? null,
    total_pages: doc.totalPages ?? 1,
    total_chunks: doc.totalChunks ?? 0,
    total_characters: doc.totalCharacters ?? 0,
    uploaded_at: toIso(doc.uploadedAt) || toIso(doc.createdAt),
    processed_at: toIso(doc.processedAt),
  };
}

function serializeChunk(chunk) {
  return {
    id: String(chunk._id),
    chunk_index: chunk.chunkIndex,
    page_number: chunk.pageNumber,
    content: chunk.content,
    token_count: chunk.tokenCount,
    vector_id: chunk.vectorId,
  };
}

function serializeMessage(msg) {
  return {
    id: String(msg._id),
    conversation_id: msg.conversationId,
    role: msg.role,
    content: msg.content,
    citations: Array.isArray(msg.citations) ? msg.citations : [],
    model_used: msg.modelUsed ?? null,
    created_at: toIso(msg.createdAt),
  };
}

function serializeConversation(conv, messages = []) {
  return {
    id: String(conv._id),
    title: conv.title,
    created_at: toIso(conv.createdAt),
    updated_at: toIso(conv.updatedAt),
    messages,
  };
}

function coerceSettingValue(key, rawValue) {
  if (rawValue === undefined || rawValue === null) {
    return DEFAULT_SYSTEM_SETTINGS[key];
  }
  if (key === 'chunk_size' || key === 'chunk_overlap' || key === 'top_k') {
    const parsed = Number.parseInt(String(rawValue), 10);
    return Number.isFinite(parsed) ? parsed : DEFAULT_SYSTEM_SETTINGS[key];
  }
  if (key === 'similarity_threshold') {
    const parsed = Number.parseFloat(String(rawValue));
    return Number.isFinite(parsed) ? parsed : DEFAULT_SYSTEM_SETTINGS[key];
  }
  return String(rawValue);
}

/**
 * Load raw runtime settings from MongoDB `SystemSetting` merged with defaults.
 * Note: contains raw API keys for server-side forwarding to `ai-service` only.
 */
export async function getRuntimeSettingsRaw() {
  const rows = await SystemSetting.find({}).lean();
  const merged = { ...DEFAULT_SYSTEM_SETTINGS };

  for (const row of rows) {
    if (row.key in DEFAULT_SYSTEM_SETTINGS) {
      merged[row.key] = coerceSettingValue(row.key, row.value);
    }
  }
  return merged;
}

function formatMaskedSettings(raw) {
  const geminiKey = String(raw.gemini_api_key || '').trim();
  const openaiKey = String(raw.openai_api_key || '').trim();

  return {
    llm_provider: raw.llm_provider,
    llm_model: raw.llm_model,
    embedding_provider: raw.embedding_provider,
    embedding_model: raw.embedding_model,
    chunk_size: raw.chunk_size,
    chunk_overlap: raw.chunk_overlap,
    top_k: raw.top_k,
    similarity_threshold: raw.similarity_threshold,
    has_gemini_key: geminiKey.length > 5,
    has_openai_key: openaiKey.length > 5,
    ollama_base_url: raw.ollama_base_url,
  };
}

export async function getSettings() {
  const raw = await getRuntimeSettingsRaw();
  return formatMaskedSettings(raw);
}

export async function updateSettings(updates = {}) {
  const ops = [];

  const queueUpsert = (key, value) => {
    ops.push(
      SystemSetting.findOneAndUpdate(
        { key },
        { $set: { value } },
        { upsert: true, new: true }
      )
    );
  };

  if (updates.llm_provider !== undefined && updates.llm_provider !== null) {
    const provider = String(updates.llm_provider).trim();
    if (!['smart_local', 'gemini', 'openai', 'ollama'].includes(provider)) {
      throw createHttpError(400, `Unsupported llm_provider: ${provider}`);
    }
    queueUpsert('llm_provider', provider);
  }

  if (updates.llm_model !== undefined && updates.llm_model !== null) {
    queueUpsert('llm_model', String(updates.llm_model).trim());
  }

  if (updates.embedding_provider !== undefined && updates.embedding_provider !== null) {
    const embProvider = String(updates.embedding_provider).trim();
    if (!['chroma_default', 'gemini', 'openai'].includes(embProvider)) {
      throw createHttpError(400, `Unsupported embedding_provider: ${embProvider}`);
    }
    queueUpsert('embedding_provider', embProvider);
  }

  if (updates.embedding_model !== undefined && updates.embedding_model !== null) {
    queueUpsert('embedding_model', String(updates.embedding_model).trim());
  }

  if (updates.chunk_size !== undefined && updates.chunk_size !== null) {
    const val = Number.parseInt(String(updates.chunk_size), 10);
    if (!Number.isFinite(val) || val < 100 || val > 4000) {
      throw createHttpError(400, 'chunk_size must be between 100 and 4000');
    }
    queueUpsert('chunk_size', val);
  }

  if (updates.chunk_overlap !== undefined && updates.chunk_overlap !== null) {
    const val = Number.parseInt(String(updates.chunk_overlap), 10);
    if (!Number.isFinite(val) || val < 0 || val > 1000) {
      throw createHttpError(400, 'chunk_overlap must be between 0 and 1000');
    }
    queueUpsert('chunk_overlap', val);
  }

  if (updates.top_k !== undefined && updates.top_k !== null) {
    const val = Number.parseInt(String(updates.top_k), 10);
    if (!Number.isFinite(val) || val < 1 || val > 20) {
      throw createHttpError(400, 'top_k must be between 1 and 20');
    }
    queueUpsert('top_k', val);
  }

  if (updates.similarity_threshold !== undefined && updates.similarity_threshold !== null) {
    const val = Number.parseFloat(String(updates.similarity_threshold));
    if (!Number.isFinite(val) || val < 0 || val > 1) {
      throw createHttpError(400, 'similarity_threshold must be between 0.0 and 1.0');
    }
    queueUpsert('similarity_threshold', val);
  }

  // Ignore empty/whitespace secrets so saving other settings never wipes saved API keys.
  if (typeof updates.gemini_api_key === 'string' && updates.gemini_api_key.trim().length > 0) {
    queueUpsert('gemini_api_key', updates.gemini_api_key.trim());
  }
  if (typeof updates.openai_api_key === 'string' && updates.openai_api_key.trim().length > 0) {
    queueUpsert('openai_api_key', updates.openai_api_key.trim());
  }

  if (updates.ollama_base_url !== undefined && updates.ollama_base_url !== null) {
    queueUpsert('ollama_base_url', String(updates.ollama_base_url).trim());
  }

  if (ops.length > 0) {
    await Promise.all(ops);
  }

  return getSettings();
}

export async function getOllamaModels(overrideUrl) {
  const runtime = await getRuntimeSettingsRaw();
  const targetUrl =
    (overrideUrl && String(overrideUrl).trim()) || runtime.ollama_base_url;
  return aiClient.getOllamaModels(targetUrl);
}

async function processSingleDocument(doc, runtime) {
  doc.status = 'processing';
  doc.errorMessage = null;
  await doc.save();

  try {
    await fs.access(doc.filePath);

    const ingestResp = await aiClient.ingestDocumentToAi({
      filePath: doc.filePath,
      documentId: String(doc._id),
      originalName: doc.originalName,
      fileType: doc.fileType,
      chunkSize: runtime.chunk_size,
      chunkOverlap: runtime.chunk_overlap,
      embeddingProvider: runtime.embedding_provider,
      embeddingModel: runtime.embedding_model,
      geminiKey: runtime.gemini_api_key,
      openaiKey: runtime.openai_api_key,
    });

    await DocumentChunk.deleteMany({ documentId: String(doc._id) });

    const chunkDocs = (ingestResp?.chunks || []).map((chunk) => ({
      _id: crypto.randomUUID(),
      documentId: String(doc._id),
      chunkIndex: chunk.chunk_index,
      pageNumber: chunk.page_number,
      content: chunk.content,
      tokenCount: chunk.token_count,
      vectorId: chunk.vector_id,
    }));

    if (chunkDocs.length > 0) {
      await DocumentChunk.insertMany(chunkDocs);
    }

    doc.status = 'indexed';
    doc.errorMessage = null;
    doc.totalPages = Number(ingestResp?.total_pages ?? 1);
    doc.totalCharacters = Number(ingestResp?.total_characters ?? 0);
    doc.totalChunks = Number(ingestResp?.total_chunks ?? chunkDocs.length);
    doc.processedAt = new Date();
    await doc.save();
    return true;
  } catch (err) {
    doc.status = 'error';
    doc.errorMessage = err?.message || 'Document ingestion failed';
    await doc.save();
    return false;
  }
}

export async function uploadDocuments(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw createHttpError(400, 'At least one file is required for upload');
  }

  const runtime = await getRuntimeSettingsRaw();
  const createdDocs = [];

  for (const file of files) {
    const ext = path.extname(file.originalname || file.filename || '').toLowerCase();
    const doc = await Document.create({
      _id: file.documentId || crypto.randomUUID(),
      filename: file.filename || path.basename(file.path),
      originalName: file.originalname || file.filename,
      fileType: ext || '.txt',
      fileSize: Number(file.size || 0),
      filePath: file.path,
      status: 'pending',
    });

    await processSingleDocument(doc, runtime);
    createdDocs.push(serializeDocument(doc));
  }

  return createdDocs;
}

export async function listDocuments({ skip = 0, limit = 100 } = {}) {
  const safeSkip = Math.max(0, Number.parseInt(String(skip ?? 0), 10) || 0);
  const parsedLimit = Number.parseInt(String(limit ?? 100), 10) || 100;
  const safeLimit = Math.max(1, Math.min(500, parsedLimit));

  const docs = await Document.find({})
    .sort({ uploadedAt: -1 })
    .skip(safeSkip)
    .limit(safeLimit)
    .lean();

  return docs.map(serializeDocument);
}

export async function getDocumentDetail(documentId) {
  const doc = await Document.findById(documentId).lean();
  if (!doc) {
    throw createHttpError(404, 'Document not found.');
  }

  const chunks = await DocumentChunk.find({ documentId: String(documentId) })
    .sort({ chunkIndex: 1 })
    .lean();

  return {
    ...serializeDocument(doc),
    chunks: chunks.map(serializeChunk),
  };
}

export async function deleteDocument(documentId) {
  const doc = await Document.findById(documentId);
  if (!doc) {
    throw createHttpError(404, 'Document not found.');
  }

  if (doc.filePath) {
    await fs.unlink(doc.filePath).catch((err) => {
      if (err?.code !== 'ENOENT') {
        console.warn(`[ragService] Failed to remove uploaded file ${doc.filePath}:`, err.message);
      }
    });
  }

  await aiClient.deleteDocumentVectors(documentId).catch((err) => {
    if (err?.status !== 503) {
      throw err;
    }
    console.warn(`[ragService] AI service unavailable deleting vectors for doc ${documentId}`);
  });

  await Promise.all([
    DocumentChunk.deleteMany({ documentId: String(documentId) }),
    Document.deleteOne({ _id: String(documentId) }),
  ]);

  return {
    message: 'Document deleted successfully',
    document_id: String(documentId),
  };
}

export async function reprocessDocument(documentId) {
  const doc = await Document.findById(documentId);
  if (!doc) {
    throw createHttpError(404, 'Document not found.');
  }

  const runtime = await getRuntimeSettingsRaw();
  const ok = await processSingleDocument(doc, runtime);
  if (!ok) {
    throw createHttpError(500, `Reprocessing failed: ${doc.errorMessage}`);
  }

  return serializeDocument(doc);
}

export async function getDocumentStatus(documentId) {
  const doc = await Document.findById(documentId).lean();
  if (!doc) {
    throw createHttpError(404, 'Document not found.');
  }

  return {
    id: String(doc._id),
    status: doc.status,
    error_message: doc.errorMessage ?? null,
    total_chunks: doc.totalChunks ?? 0,
  };
}

function normalizeSourceTypeFilter(rawFilter) {
  if (!rawFilter || rawFilter === 'all') return 'all';
  if (rawFilter === '__live_stream__' || rawFilter === 'live_stream') return 'live_stream';
  if (rawFilter === '__documents__' || rawFilter === 'document') return 'document';
  return String(rawFilter);
}

export async function askQuestion({
  question,
  conversation_id,
  top_k,
  similarity_threshold,
  document_ids,
  provider,
  model,
  source_type_filter,
} = {}) {
  const trimmedQuestion = String(question ?? '').trim();
  if (!trimmedQuestion) {
    throw createHttpError(400, 'question must not be empty');
  }

  let conversation = null;
  if (conversation_id) {
    conversation = await Conversation.findById(conversation_id);
  }
  if (!conversation) {
    const autoTitle =
      trimmedQuestion.length > 40 ? `${trimmedQuestion.slice(0, 40)}...` : trimmedQuestion;
    conversation = await Conversation.create({
      _id: crypto.randomUUID(),
      title: autoTitle,
    });
  }

  const userMessage = await Message.create({
    _id: crypto.randomUUID(),
    conversationId: String(conversation._id),
    role: 'user',
    content: trimmedQuestion,
  });

  const runtime = await getRuntimeSettingsRaw();
  const effectiveProvider = provider || runtime.llm_provider || 'smart_local';
  const effectiveModel =
    provider && provider !== runtime.llm_provider && !model
      ? undefined
      : model || runtime.llm_model;
  const effectiveTopK = top_k ? Number(top_k) : runtime.top_k || 4;
  const effectiveThreshold =
    similarity_threshold !== undefined && similarity_threshold !== null
      ? Number(similarity_threshold)
      : runtime.similarity_threshold;
  const sourceFilter = normalizeSourceTypeFilter(source_type_filter);
  const docIds = Array.isArray(document_ids) && document_ids.length > 0 ? document_ids : null;

  let liveDbContext = '';
  if (sourceFilter === 'live_stream') {
    liveDbContext = await buildLiveDbContext(12);
  } else if (sourceFilter === 'all') {
    const [hasLiveEvent, hasStreamLog] = await Promise.all([
      LiveEvent.exists({}),
      StreamLog.exists({}),
    ]);
    if (hasLiveEvent || hasStreamLog) {
      let shouldAttachLive = OPERATIONAL_HINT_REGEX.test(trimmedQuestion);
      if (!shouldAttachLive) {
        const probe = await aiClient
          .searchVectors({
            query: trimmedQuestion,
            topK: effectiveTopK,
            similarityThreshold: effectiveThreshold,
            documentIds: docIds,
            sourceTypeFilter: 'all',
            embeddingProvider: runtime.embedding_provider,
            embeddingModel: runtime.embedding_model,
            geminiKey: runtime.gemini_api_key,
            openaiKey: runtime.openai_api_key,
          })
          .catch(() => null);
        shouldAttachLive = Boolean(
          probe?.results?.some((c) => c.source_type === 'live_stream')
        );
      }
      if (shouldAttachLive) {
        liveDbContext = await buildLiveDbContext(12);
      }
    }
  }

  const started = Date.now();
  const ragResp = await aiClient.generateRagAnswer({
    question: trimmedQuestion,
    topK: effectiveTopK,
    similarityThreshold: effectiveThreshold,
    documentIds: docIds,
    sourceTypeFilter: sourceFilter,
    provider: effectiveProvider,
    model: effectiveModel,
    embeddingProvider: runtime.embedding_provider,
    embeddingModel: runtime.embedding_model,
    geminiKey: runtime.gemini_api_key,
    openaiKey: runtime.openai_api_key,
    ollamaUrl: runtime.ollama_base_url,
    liveDbContext: liveDbContext || undefined,
  });

  const latencyMs = ragResp?.latency_ms ?? Number((Date.now() - started).toFixed(2));
  const citations = Array.isArray(ragResp?.citations) ? ragResp.citations : [];

  const assistantMessage = await Message.create({
    _id: crypto.randomUUID(),
    conversationId: String(conversation._id),
    role: 'assistant',
    content: ragResp.answer,
    citations,
    modelUsed: ragResp.model_used || null,
  });

  conversation.updatedAt = new Date();
  await conversation.save();

  return {
    conversation_id: String(conversation._id),
    user_message_id: String(userMessage._id),
    assistant_message_id: String(assistantMessage._id),
    answer: ragResp.answer,
    citations,
    latency_ms: latencyMs,
    model_used: ragResp.model_used,
  };
}

export async function listConversations() {
  const conversations = await Conversation.find({}).sort({ updatedAt: -1 }).lean();
  return conversations.map((conv) => serializeConversation(conv, []));
}

export async function getConversation(conversationId) {
  const conversation = await Conversation.findById(conversationId).lean();
  if (!conversation) {
    throw createHttpError(404, 'Conversation not found');
  }

  const messages = await Message.find({ conversationId: String(conversationId) })
    .sort({ createdAt: 1 })
    .lean();

  return serializeConversation(conversation, messages.map(serializeMessage));
}

export async function createConversation({ title } = {}) {
  const cleanTitle =
    typeof title === 'string' && title.trim() ? title.trim() : 'New Conversation';
  const conv = await Conversation.create({
    _id: crypto.randomUUID(),
    title: cleanTitle,
  });
  return serializeConversation(conv, []);
}

export async function deleteConversation(conversationId) {
  const conv = await Conversation.findById(conversationId);
  if (!conv) {
    throw createHttpError(404, 'Conversation not found');
  }

  await Promise.all([
    Message.deleteMany({ conversationId: String(conversationId) }),
    Conversation.deleteOne({ _id: String(conversationId) }),
  ]);

  return {
    message: 'Conversation deleted',
    conversation_id: String(conversationId),
  };
}

export async function clearConversations() {
  await Promise.all([Message.deleteMany({}), Conversation.deleteMany({})]);
  return { message: 'All conversations cleared' };
}

export async function vectorSearch({
  query,
  top_k = 5,
  similarity_threshold = 0.0,
  document_ids = null,
  source_type_filter = 'all',
} = {}) {
  const trimmedQuery = String(query ?? '').trim();
  if (!trimmedQuery) {
    throw createHttpError(400, 'query must not be empty');
  }

  const runtime = await getRuntimeSettingsRaw();
  const docIds = Array.isArray(document_ids) && document_ids.length > 0 ? document_ids : null;

  return aiClient.searchVectors({
    query: trimmedQuery,
    topK: Number(top_k) || 5,
    similarityThreshold:
      similarity_threshold !== undefined && similarity_threshold !== null
        ? Number(similarity_threshold)
        : 0.0,
    documentIds: docIds,
    sourceTypeFilter: normalizeSourceTypeFilter(source_type_filter),
    embeddingProvider: runtime.embedding_provider,
    embeddingModel: runtime.embedding_model,
    geminiKey: runtime.gemini_api_key,
    openaiKey: runtime.openai_api_key,
  });
}

export async function getDashboardStats() {
  const [
    totalDocuments,
    processedDocuments,
    failedDocuments,
    processingDocuments,
    totalChunks,
    totalQuestionsAsked,
    totalConversations,
    recentDocsRaw,
    recentUserMsgsRaw,
  ] = await Promise.all([
    Document.countDocuments({}),
    Document.countDocuments({ status: 'indexed' }),
    Document.countDocuments({ status: 'error' }),
    Document.countDocuments({ status: { $in: ['pending', 'processing'] } }),
    DocumentChunk.countDocuments({}),
    Message.countDocuments({ role: 'user' }),
    Conversation.countDocuments({}),
    Document.find({}).sort({ uploadedAt: -1 }).limit(5).lean(),
    Message.find({ role: 'user' }).sort({ createdAt: -1 }).limit(5).lean(),
  ]);

  const recentDocuments = recentDocsRaw.map(serializeDocument);

  const docActivities = recentDocsRaw.map((doc) => ({
    id: `doc_${doc._id}`,
    type: 'document_upload',
    title: doc.originalName,
    timestamp: toIso(doc.uploadedAt) || toIso(doc.createdAt),
    status: doc.status,
    details: `${doc.totalChunks ?? 0} chunks · ${doc.totalPages ?? 1} pages`,
  }));

  const msgActivities = recentUserMsgsRaw.map((msg) => ({
    id: `msg_${msg._id}`,
    type: 'question_asked',
    title: msg.content.length > 80 ? `${msg.content.slice(0, 80)}...` : msg.content,
    timestamp: toIso(msg.createdAt),
    status: 'completed',
    details: null,
  }));

  const recentActivity = [...docActivities, ...msgActivities]
    .sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime())
    .slice(0, 10);

  return {
    total_documents: totalDocuments,
    processed_documents: processedDocuments,
    failed_documents: failedDocuments,
    processing_documents: processingDocuments,
    total_chunks: totalChunks,
    total_questions_asked: totalQuestionsAsked,
    total_conversations: totalConversations,
    recent_documents: recentDocuments,
    recent_activity: recentActivity,
  };
}

export default {
  getRuntimeSettingsRaw,
  getSettings,
  updateSettings,
  getOllamaModels,
  uploadDocuments,
  listDocuments,
  getDocumentDetail,
  deleteDocument,
  reprocessDocument,
  getDocumentStatus,
  askQuestion,
  listConversations,
  getConversation,
  createConversation,
  deleteConversation,
  clearConversations,
  vectorSearch,
  getDashboardStats,
};
