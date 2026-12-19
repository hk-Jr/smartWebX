import mongoose from 'mongoose';
import {
  STREAM_PHASES,
  createCategoryZeroMap,
  createPhaseZeroMap,
} from '../constants/streamPhases.js';

const probabilitiesSchema = new mongoose.Schema(
  {
    STEADY_PHASE: { type: Number, default: 0 },
    SPIKE_PHASE: { type: Number, default: 0 },
    INVERSION_PHASE: { type: Number, default: 0 },
    RANDOM_SCATTER_PHASE: { type: Number, default: 0 },
  },
  { _id: false }
);

const streamLogSchema = new mongoose.Schema(
  {
    sessionId: {
      type: String,
      required: true,
      index: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
    activeStream: {
      type: Boolean,
      default: true,
    },
    dominantPhase: {
      type: String,
      enum: [...STREAM_PHASES, null],
      default: null,
      index: true,
    },
    confidence: {
      type: Number,
      default: 0,
      min: 0,
      max: 1,
    },
    probabilities: {
      type: probabilitiesSchema,
      default: () => createPhaseZeroMap(),
    },
    categoryVelocities: {
      type: mongoose.Schema.Types.Mixed,
      default: () => createCategoryZeroMap(),
    },
    categoryShares: {
      type: mongoose.Schema.Types.Mixed,
      default: () => createCategoryZeroMap(),
    },
    surgingCategories: {
      type: [String],
      default: [],
    },
    dormantCategories: {
      type: [String],
      default: [],
    },
    totalVelocity: {
      type: Number,
      default: 0,
    },
    totalOrders: {
      type: Number,
      default: 0,
    },
    narrative: {
      type: String,
      default: null,
    },
    vectorId: {
      type: String,
      default: null,
    },
    aiInferenceMs: {
      type: Number,
      default: 0,
    },
    gatewayLatencyMs: {
      type: Number,
      default: 0,
    },
    stage1Processor: {
      type: String,
      default: 'StreamFeaturePreprocessor',
    },
    stage2Model: {
      type: String,
      default: 'StreamPhaseClassifier + SmartX RAG',
    },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

streamLogSchema.index({ sessionId: 1, timestamp: -1 });
streamLogSchema.index({ dominantPhase: 1, timestamp: -1 });

export const StreamLog =
  mongoose.models.StreamLog || mongoose.model('StreamLog', streamLogSchema);

export default StreamLog;
