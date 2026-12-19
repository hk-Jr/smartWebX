"""Configuration management for the SmartXWeb AI inference service."""

from functools import lru_cache
from pathlib import Path
from typing import List

from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    """Typed environment settings loaded from ``ai-service/.env``."""

    app_name: str = "SmartXWeb AI Service"
    version: str = "2.0.0"

    port: int = 8000
    host: str = "0.0.0.0"
    torch_device: str = "cpu"
    cors_origins: str = "http://localhost:5000,http://127.0.0.1:5000,http://localhost:5173"

    chroma_subdir: str = "data/chroma"
    models_subdir: str = "models"

    default_chunk_size: int = 500
    default_chunk_overlap: int = 50
    default_top_k: int = 4
    default_similarity_threshold: float = 0.3

    default_llm_provider: str = "smart_local"
    default_llm_model: str = "gemini-2.5-flash"
    default_embedding_provider: str = "chroma_default"
    default_embedding_model: str = "text-embedding-004"

    ollama_base_url: str = "http://localhost:11434"
    gemini_api_key: str = ""
    openai_api_key: str = ""

    model_config = SettingsConfigDict(
        env_file=str(BASE_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def chroma_dir(self) -> Path:
        """Resolved directory path for the persistent ChromaDB store."""
        target = Path(self.chroma_subdir)
        resolved = target if target.is_absolute() else (BASE_DIR / target)
        resolved.mkdir(parents=True, exist_ok=True)
        return resolved

    @property
    def models_dir(self) -> Path:
        """Resolved directory path for cached or local model artifacts."""
        target = Path(self.models_subdir)
        resolved = target if target.is_absolute() else (BASE_DIR / target)
        resolved.mkdir(parents=True, exist_ok=True)
        return resolved

    @property
    def cors_origin_list(self) -> List[str]:
        """Comma-separated CORS origins parsed into a clean list."""
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached Settings singleton (call ``cache_clear()`` in tests)."""
    return Settings()
