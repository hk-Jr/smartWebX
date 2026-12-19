import crypto from 'node:crypto';
import mongoose from 'mongoose';

const citationSchema = new mongoose.Schema(
  {
    document_id: { type: String, required: true },
    document_name: { type: String, required: true },
    page_number: { type: Number, default: 1 },
    chunk_index: { type: Number, default: 0 },
    similarity_score: { type: Number, default: 0 },
    content_snippet: { type: String, default: '' },
    token_count: { type: Number, default: 0 },
    timestamp: { type: String, default: null },
    phase: { type: String, default: null },
    source_type: { type: String, default: 'document' },
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: () => crypto.randomUUID(),
    },
    conversationId: {
      type: String,
      required: true,
      index: true,
    },
    role: {
      type: String,
      enum: ['user', 'assistant'],
      required: true,
    },
    content: {
      type: String,
      required: true,
    },
    citations: {
      type: [citationSchema],
      default: [],
    },
    modelUsed: {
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

messageSchema.index({ conversationId: 1, createdAt: 1 });
messageSchema.index({ role: 1, createdAt: -1 });

export const Message =
  mongoose.models.Message || mongoose.model('Message', messageSchema);

export default Message;
