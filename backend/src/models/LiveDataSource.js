import crypto from 'node:crypto';
import mongoose from 'mongoose';

const liveDataSourceSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: () => crypto.randomUUID(),
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    sourceType: {
      type: String,
      enum: ['push', 'api_poll', 'file_watch', 'simulator'],
      default: 'push',
      required: true,
      index: true,
    },
    endpointOrPath: {
      type: String,
      default: null,
    },
    config: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    pollIntervalSec: {
      type: Number,
      default: 15,
      min: 5,
      max: 3600,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    lastCursor: {
      type: String,
      default: null,
    },
    lastSyncedAt: {
      type: Date,
      default: null,
    },
    lastError: {
      type: String,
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

liveDataSourceSchema.index({ createdAt: -1 });
liveDataSourceSchema.index({ isActive: 1, sourceType: 1 });

export const LiveDataSource =
  mongoose.models.LiveDataSource ||
  mongoose.model('LiveDataSource', liveDataSourceSchema);

export default LiveDataSource;
