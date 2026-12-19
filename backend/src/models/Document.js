import crypto from 'node:crypto';
import mongoose from 'mongoose';

const documentSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: () => crypto.randomUUID(),
    },
    filename: {
      type: String,
      required: true,
      trim: true,
    },
    originalName: {
      type: String,
      required: true,
      trim: true,
    },
    fileType: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    fileSize: {
      type: Number,
      required: true,
      min: 0,
    },
    filePath: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'indexed', 'error'],
      default: 'pending',
      index: true,
    },
    errorMessage: {
      type: String,
      default: null,
    },
    totalPages: {
      type: Number,
      default: 1,
      min: 0,
    },
    totalChunks: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalCharacters: {
      type: Number,
      default: 0,
      min: 0,
    },
    uploadedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    processedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

documentSchema.index({ uploadedAt: -1 });
documentSchema.index({ status: 1, uploadedAt: -1 });

export const Document =
  mongoose.models.Document || mongoose.model('Document', documentSchema);

export default Document;
