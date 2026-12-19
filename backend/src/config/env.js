import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRootDir = path.resolve(__dirname, '../..');

dotenv.config({ path: path.join(backendRootDir, '.env') });

/**
 * Parse a positive integer from an environment value, returning `fallback` when missing or invalid.
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
export function parsePositiveInt(value, fallback) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const trimmed = String(value).trim();
  if (!/^\d+$/.test(trimmed)) {
    return fallback;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Remove trailing forward slashes from a URL string.
 * @param {unknown} url
 * @returns {string}
 */
export function stripTrailingSlash(url) {
  return String(url ?? '').trim().replace(/\/+$/, '');
}

/**
 * Derive the upstream AI WebSocket URL from an HTTP(S) base URL when AI_SERVICE_WS_URL is unset.
 * @param {string} aiServiceUrl
 * @param {string | undefined} configuredWsUrl
 * @returns {string}
 */
function resolveAiServiceWsUrl(aiServiceUrl, configuredWsUrl) {
  const explicit = stripTrailingSlash(configuredWsUrl);
  if (explicit) {
    return explicit;
  }
  const wsBase = aiServiceUrl.replace(/^http(s?):\/\//i, (_, isTls) =>
    isTls ? 'wss://' : 'ws://'
  );
  return `${wsBase}/ws/analyze`;
}

const nodeEnv = (process.env.NODE_ENV || 'development').trim() || 'development';
const aiServiceUrl = stripTrailingSlash(
  process.env.AI_SERVICE_URL || 'http://127.0.0.1:8000'
);
const aiServiceWsUrl = resolveAiServiceWsUrl(
  aiServiceUrl,
  process.env.AI_SERVICE_WS_URL
);
const corsOrigin = (process.env.CORS_ORIGIN || 'http://localhost:5173').trim();
const corsOrigins = Object.freeze(
  corsOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);

const maxFrameSizeMb = parsePositiveInt(process.env.MAX_FRAME_SIZE_MB, 5);
const maxUploadSizeMb = parsePositiveInt(process.env.MAX_UPLOAD_SIZE_MB, 50);

const configuredUploadsDir = (process.env.UPLOADS_DIR || '').trim();
const uploadsDir = configuredUploadsDir
  ? path.resolve(backendRootDir, configuredUploadsDir)
  : path.resolve(backendRootDir, 'uploads');

export const env = Object.freeze({
  port: parsePositiveInt(process.env.PORT, 5000),
  nodeEnv,
  isTest: nodeEnv === 'test',
  isProduction: nodeEnv === 'production',
  mongoUri: (
    process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/smartxweb_ai'
  ).trim(),
  aiServiceUrl,
  aiServiceWsUrl,
  aiServiceTimeoutMs: parsePositiveInt(process.env.AI_SERVICE_TIMEOUT_MS, 30000),
  corsOrigin,
  corsOrigins,
  maxFrameSizeMb,
  maxFrameSizeBytes: maxFrameSizeMb * 1024 * 1024,
  maxUploadSizeMb,
  maxUploadSizeBytes: maxUploadSizeMb * 1024 * 1024,
  backendRootDir,
  uploadsDir,
});

export default env;
