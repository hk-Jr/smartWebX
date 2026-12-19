import crypto from 'node:crypto';
import mongoose from 'mongoose';

const documentChunkSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: () => crypto.randomUUID(),
    },
    documentId: {
      type: String,
      required: true,
      index: true,
    },
    chunkIndex: {
      type: Number,
      required: true,
      min: 0,
    },
    pageNumber: {
      type: Number,
      default: 1,
      min: 1,
    },
    content: {
      type: String,
      required: true,
    },
    tokenCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    vectorId: {
      type: String,
      required: true,
      index: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

documentChunkSchema.index({ documentId: 1, chunkIndex: 1 });

export const DocumentChunk =
  mongoose.models.DocumentChunk ||
  mongoose.model('DocumentChunk', documentChunkSchema);

export default DocumentChunk;
