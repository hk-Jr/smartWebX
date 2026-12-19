import mongoose from 'mongoose';

export const DEFAULT_SYSTEM_SETTINGS = Object.freeze({
  llm_provider: 'smart_local',
  llm_model: 'gemini-2.5-flash',
  embedding_provider: 'chroma_default',
  embedding_model: 'text-embedding-004',
  chunk_size: 500,
  chunk_overlap: 50,
  top_k: 4,
  similarity_threshold: 0.3,
  gemini_api_key: '',
  openai_api_key: '',
  ollama_base_url: 'http://localhost:11434',
});

const systemSettingSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
      maxlength: 100,
    },
    value: {
      type: mongoose.Schema.Types.Mixed,
      default: '',
    },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

export const SystemSetting =
  mongoose.models.SystemSetting ||
  mongoose.model('SystemSetting', systemSettingSchema);

export default SystemSetting;
