import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { STREAM_PHASES } from '../constants/streamPhases.js';

const phaseCountsSchema = new mongoose.Schema(
  {
    STEADY_PHASE: { type: Number, default: 0, min: 0 },
    SPIKE_PHASE: { type: Number, default: 0, min: 0 },
    INVERSION_PHASE: { type: Number, default: 0, min: 0 },
    RANDOM_SCATTER_PHASE: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const sessionSchema = new mongoose.Schema(
  {
    sessionId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      default: () => crypto.randomUUID(),
    },
    label: {
      type: String,
      default: 'Live Stream Session',
      trim: true,
      maxlength: 200,
    },
    status: {
      type: String,
      enum: ['active', 'ended'],
      default: 'active',
      index: true,
    },
    startedAt: {
      type: Date,
      default: Date.now,
    },
    endedAt: {
      type: Date,
      default: null,
    },
    totalFramesAnalyzed: {
      type: Number,
      default: 0,
      min: 0,
    },
    detectionsCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    phaseCounts: {
      type: phaseCountsSchema,
      default: () => ({
        STEADY_PHASE: 0,
        SPIKE_PHASE: 0,
        INVERSION_PHASE: 0,
        RANDOM_SCATTER_PHASE: 0,
      }),
    },
    confidenceSum: {
      type: Number,
      default: 0,
    },
    avgConfidence: {
      type: Number,
      default: 0,
    },
    inferenceMsSum: {
      type: Number,
      default: 0,
    },
    avgInferenceMs: {
      type: Number,
      default: 0,
    },
    dominantPhase: {
      type: String,
      enum: [...STREAM_PHASES, null],
      default: null,
    },
    totalOrders: {
      type: Number,
      default: 0,
      min: 0,
    },
    latestVelocity: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastFrameAt: {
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

sessionSchema.index({ startedAt: -1 });
sessionSchema.index({ createdAt: -1 });

export const Session =
  mongoose.models.Session || mongoose.model('Session', sessionSchema);

export default Session;
