import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { env } from '../config/env.js';
import { createHttpError } from '../middleware/errorHandler.js';
import * as ragService from '../services/ragService.js';

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.txt', '.md']);

function ensureUploadsDir() {
  fs.mkdirSync(env.uploadsDir, { recursive: true });
}

function sanitizeFilename(originalName) {
  const base = path.basename(originalName || 'document');
  const cleaned = base.replace(/[^\w.\-() ]+/g, '_').trim();
  return cleaned || 'document';
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    try {
      ensureUploadsDir();
      cb(null, env.uploadsDir);
    } catch (err) {
      cb(err);
    }
  },
  filename: (_req, file, cb) => {
    const documentId = crypto.randomUUID();
    file.documentId = documentId;
    cb(null, `${documentId}_${sanitizeFilename(file.originalname)}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: env.maxUploadSizeBytes,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      cb(
        createHttpError(
          400,
          `Unsupported file type '${ext || 'unknown'}'. Allowed extensions: .pdf, .docx, .txt, .md`
        )
      );
      return;
    }
    cb(null, true);
  },
});

const rawUploadFields = upload.fields([
  { name: 'files', maxCount: 25 },
  { name: 'file', maxCount: 25 },
]);

function collectUploadedFiles(req) {
  if (Array.isArray(req.files)) {
    return req.files;
  }
  if (req.files && typeof req.files === 'object') {
    return [...(req.files.files || []), ...(req.files.file || [])];
  }
  if (req.file) {
    return [req.file];
  }
  return [];
}

async function cleanupUploadedFiles(files) {
  await Promise.all(
    files
      .filter((f) => f?.path)
      .map((f) => fsPromises.unlink(f.path).catch(() => null))
  );
}

/**
 * Multipart upload middleware supporting `files` (and `file`) up to 50MB and `.pdf/.docx/.txt/.md`.
 */
export function uploadMiddleware(req, res, next) {
  rawUploadFields(req, res, async (err) => {
    if (err) {
      const partialFiles = collectUploadedFiles(req);
      if (partialFiles.length > 0) {
        await cleanupUploadedFiles(partialFiles);
      }
      return next(err);
    }
    req.uploadedFiles = collectUploadedFiles(req);
    return next();
  });
}

/**
 * POST /api/documents/upload
 */
export async function uploadDocuments(req, res, next) {
  try {
    const files = req.uploadedFiles || collectUploadedFiles(req);
    if (!files || files.length === 0) {
      throw createHttpError(400, 'At least one file is required for upload');
    }

    const emptyFile = files.find((f) => Number(f.size || 0) <= 0);
    if (emptyFile) {
      await cleanupUploadedFiles(files);
      throw createHttpError(
        400,
        `Uploaded file '${emptyFile.originalname}' is empty`
      );
    }

    const created = await ragService.uploadDocuments(files);
    return res.status(200).json(created);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/documents
 */
export async function listDocuments(req, res, next) {
  try {
    const docs = await ragService.listDocuments({
      skip: req.query?.skip,
      limit: req.query?.limit,
    });
    return res.status(200).json(docs);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/documents/:documentId
 */
export async function getDocumentDetail(req, res, next) {
  try {
    const detail = await ragService.getDocumentDetail(req.params.documentId);
    return res.status(200).json(detail);
  } catch (err) {
    return next(err);
  }
}

/**
 * DELETE /api/documents/:documentId
 */
export async function deleteDocument(req, res, next) {
  try {
    const result = await ragService.deleteDocument(req.params.documentId);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * POST /api/documents/:documentId/reprocess
 */
export async function reprocessDocument(req, res, next) {
  try {
    const result = await ragService.reprocessDocument(req.params.documentId);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

/**
 * GET /api/documents/:documentId/status
 */
export async function getDocumentStatus(req, res, next) {
  try {
    const result = await ragService.getDocumentStatus(req.params.documentId);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export default {
  uploadMiddleware,
  uploadDocuments,
  listDocuments,
  getDocumentDetail,
  deleteDocument,
  reprocessDocument,
  getDocumentStatus,
};
