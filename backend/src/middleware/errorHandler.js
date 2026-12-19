import { env } from '../config/env.js';

/**
 * Create a structured HTTP error recognized by Express errorHandler middleware.
 * @param {number} status
 * @param {string} message
 * @param {unknown} [details]
 * @returns {Error & { status: number, statusCode: number, expose: boolean, details?: unknown }}
 */
export function createHttpError(status, message, details = undefined) {
  const resolvedStatus =
    Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
  const error = new Error(message || 'Request failed');
  error.status = resolvedStatus;
  error.statusCode = resolvedStatus;
  error.expose = resolvedStatus < 500;
  if (details !== undefined) {
    error.details = details;
  }
  return error;
}

/**
 * Express middleware that forwards unmatched routes as a 404 HTTP error.
 */
export function notFoundHandler(req, _res, next) {
  next(createHttpError(404, `Not found: ${req.method} ${req.originalUrl}`));
}

/**
 * Express centralized error handler returning consistent JSON payloads.
 */
export function errorHandler(err, _req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  let status = 500;
  let message = 'Internal server error';
  let details = err?.details;

  if (err?.name === 'MulterError' || String(err?.code || '').startsWith('LIMIT_')) {
    status = 400;
    message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `Uploaded file exceeds maximum allowed size (${env.maxUploadSizeMb} MB)`
        : err.message || 'Invalid multipart file upload';
  } else if (err?.name === 'ValidationError') {
    status = 400;
    message = err.message || 'Validation failed';
    if (!details && err.errors) {
      details = Object.keys(err.errors);
    }
  } else if (err?.name === 'CastError') {
    status = 400;
    message = `Invalid identifier for ${err.path || 'resource'}`;
  } else if (err?.code === 11000) {
    status = 409;
    message = 'Duplicate resource conflict';
  } else if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    status = 400;
    message = 'Invalid JSON request payload';
  } else {
    const candidateStatus = Number.isInteger(err?.statusCode)
      ? err.statusCode
      : err?.status;
    status =
      Number.isInteger(candidateStatus) && candidateStatus >= 400 && candidateStatus <= 599
        ? candidateStatus
        : 500;
    message =
      err?.message || (status >= 500 ? 'Internal server error' : 'Request failed');
  }

  if (status >= 500 && !env.isTest) {
    console.error('[gateway-error]', err);
  }

  const body = {
    error: message,
    detail: message,
    status,
  };
  if (details !== undefined) {
    body.details = details;
  }

  return res.status(status).json(body);
}

export default {
  createHttpError,
  notFoundHandler,
  errorHandler,
};
