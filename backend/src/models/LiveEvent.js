import crypto from 'node:crypto';
import mongoose from 'mongoose';

const liveEventSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: () => crypto.randomUUID(),
    },
    sourceId: {
      type: String,
      required: true,
      index: true,
    },
    sourceName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    eventType: {
      type: String,
      default: 'event',
      trim: true,
      maxlength: 100,
      index: true,
    },
    entity: {
      type: String,
      required: true,
      trim: true,
      maxlength: 255,
      index: true,
    },
    metricValue: {
      type: Number,
      default: null,
    },
    unit: {
      type: String,
      default: null,
      maxlength: 50,
    },
    summaryText: {
      type: String,
      required: true,
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    dedupKey: {
      type: String,
      default: null,
      index: true,
    },
    vectorId: {
      type: String,
      default: null,
    },
    indexedInVector: {
      type: Boolean,
      default: false,
    },
    eventTimestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

liveEventSchema.index({ sourceId: 1, dedupKey: 1 });
liveEventSchema.index({ eventTimestamp: -1, createdAt: -1 });

export const LiveEvent =
  mongoose.models.LiveEvent || mongoose.model('LiveEvent', liveEventSchema);

export default LiveEvent;
