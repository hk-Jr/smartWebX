import { openAsBlob } from 'node:fs';
import axios from 'axios';
import { WebSocket } from 'ws';
import { env } from '../config/env.js';
import { STREAM_PHASES, createPhaseZeroMap } from '../constants/streamPhases.js';
import { createHttpError } from '../middleware/errorHandler.js';

const HEALTH_TIMEOUT_MS = 2000;
const LONG_AI_TIMEOUT_MS = Math.max(env.aiServiceTimeoutMs, 120000);

export const aiHttpClient = axios.create({
  baseURL: env.aiServiceUrl,
  timeout: env.aiServiceTimeoutMs,
});

function toFiniteNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function normalizeNumericMap(rawMap) {
  const normalized = {};
  if (!rawMap || typeof rawMap !== 'object') {
    return normalized;
  }
  for (const [key, value] of Object.entries(rawMap)) {
    normalized[key] = toFiniteNumber(value, 0);
  }
  return normalized;
}

function toStringArray(value) {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

function formatErrorDetail(rawDetail, fallbackMessage) {
  if (typeof rawDetail === 'string' && rawDetail.trim()) {
    return rawDetail.trim();
  }
  if (Array.isArray(rawDetail) && rawDetail.length > 0) {
    return rawDetail
      .map((item) => (typeof item === 'string' ? item : item?.msg || JSON.stringify(item)))
      .join('; ');
  }
  if (rawDetail && typeof rawDetail === 'object') {
    return JSON.stringify(rawDetail);
  }
  return fallbackMessage || 'Upstream AI service request failed';
}

function toUpstreamHttpError(err) {
  if (err?.status && err?.statusCode && err?.expose !== undefined) {
    return err;
  }
  if (err?.response) {
    const status = err.response.status >= 400 && err.response.status <= 599 ? err.response.status : 502;
    const data = err.response.data;
    const detail = formatErrorDetail(data?.detail ?? data?.error ?? data?.message, err.message);
    return createHttpError(status, detail);
  }
  if (err?.code === 'ECONNABORTED' || err?.code === 'ETIMEDOUT') {
    return createHttpError(504, `AI service request timed out: ${err.message}`);
  }
  return createHttpError(503, `AI service unavailable: ${err?.message || 'connection failed'}`);
}

function omitUndefined(obj) {
  const cleaned = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

/**
 * Query upstream AI service health with a strict 2000ms timeout.
 * Never throws; returns structured availability metadata for `/api/health`.
 */
export async function getAiServiceHealth() {
  try {
    const { data } = await aiHttpClient.get('/health', { timeout: HEALTH_TIMEOUT_MS });
    const classes = Array.isArray(data?.classes) ? data.classes : [...STREAM_PHASES];
    return {
      reachable: true,
      status: data?.status || 'ok',
      modelLoaded: Boolean(data?.model_loaded),
      stage1: data?.stage1_processor || 'StreamFeaturePreprocessor',
      stage2: data?.stage2_model || 'StreamPhaseClassifier + SmartX RAG',
      classes,
    };
  } catch (err) {
    return {
      reachable: false,
      status: 'down',
      modelLoaded: false,
      stage1: null,
      stage2: null,
      classes: [],
      error: err?.message || 'AI service unreachable',
    };
  }
}

/**
 * Normalize a snake_case AI stream inference response into canonical camelCase fields.
 * @param {Record<string, unknown>} data
 */
export function normalizeAiAnalysis(data) {
  const raw = data && typeof data === 'object' ? data : {};
  const rawProbs = raw.probabilities && typeof raw.probabilities === 'object' ? raw.probabilities : {};
  const probabilities = createPhaseZeroMap();

  for (const phase of STREAM_PHASES) {
    probabilities[phase] = toFiniteNumber(rawProbs[phase], 0);
  }
  for (const [phase, value] of Object.entries(rawProbs)) {
    if (!(phase in probabilities)) {
      probabilities[phase] = toFiniteNumber(value, 0);
    }
  }

  return {
    activeStream: Boolean(raw.active_stream ?? raw.activeStream ?? false),
    dominantPhase: raw.dominant_phase ?? raw.dominantPhase ?? null,
    confidence: Math.max(0, Math.min(1, toFiniteNumber(raw.confidence, 0))),
    probabilities,
    categoryVelocities: normalizeNumericMap(raw.category_velocities ?? raw.categoryVelocities),
    categoryShares: normalizeNumericMap(raw.category_shares ?? raw.categoryShares),
    surgingCategories: toStringArray(raw.surging_categories ?? raw.surgingCategories),
    dormantCategories: toStringArray(raw.dormant_categories ?? raw.dormantCategories),
    totalVelocity: toFiniteNumber(raw.total_velocity ?? raw.totalVelocity, 0),
    totalOrders: Math.max(0, Math.trunc(toFiniteNumber(raw.total_orders ?? raw.totalOrders, 0))),
    narrative: raw.narrative ?? null,
    vectorId: raw.vector_id ?? raw.vectorId ?? null,
    aiInferenceMs: toFiniteNumber(raw.inference_ms ?? raw.aiInferenceMs ?? raw.inferenceMs, 0),
    stage1Processor: String(
      raw.stage1_processor ?? raw.stage1Processor ?? 'StreamFeaturePreprocessor'
    ),
    stage2Model: String(
      raw.stage2_model ?? raw.stage2Model ?? 'StreamPhaseClassifier + SmartX RAG'
    ),
  };
}

/**
 * Persistent 1-to-1 WebSocket tunnel to the AI service `/ws/analyze` endpoint
 * enforcing handshake deduplication, single-frame-in-flight locking (429), and timeouts.
 */
export class AiFrameTunnel {
  constructor({
    wsUrl = env.aiServiceWsUrl,
    timeoutMs = env.aiServiceTimeoutMs,
    WebSocketImpl = WebSocket,
  } = {}) {
    this.wsUrl = wsUrl;
    this.timeoutMs = timeoutMs;
    this.WebSocketImpl = WebSocketImpl;
    this.ws = null;
    this.connectPromise = null;
    this.connectReject = null;
    this.pendingRequest = null;
    this.closed = false;
  }

  /**
   * Establish or reuse the single upstream WebSocket connection.
   * Concurrent callers share the in-progress handshake promise.
   */
  ensureConnected() {
    if (this.closed) {
      return Promise.reject(createHttpError(503, 'AI frame tunnel is closed'));
    }

    const openState = this.WebSocketImpl.OPEN ?? 1;
    if (this.ws && this.ws.readyState === openState) {
      return Promise.resolve(this.ws);
    }

    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = new Promise((resolve, reject) => {
      let settled = false;
      let ws;

      const finishConnectError = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        this.connectPromise = null;
        this.connectReject = null;
        if (this.ws === ws) {
          this.ws = null;
        }
        reject(err);
      };

      this.connectReject = finishConnectError;

      const connectTimer = setTimeout(() => {
        try {
          ws?.close?.();
        } catch {
          // Ignore close errors during connect timeout cleanup.
        }
        finishConnectError(
          createHttpError(504, `Timed out connecting to AI stream endpoint (${this.wsUrl})`)
        );
      }, this.timeoutMs);

      try {
        ws = new this.WebSocketImpl(this.wsUrl);
      } catch (err) {
        finishConnectError(createHttpError(503, `Failed to initialize AI WebSocket: ${err.message}`));
        return;
      }

      const handleOpen = () => {
        if (settled) return;
        if (this.closed) {
          try {
            ws.close?.(1000, 'Tunnel closed');
          } catch {
            // Ignore close errors.
          }
          finishConnectError(createHttpError(503, 'AI frame tunnel closed during handshake'));
          return;
        }
        settled = true;
        clearTimeout(connectTimer);
        this.ws = ws;
        this.connectPromise = null;
        this.connectReject = null;
        resolve(ws);
      };

      const handleMessage = (rawData) => {
        let parsed;
        try {
          const text = Buffer.isBuffer(rawData)
            ? rawData.toString('utf8')
            : rawData instanceof ArrayBuffer
              ? Buffer.from(rawData).toString('utf8')
              : String(rawData);
          parsed = JSON.parse(text);
        } catch (err) {
          if (this.pendingRequest) {
            this.pendingRequest.cancel(
              createHttpError(502, `Invalid JSON response from AI service: ${err.message}`)
            );
          }
          return;
        }

        if (parsed?.type === 'pong') {
          return;
        }

        if (!this.pendingRequest) {
          return;
        }

        const pending = this.pendingRequest;
        if (parsed?.error) {
          const code = Number.isInteger(parsed.code) ? parsed.code : 500;
          pending.cancel(createHttpError(code, String(parsed.error)));
          return;
        }

        pending.complete(normalizeAiAnalysis(parsed));
      };

      const handleError = (err) => {
        const message = err?.message || 'Upstream AI WebSocket error';
        if (!settled) {
          finishConnectError(createHttpError(503, message));
          return;
        }
        if (this.pendingRequest) {
          this.pendingRequest.cancel(createHttpError(502, message));
        }
      };

      const handleClose = (code) => {
        if (this.ws === ws) {
          this.ws = null;
        }
        if (!settled) {
          finishConnectError(
            createHttpError(503, `Upstream AI WebSocket closed before ready (${code ?? 1006})`)
          );
          return;
        }
        if (this.pendingRequest) {
          this.pendingRequest.cancel(
            createHttpError(503, `Upstream AI WebSocket closed (${code ?? 1006})`)
          );
        }
      };

      if (typeof ws.on === 'function') {
        ws.on('open', handleOpen);
        ws.on('message', handleMessage);
        ws.on('error', handleError);
        ws.on('close', handleClose);
      } else {
        ws.onopen = handleOpen;
        ws.onmessage = (evt) => handleMessage(evt?.data ?? evt);
        ws.onerror = handleError;
        ws.onclose = (evt) => handleClose(evt?.code);
      }
    });

    return this.connectPromise;
  }

  /**
   * Forward a single binary frame upstream and await normalized camelCase telemetry.
   * Rejects with 429 if another frame is already in flight.
   * @param {Buffer | Uint8Array | ArrayBuffer | string} frameData
   */
  async analyzeFrame(frameData) {
    if (this.closed) {
      throw createHttpError(503, 'AI frame tunnel is closed');
    }
    if (this.pendingRequest) {
      throw createHttpError(429, 'AI frame tunnel busy: frame already in flight');
    }

    let settled = false;
    let timer = null;
    let resolveFn;
    let rejectFn;

    const resultPromise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    // Prevent Node unhandled rejection if timeout fires while ensureConnected() is awaiting.
    resultPromise.catch(() => {});

    const pending = {
      complete: (value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (this.pendingRequest === pending) {
          this.pendingRequest = null;
        }
        resolveFn(value);
      },
      cancel: (err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (this.pendingRequest === pending) {
          this.pendingRequest = null;
        }
        rejectFn(err);
      },
    };

    this.pendingRequest = pending;
    timer = setTimeout(() => {
      pending.cancel(
        createHttpError(504, `AI frame analysis timed out after ${this.timeoutMs}ms`)
      );
    }, this.timeoutMs);

    try {
      const ws = await this.ensureConnected();
      if (settled) {
        return await resultPromise;
      }

      const openState = this.WebSocketImpl.OPEN ?? 1;
      if (ws.readyState !== openState) {
        pending.cancel(createHttpError(503, 'Upstream AI WebSocket is not open'));
        return await resultPromise;
      }

      const payload = Buffer.isBuffer(frameData)
        ? frameData
        : frameData instanceof ArrayBuffer || ArrayBuffer.isView(frameData)
          ? Buffer.from(frameData.buffer || frameData, frameData.byteOffset || 0, frameData.byteLength)
          : Buffer.from(String(frameData ?? ''), 'utf8');

      ws.send(payload, { binary: true });
      return await resultPromise;
    } catch (err) {
      pending.cancel(toUpstreamHttpError(err));
      return await resultPromise;
    }
  }

  /**
   * Terminate any pending request and close the upstream WebSocket connection.
   */
  close() {
    this.closed = true;
    if (this.pendingRequest) {
      this.pendingRequest.cancel(createHttpError(503, 'AI frame tunnel closed'));
    }
    if (this.connectReject) {
      this.connectReject(createHttpError(503, 'AI frame tunnel closed'));
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        if (typeof ws.removeAllListeners === 'function') {
          ws.removeAllListeners();
        }
        const openState = this.WebSocketImpl.OPEN ?? 1;
        const connectingState = this.WebSocketImpl.CONNECTING ?? 0;
        if (ws.readyState === openState || ws.readyState === connectingState) {
          ws.close(1000, 'Gateway tunnel closing');
        }
      } catch {
        // Ignore socket shutdown errors.
      }
    }
  }
}

/**
 * Forward a document file to the AI service for parsing, chunking, embedding, and ChromaDB indexing.
 */
export async function ingestDocumentToAi({
  filePath,
  documentId,
  originalName,
  fileType,
  chunkSize,
  chunkOverlap,
  embeddingProvider,
  embeddingModel,
  geminiKey,
  openaiKey,
}) {
  try {
    const fileBlob = await openAsBlob(filePath);
    const form = new FormData();
    form.append('file', fileBlob, originalName || 'document');
    form.append('document_id', String(documentId));
    form.append('original_name', String(originalName));
    form.append('file_type', String(fileType || ''));
    if (chunkSize !== undefined && chunkSize !== null) {
      form.append('chunk_size', String(chunkSize));
    }
    if (chunkOverlap !== undefined && chunkOverlap !== null) {
      form.append('chunk_overlap', String(chunkOverlap));
    }
    if (embeddingProvider) {
      form.append('embedding_provider', String(embeddingProvider));
    }
    if (embeddingModel) {
      form.append('embedding_model', String(embeddingModel));
    }
    if (geminiKey) {
      form.append('gemini_key', String(geminiKey));
    }
    if (openaiKey) {
      form.append('openai_key', String(openaiKey));
    }

    const { data } = await aiHttpClient.post('/internal/documents/ingest', form, {
      timeout: LONG_AI_TIMEOUT_MS,
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });
    return data;
  } catch (err) {
    throw toUpstreamHttpError(err);
  }
}

export async function deleteDocumentVectors(documentId) {
  try {
    const { data } = await aiHttpClient.delete(
      `/internal/vectors/document/${encodeURIComponent(documentId)}`
    );
    return data;
  } catch (err) {
    throw toUpstreamHttpError(err);
  }
}

export async function deleteStreamVectors() {
  try {
    const { data } = await aiHttpClient.delete('/internal/vectors/stream');
    return data;
  } catch (err) {
    throw toUpstreamHttpError(err);
  }
}

export async function deleteSourceVectors(sourceId) {
  try {
    const { data } = await aiHttpClient.delete(
      `/internal/vectors/source/${encodeURIComponent(sourceId)}`
    );
    return data;
  } catch (err) {
    throw toUpstreamHttpError(err);
  }
}

export async function searchVectors({
  query,
  topK = 5,
  similarityThreshold = 0.0,
  documentIds = null,
  sourceTypeFilter = 'all',
  embeddingProvider,
  embeddingModel,
  geminiKey,
  openaiKey,
}) {
  try {
    const payload = omitUndefined({
      query,
      top_k: topK,
      similarity_threshold: similarityThreshold,
      document_ids: documentIds,
      source_type_filter: sourceTypeFilter,
      embedding_provider: embeddingProvider,
      embedding_model: embeddingModel,
      gemini_key: geminiKey || undefined,
      openai_key: openaiKey || undefined,
    });
    const { data } = await aiHttpClient.post('/internal/search', payload);
    return data;
  } catch (err) {
    throw toUpstreamHttpError(err);
  }
}

export async function generateRagAnswer({
  question,
  topK = 4,
  similarityThreshold = 0.3,
  documentIds = null,
  sourceTypeFilter = 'all',
  provider,
  model,
  embeddingProvider,
  embeddingModel,
  geminiKey,
  openaiKey,
  ollamaUrl,
  liveDbContext,
}) {
  try {
    const payload = omitUndefined({
      question,
      top_k: topK,
      similarity_threshold: similarityThreshold,
      document_ids: documentIds,
      source_type_filter: sourceTypeFilter,
      provider,
      model,
      embedding_provider: embeddingProvider,
      embedding_model: embeddingModel,
      gemini_key: geminiKey || undefined,
      openai_key: openaiKey || undefined,
      ollama_url: ollamaUrl || undefined,
      live_db_context: liveDbContext || undefined,
    });
    const { data } = await aiHttpClient.post('/internal/rag/answer', payload, {
      timeout: LONG_AI_TIMEOUT_MS,
    });
    return data;
  } catch (err) {
    throw toUpstreamHttpError(err);
  }
}

export async function embedLiveBatch({
  sourceId,
  sourceName,
  events,
  embeddingProvider,
  embeddingModel,
  geminiKey,
  openaiKey,
}) {
  try {
    const payload = omitUndefined({
      source_id: sourceId,
      source_name: sourceName,
      events,
      embedding_provider: embeddingProvider,
      embedding_model: embeddingModel,
      gemini_key: geminiKey || undefined,
      openai_key: openaiKey || undefined,
    });
    const { data } = await aiHttpClient.post('/internal/stream/embed-batch', payload);
    return data;
  } catch (err) {
    throw toUpstreamHttpError(err);
  }
}

export async function controlAiStream({ action, speed, autoCyclePhases, categories } = {}) {
  try {
    const payload = omitUndefined({
      action,
      speed,
      auto_cycle_phases: autoCyclePhases,
      categories,
    });
    const { data } = await aiHttpClient.post('/internal/stream/control', payload);
    return data;
  } catch (err) {
    throw toUpstreamHttpError(err);
  }
}

export async function fetchExternalSource({
  sourceType,
  endpointOrPath,
  sourceName = 'Live Source',
  config = null,
}) {
  try {
    const payload = omitUndefined({
      source_type: sourceType,
      endpoint_or_path: endpointOrPath,
      source_name: sourceName,
      config,
    });
    const { data } = await aiHttpClient.post('/internal/stream/fetch-source', payload);
    return data;
  } catch (err) {
    throw toUpstreamHttpError(err);
  }
}

export async function getOllamaModels(ollamaUrl) {
  try {
    const { data } = await aiHttpClient.get('/internal/ollama/models', {
      params: ollamaUrl ? { ollama_url: ollamaUrl } : undefined,
    });
    return data;
  } catch (err) {
    throw toUpstreamHttpError(err);
  }
}

export default {
  aiHttpClient,
  getAiServiceHealth,
  normalizeAiAnalysis,
  AiFrameTunnel,
  ingestDocumentToAi,
  deleteDocumentVectors,
  deleteStreamVectors,
  deleteSourceVectors,
  searchVectors,
  generateRagAnswer,
  embedLiveBatch,
  controlAiStream,
  fetchExternalSource,
  getOllamaModels,
};
