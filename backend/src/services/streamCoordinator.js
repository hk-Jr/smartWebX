import crypto from 'node:crypto';
import { PRODUCT_CATEGORIES } from '../constants/streamPhases.js';
import { createHttpError } from '../middleware/errorHandler.js';
import { LiveDataSource, LiveEvent, StreamLog } from '../models/index.js';
import * as aiClient from './aiClient.js';
import { getRuntimeSettingsRaw } from './ragService.js';

export const SIMULATOR_SOURCE_ID = 'simulator_default';
export const PUSH_SOURCE_ID = 'push_default';
const POLLER_INTERVAL_MS = 5000;
const ALLOWED_SOURCE_TYPES = new Set(['push', 'api_poll', 'file_watch', 'simulator']);
const POLLABLE_SOURCE_TYPES = new Set(['api_poll', 'file_watch']);

let pollerTimer = null;
let pollerRunning = false;

function toIso(dateVal) {
  if (!dateVal) return null;
  const d = dateVal instanceof Date ? dateVal : new Date(dateVal);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseOptionalFiniteNumber(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function serializeLiveEvent(ev) {
  return {
    id: String(ev._id),
    source_id: ev.sourceId,
    source_name: ev.sourceName,
    event_type: ev.eventType,
    entity: ev.entity,
    metric_value: ev.metricValue ?? null,
    unit: ev.unit ?? null,
    summary_text: ev.summaryText,
    payload: ev.payload ?? null,
    vector_id: ev.vectorId ?? null,
    indexed_in_vector: Boolean(ev.indexedInVector),
    event_timestamp: toIso(ev.eventTimestamp) || toIso(ev.createdAt),
    created_at: toIso(ev.createdAt),
  };
}

function serializeLiveSource(src, eventCount = 0) {
  return {
    id: String(src._id),
    name: src.name,
    source_type: src.sourceType,
    endpoint_or_path: src.endpointOrPath ?? null,
    poll_interval_sec: src.pollIntervalSec ?? 15,
    is_active: Boolean(src.isActive),
    last_synced_at: toIso(src.lastSyncedAt),
    last_error: src.lastError ?? null,
    event_count: eventCount,
    created_at: toIso(src.createdAt),
  };
}

function normalizeIncomingEvent(raw, sourceId) {
  if (!raw || typeof raw !== 'object') {
    throw createHttpError(400, 'Each live event must be an object');
  }

  const eventType =
    String(raw.event_type || raw.type || raw.status || 'event').trim() || 'event';
  const entity = String(
    raw.entity || raw.category || raw.name || raw.symbol || raw.service || ''
  ).trim();
  if (!entity) {
    throw createHttpError(400, 'Each live event requires a non-empty entity');
  }

  const metricCandidates = [
    raw.metric_value,
    raw.value,
    raw.price,
    raw.velocity,
    raw.count,
    raw.amount,
    raw.temperature,
    raw.rate,
  ];
  let metricValue = null;
  for (const candidate of metricCandidates) {
    const parsed = parseOptionalFiniteNumber(candidate);
    if (parsed !== null) {
      metricValue = parsed;
      break;
    }
  }

  const unit =
    raw.unit !== undefined && raw.unit !== null && String(raw.unit).trim() !== ''
      ? String(raw.unit).trim()
      : null;
  const payload = raw.payload && typeof raw.payload === 'object' ? raw.payload : null;

  const explicitSummary =
    raw.summary_text || raw.summary || raw.message || raw.description;
  let summaryText = explicitSummary ? String(explicitSummary).trim() : '';
  if (!summaryText) {
    summaryText = `[${eventType}] ${entity}`;
    if (metricValue !== null) {
      summaryText += `: ${metricValue}${unit ? ` ${unit}` : ''}`;
    }
    if (payload) {
      const kv = Object.entries(payload)
        .slice(0, 8)
        .map(([k, v]) => `${k}=${v}`);
      if (kv.length > 0) {
        summaryText += ` | ${kv.join(', ')}`;
      }
    }
  }

  let eventTimestamp = new Date();
  const rawTs = raw.event_timestamp || raw.timestamp || raw.created_at;
  if (rawTs) {
    const parsedDate = new Date(rawTs);
    if (!Number.isNaN(parsedDate.getTime())) {
      eventTimestamp = parsedDate;
    }
  }

  const explicitDedup = raw.dedup_key ?? raw.id ?? raw.event_id;
  const dedupKey =
    explicitDedup !== undefined &&
    explicitDedup !== null &&
    String(explicitDedup).trim() !== ''
      ? String(explicitDedup).trim()
      : crypto
          .createHash('sha256')
          .update(
            stableStringify({
              sourceId,
              eventType,
              entity,
              metricValue,
              unit,
              summaryText,
              payload,
            })
          )
          .digest('hex')
          .slice(0, 32);

  return {
    eventType,
    entity,
    metricValue,
    unit,
    summaryText,
    payload,
    dedupKey,
    eventTimestamp,
  };
}

export async function startStream({ speed = 1.0, autoCyclePhases, auto_cycle_phases } = {}) {
  const numericSpeed =
    speed === undefined || speed === null || speed === '' ? 1.0 : Number(speed);
  if (!Number.isFinite(numericSpeed) || numericSpeed < 0.1 || numericSpeed > 10.0) {
    throw createHttpError(400, 'speed must be between 0.1 and 10.0');
  }
  const cycleFlag =
    typeof autoCyclePhases === 'boolean'
      ? autoCyclePhases
      : typeof auto_cycle_phases === 'boolean'
        ? auto_cycle_phases
        : undefined;
  return aiClient.controlAiStream({
    action: 'start',
    speed: numericSpeed,
    autoCyclePhases: cycleFlag,
  });
}

export async function pauseStream() {
  return aiClient.controlAiStream({ action: 'pause' });
}

export async function resumeStream() {
  return aiClient.controlAiStream({ action: 'resume' });
}

export async function resetStream({ clearCustom = false, clear_custom = false } = {}) {
  const shouldClearAll = Boolean(clearCustom || clear_custom);
  const controlResult = await aiClient.controlAiStream({ action: 'reset' });
  await aiClient.deleteStreamVectors().catch((err) => {
    if (err?.status !== 503) {
      throw err;
    }
  });

  if (shouldClearAll) {
    await LiveEvent.deleteMany({});
  } else {
    await LiveEvent.deleteMany({ sourceId: SIMULATOR_SOURCE_ID });
  }

  return controlResult;
}

export async function getStreamStatus() {
  return aiClient.controlAiStream({ action: 'status' });
}

export async function getStreamMetrics() {
  const [aiMetrics, persistedEventCount, activeLiveSources] = await Promise.all([
    aiClient.controlAiStream({ action: 'metrics' }),
    LiveEvent.countDocuments({}),
    LiveDataSource.countDocuments({ isActive: true }),
  ]);

  return {
    ...aiMetrics,
    persisted_event_count: persistedEventCount,
    active_live_sources: activeLiveSources,
  };
}

export function getStreamCategories() {
  return { categories: [...PRODUCT_CATEGORIES] };
}

export async function triggerSpike({ categories } = {}) {
  if (!Array.isArray(categories) || categories.length === 0) {
    throw createHttpError(400, 'categories must contain at least one product category');
  }
  const invalid = categories.filter((cat) => !PRODUCT_CATEGORIES.includes(cat));
  if (invalid.length > 0) {
    throw createHttpError(
      400,
      `Invalid categories: ${invalid.join(', ')}. Must match PRODUCT_CATEGORIES.`
    );
  }
  return aiClient.controlAiStream({ action: 'spike', categories });
}

/**
 * Normalize, deduplicate on `(sourceId, dedupKey)`, persist, and batch-embed live DB events.
 */
export async function ingestLiveEvents({
  source_id,
  source_name = 'Live Push Feed',
  events,
  index_vectors = true,
} = {}) {
  const rawList = Array.isArray(events) ? events : events ? [events] : [];
  if (rawList.length === 0) {
    throw createHttpError(400, 'events must not be empty');
  }

  const sourceId = (source_id && String(source_id).trim()) || PUSH_SOURCE_ID;
  const resolvedSourceName = (source_name && String(source_name).trim()) || 'Live Push Feed';

  let source = await LiveDataSource.findById(sourceId);
  if (!source) {
    source = await LiveDataSource.create({
      _id: sourceId,
      name: resolvedSourceName,
      sourceType: 'push',
      isActive: true,
      pollIntervalSec: 15,
    });
  }

  const normalizedItems = rawList.map((item) => normalizeIncomingEvent(item, sourceId));
  const candidateKeys = [...new Set(normalizedItems.map((item) => item.dedupKey))];

  const existingDocs = await LiveEvent.find({
    sourceId,
    dedupKey: { $in: candidateKeys },
  })
    .select('dedupKey')
    .lean();

  const seenKeys = new Set(existingDocs.map((doc) => doc.dedupKey));
  const docsToInsert = [];
  let skippedDuplicates = 0;

  for (const item of normalizedItems) {
    if (seenKeys.has(item.dedupKey)) {
      skippedDuplicates += 1;
      continue;
    }
    seenKeys.add(item.dedupKey);
    docsToInsert.push({
      _id: crypto.randomUUID(),
      sourceId,
      sourceName: source.name,
      eventType: item.eventType,
      entity: item.entity,
      metricValue: item.metricValue,
      unit: item.unit,
      summaryText: item.summaryText,
      payload: item.payload,
      dedupKey: item.dedupKey,
      vectorId: null,
      indexedInVector: false,
      eventTimestamp: item.eventTimestamp,
    });
  }

  let insertedDocs = [];
  if (docsToInsert.length > 0) {
    insertedDocs = await LiveEvent.insertMany(docsToInsert);
  }

  let batchVectorId = null;
  if (index_vectors && insertedDocs.length > 0) {
    const runtime = await getRuntimeSettingsRaw();
    const embedResp = await aiClient.embedLiveBatch({
      sourceId,
      sourceName: source.name,
      events: insertedDocs.map((doc) => ({
        event_type: doc.eventType,
        entity: doc.entity,
        metric_value: doc.metricValue,
        unit: doc.unit,
        summary_text: doc.summaryText,
        payload: doc.payload,
        dedup_key: doc.dedupKey,
        event_timestamp: toIso(doc.eventTimestamp),
      })),
      embeddingProvider: runtime.embedding_provider,
      embeddingModel: runtime.embedding_model,
      geminiKey: runtime.gemini_api_key,
      openaiKey: runtime.openai_api_key,
    });

    if (embedResp?.vector_id) {
      batchVectorId = embedResp.vector_id;
      const insertedIds = insertedDocs.map((doc) => doc._id);
      await LiveEvent.updateMany(
        { _id: { $in: insertedIds } },
        { $set: { vectorId: batchVectorId, indexedInVector: true } }
      );
      for (const doc of insertedDocs) {
        doc.vectorId = batchVectorId;
        doc.indexedInVector = true;
      }
    }
  }

  source.lastSyncedAt = new Date();
  source.lastError = null;
  await source.save();

  return {
    status: 'ingested',
    source_id: sourceId,
    source_name: source.name,
    ingested_count: insertedDocs.length,
    skipped_duplicates: skippedDuplicates,
    vector_id: batchVectorId,
    events: insertedDocs.map(serializeLiveEvent),
  };
}

export async function listLiveEvents({ source_id, event_type, entity, limit = 50 } = {}) {
  const parsedLimit = Number.parseInt(String(limit ?? 50), 10);
  const resolvedLimit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(200, parsedLimit))
    : 50;

  const filter = {};
  if (source_id) {
    filter.sourceId = String(source_id).trim();
  }
  if (event_type) {
    filter.eventType = String(event_type).trim();
  }
  if (entity) {
    filter.entity = { $regex: escapeRegex(String(entity).trim()), $options: 'i' };
  }

  const events = await LiveEvent.find(filter)
    .sort({ eventTimestamp: -1, createdAt: -1 })
    .limit(resolvedLimit)
    .lean();

  return events.map(serializeLiveEvent);
}

export async function listLiveSources() {
  const [sources, counts] = await Promise.all([
    LiveDataSource.find({}).sort({ createdAt: -1 }).lean(),
    LiveEvent.aggregate([{ $group: { _id: '$sourceId', count: { $sum: 1 } } }]),
  ]);

  const countMap = new Map(counts.map((entry) => [String(entry._id), entry.count]));
  return sources.map((src) => serializeLiveSource(src, countMap.get(String(src._id)) || 0));
}

export async function createLiveSource({
  name,
  source_type = 'push',
  endpoint_or_path = null,
  poll_interval_sec = 15,
  is_active = true,
  config = null,
} = {}) {
  const trimmedName = String(name ?? '').trim();
  if (!trimmedName || trimmedName.length > 200) {
    throw createHttpError(400, 'name must be between 1 and 200 characters');
  }

  const sourceType = String(source_type || 'push').trim();
  if (!ALLOWED_SOURCE_TYPES.has(sourceType)) {
    throw createHttpError(
      400,
      'source_type must be one of push, api_poll, file_watch, simulator'
    );
  }

  const endpoint = endpoint_or_path ? String(endpoint_or_path).trim() : null;
  if (POLLABLE_SOURCE_TYPES.has(sourceType) && !endpoint) {
    throw createHttpError(
      400,
      `endpoint_or_path is required for source_type '${sourceType}'`
    );
  }

  const parsedInterval = Number.parseInt(String(poll_interval_sec ?? 15), 10);
  if (!Number.isFinite(parsedInterval) || parsedInterval < 5 || parsedInterval > 3600) {
    throw createHttpError(400, 'poll_interval_sec must be between 5 and 3600');
  }

  const source = await LiveDataSource.create({
    _id: crypto.randomUUID(),
    name: trimmedName,
    sourceType,
    endpointOrPath: endpoint,
    config: config && typeof config === 'object' ? config : null,
    pollIntervalSec: parsedInterval,
    isActive: Boolean(is_active),
  });

  if (source.isActive && POLLABLE_SOURCE_TYPES.has(source.sourceType)) {
    try {
      await syncLiveSource(String(source._id));
    } catch {
      // syncLiveSource already recorded lastError on the source; creation still succeeds.
    }
  }

  const [freshSource, eventCount] = await Promise.all([
    LiveDataSource.findById(source._id).lean(),
    LiveEvent.countDocuments({ sourceId: String(source._id) }),
  ]);

  return serializeLiveSource(freshSource || source, eventCount);
}

export async function toggleLiveSource(sourceId, isActive) {
  const source = await LiveDataSource.findById(sourceId);
  if (!source) {
    throw createHttpError(404, 'Live data source not found');
  }

  source.isActive = Boolean(isActive);
  await source.save();
  const eventCount = await LiveEvent.countDocuments({ sourceId: String(source._id) });
  return serializeLiveSource(source, eventCount);
}

export async function syncLiveSource(sourceId) {
  const source = await LiveDataSource.findById(sourceId);
  if (!source) {
    throw createHttpError(404, 'Live data source not found');
  }
  if (!POLLABLE_SOURCE_TYPES.has(source.sourceType)) {
    throw createHttpError(
      400,
      `Source '${source.name}' has type '${source.sourceType}', which cannot be synced`
    );
  }

  try {
    const fetchResp = await aiClient.fetchExternalSource({
      sourceType: source.sourceType,
      endpointOrPath: source.endpointOrPath,
      sourceName: source.name,
      config: source.config,
    });
    const items = Array.isArray(fetchResp?.items) ? fetchResp.items : [];

    if (items.length === 0) {
      source.lastSyncedAt = new Date();
      source.lastError = null;
      await source.save();
      return {
        status: 'synced',
        source_id: String(source._id),
        ingested_count: 0,
        skipped_duplicates: 0,
        vector_id: null,
      };
    }

    const ingestResp = await ingestLiveEvents({
      source_id: String(source._id),
      source_name: source.name,
      events: items,
      index_vectors: true,
    });

    return {
      status: 'synced',
      source_id: String(source._id),
      ingested_count: ingestResp.ingested_count,
      skipped_duplicates: ingestResp.skipped_duplicates,
      vector_id: ingestResp.vector_id,
    };
  } catch (err) {
    source.lastError = err?.message || 'Source synchronization failed';
    source.lastSyncedAt = new Date();
    await source.save();
    throw createHttpError(400, source.lastError);
  }
}

export async function deleteLiveSource(sourceId) {
  const source = await LiveDataSource.findById(sourceId);
  if (!source) {
    throw createHttpError(404, 'Live data source not found');
  }

  await aiClient.deleteSourceVectors(sourceId).catch((err) => {
    if (err?.status !== 503) {
      throw err;
    }
    console.warn(`[streamCoordinator] AI service unavailable deleting vectors for source ${sourceId}`);
  });

  await Promise.all([
    LiveEvent.deleteMany({ sourceId: String(sourceId) }),
    LiveDataSource.deleteOne({ _id: String(sourceId) }),
  ]);

  return {
    message: 'Live source deleted',
    source_id: String(sourceId),
  };
}

/**
 * Format recent MongoDB live events and latest telemetry window into hybrid RAG context.
 */
export async function buildLiveDbContext(eventLimit = 12) {
  const [totalEvents, recentEvents, latestLog] = await Promise.all([
    LiveEvent.countDocuments({}),
    LiveEvent.find({})
      .sort({ eventTimestamp: -1, createdAt: -1 })
      .limit(Math.max(1, eventLimit))
      .lean(),
    StreamLog.findOne({}).sort({ timestamp: -1 }).lean(),
  ]);

  if (totalEvents === 0 && !latestLog) {
    return '';
  }

  const lines = [`[Live Database State - Total Persisted Events: ${totalEvents}]`];
  for (const ev of recentEvents) {
    const ts = toIso(ev.eventTimestamp) || toIso(ev.createdAt) || '';
    const metricPart =
      ev.metricValue !== null && ev.metricValue !== undefined
        ? `: ${ev.metricValue}${ev.unit ? ` ${ev.unit}` : ''}`
        : '';
    lines.push(
      `- [${ts}] ${ev.sourceName} | ${ev.entity} (${ev.eventType})${metricPart} - ${ev.summaryText}`
    );
  }

  if (latestLog) {
    const ts = toIso(latestLog.timestamp) || '';
    lines.push(
      `Latest Telemetry Window [${ts}]: phase=${latestLog.dominantPhase || 'UNKNOWN'}, orders=${latestLog.totalOrders ?? 0}, velocity=${latestLog.totalVelocity ?? 0}${latestLog.narrative ? `, narrative=${latestLog.narrative}` : ''}`
    );
  }

  return lines.join('\n');
}

export async function askStreamQuestion({ question, top_k = 4, provider, model } = {}) {
  const trimmedQuestion = String(question ?? '').trim();
  if (!trimmedQuestion) {
    throw createHttpError(400, 'question must not be empty');
  }

  const runtime = await getRuntimeSettingsRaw();
  const effectiveProvider = provider || runtime.llm_provider || 'smart_local';
  const effectiveModel =
    provider && provider !== runtime.llm_provider && !model
      ? undefined
      : model || runtime.llm_model;
  const effectiveTopK = top_k ? Number(top_k) : runtime.top_k || 4;
  const liveDbContext = await buildLiveDbContext(12);

  const started = Date.now();
  const ragResp = await aiClient.generateRagAnswer({
    question: trimmedQuestion,
    topK: effectiveTopK,
    similarityThreshold: 0.1,
    sourceTypeFilter: 'live_stream',
    provider: effectiveProvider,
    model: effectiveModel,
    embeddingProvider: runtime.embedding_provider,
    embeddingModel: runtime.embedding_model,
    geminiKey: runtime.gemini_api_key,
    openaiKey: runtime.openai_api_key,
    ollamaUrl: runtime.ollama_base_url,
    liveDbContext,
  });

  const latencyMs = ragResp?.latency_ms ?? Number((Date.now() - started).toFixed(2));
  return {
    question: trimmedQuestion,
    answer: ragResp.answer,
    citations: Array.isArray(ragResp.citations) ? ragResp.citations : [],
    model_used: ragResp.model_used,
    latency_ms: latencyMs,
  };
}

async function runPollerTick() {
  if (pollerRunning) {
    return;
  }
  pollerRunning = true;
  try {
    const sources = await LiveDataSource.find({
      isActive: true,
      sourceType: { $in: ['api_poll', 'file_watch'] },
    }).lean();

    const nowMs = Date.now();
    for (const src of sources) {
      const intervalMs = Math.max(5, Number(src.pollIntervalSec) || 15) * 1000;
      const lastSyncedMs = src.lastSyncedAt ? new Date(src.lastSyncedAt).getTime() : 0;
      if (!src.lastSyncedAt || nowMs - lastSyncedMs >= intervalMs) {
        await syncLiveSource(String(src._id)).catch(() => {
          // syncLiveSource persists lastError and lastSyncedAt so failing sources wait intervalMs.
        });
      }
    }
  } catch (err) {
    console.warn('[streamCoordinator] Background poller cycle failed:', err?.message || err);
  } finally {
    pollerRunning = false;
  }
}

/**
 * Start the 5000ms background poller for active `api_poll` and `file_watch` live sources.
 */
export function startPoller() {
  if (pollerTimer) {
    return;
  }
  pollerTimer = setInterval(() => {
    void runPollerTick();
  }, POLLER_INTERVAL_MS);
  if (typeof pollerTimer.unref === 'function') {
    pollerTimer.unref();
  }
}

/**
 * Stop the background live source poller cleanly during shutdown.
 */
export function stopPoller() {
  if (pollerTimer) {
    clearInterval(pollerTimer);
    pollerTimer = null;
  }
}

export default {
  SIMULATOR_SOURCE_ID,
  PUSH_SOURCE_ID,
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
  buildLiveDbContext,
  askStreamQuestion,
  startPoller,
  stopPoller,
};
