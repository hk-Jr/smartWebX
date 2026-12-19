"""Pydantic v2 contracts and canonical domain constants for the AI microservice."""

from datetime import datetime
from enum import Enum
from typing import Any, Dict, List, Literal, Optional, Union

from pydantic import BaseModel, Field

STREAM_PHASES: List[str] = [
    "STEADY_PHASE",
    "SPIKE_PHASE",
    "INVERSION_PHASE",
    "RANDOM_SCATTER_PHASE",
]

PRODUCT_CATEGORIES: List[str] = [
    "Smartphones & Tablets",
    "Laptops & Workstations",
    "Audio & Headphones",
    "Gaming Consoles & Gear",
    "Casual Wear & Apparel",
    "Footwear & Sneakers",
    "Home Decor & Lighting",
    "Kitchenware & Appliances",
    "Fitness & Outdoor Equipment",
    "Books & Stationery",
]


class StreamPhase(str, Enum):
    """Canonical real-time operational traffic phases."""

    STEADY_PHASE = "STEADY_PHASE"
    SPIKE_PHASE = "SPIKE_PHASE"
    INVERSION_PHASE = "INVERSION_PHASE"
    RANDOM_SCATTER_PHASE = "RANDOM_SCATTER_PHASE"


class HealthResponse(BaseModel):
    """Service readiness payload exposed at ``GET /health``."""

    status: str = "ok"
    service: str = "ai-service"
    stage1_processor: str = "StreamFeaturePreprocessor"
    stage2_model: str = "StreamPhaseClassifier + SmartX RAG"
    model_loaded: bool = True
    classes: List[str] = Field(default_factory=lambda: list(STREAM_PHASES))


class StreamAnalysisResponse(BaseModel):
    """Real-time Stage 1 + Stage 2 stream inference payload over ``/ws/analyze``."""

    active_stream: bool = False
    dominant_phase: Optional[str] = None
    confidence: float = Field(0.0, ge=0.0, le=1.0)
    probabilities: Dict[str, float] = Field(
        default_factory=lambda: {phase: 0.0 for phase in STREAM_PHASES}
    )
    category_velocities: Dict[str, float] = Field(default_factory=dict)
    category_shares: Dict[str, float] = Field(default_factory=dict)
    surging_categories: List[str] = Field(default_factory=list)
    dormant_categories: List[str] = Field(default_factory=list)
    total_velocity: float = 0.0
    total_orders: int = 0
    narrative: Optional[str] = None
    vector_id: Optional[str] = None
    inference_ms: float = 0.0
    stage1_processor: str = "StreamFeaturePreprocessor"
    stage2_model: str = "StreamPhaseClassifier + SmartX RAG"


class ChunkItemSchema(BaseModel):
    """Indexed document chunk metadata returned to the Node persistence layer."""

    chunk_index: int
    page_number: int
    content: str
    token_count: int
    vector_id: str


class IngestDocumentResponse(BaseModel):
    """Response from ``POST /internal/documents/ingest``."""

    document_id: str = ""
    total_pages: int
    total_characters: int
    total_chunks: int
    chunks: List[ChunkItemSchema] = Field(default_factory=list)


class CitationSchema(BaseModel):
    """Grounded source reference produced by ChromaDB semantic retrieval."""

    document_id: str
    document_name: str
    page_number: int
    chunk_index: int
    similarity_score: float
    content_snippet: str
    token_count: Optional[int] = 0
    timestamp: Optional[str] = None
    phase: Optional[str] = None
    source_type: Optional[str] = None


class VectorSearchRequest(BaseModel):
    """Request payload for ``POST /internal/search``."""

    query: str = Field(..., min_length=1)
    top_k: int = Field(5, ge=1, le=50)
    similarity_threshold: float = Field(0.0, ge=0.0, le=1.0)
    document_ids: Optional[List[str]] = None
    source_type_filter: Optional[str] = "all"
    embedding_provider: Optional[str] = None
    embedding_model: Optional[str] = None
    gemini_key: Optional[str] = None
    openai_key: Optional[str] = None


class VectorSearchResponse(BaseModel):
    """Response payload for ``POST /internal/search``."""

    query: str
    total_results: int
    results: List[CitationSchema] = Field(default_factory=list)


class RagAnswerRequest(BaseModel):
    """Request payload for ``POST /internal/rag/answer``."""

    question: str = Field(..., min_length=1)
    top_k: int = Field(4, ge=1, le=50)
    similarity_threshold: float = Field(0.3, ge=0.0, le=1.0)
    document_ids: Optional[List[str]] = None
    source_type_filter: Optional[str] = "all"
    provider: Optional[str] = None
    model: Optional[str] = None
    embedding_provider: Optional[str] = None
    embedding_model: Optional[str] = None
    gemini_key: Optional[str] = None
    openai_key: Optional[str] = None
    ollama_url: Optional[str] = None
    live_db_context: Optional[str] = None


class RagAnswerResponse(BaseModel):
    """Response payload for ``POST /internal/rag/answer``."""

    answer: str
    citations: List[CitationSchema] = Field(default_factory=list)
    model_used: str
    intent: Optional[str] = None
    latency_ms: Optional[float] = None


class LiveEventInputSchema(BaseModel):
    """Normalized live telemetry or operational database event."""

    event_type: str = "event"
    entity: str = Field(..., min_length=1)
    metric_value: Optional[float] = None
    unit: Optional[str] = None
    summary_text: Optional[str] = None
    payload: Optional[Dict[str, Any]] = None
    dedup_key: Optional[str] = None
    event_timestamp: Optional[Union[datetime, str]] = None


class LiveBatchEmbedRequest(BaseModel):
    """Request payload for ``POST /internal/stream/embed-batch``."""

    source_id: str = "push_default"
    source_name: str = "Live Push Feed"
    events: List[LiveEventInputSchema] = Field(default_factory=list)
    embedding_provider: Optional[str] = None
    embedding_model: Optional[str] = None
    gemini_key: Optional[str] = None
    openai_key: Optional[str] = None


class LiveBatchEmbedResponse(BaseModel):
    """Response payload for ``POST /internal/stream/embed-batch``."""

    vector_id: Optional[str] = None
    chunk_index: Optional[int] = None
    narrative: Optional[str] = None
    indexed_count: int = 0


class StreamControlRequest(BaseModel):
    """Request payload for ``POST /internal/stream/control``."""

    action: Literal["start", "pause", "resume", "reset", "spike", "status", "metrics"]
    speed: Optional[float] = Field(default=None, ge=0.1, le=10.0)
    auto_cycle_phases: Optional[bool] = None
    categories: Optional[List[str]] = None


class FetchSourceRequest(BaseModel):
    """Request payload for ``POST /internal/stream/fetch-source``."""

    source_type: Literal["api_poll", "file_watch"]
    endpoint_or_path: str = Field(..., min_length=1)
    source_name: str = "Live Source"
    config: Optional[Dict[str, Any]] = None


class FetchSourceResponse(BaseModel):
    """Normalized records returned by ``POST /internal/stream/fetch-source``."""

    items: List[LiveEventInputSchema] = Field(default_factory=list)
    total_items: int = 0


class OllamaModelsResponse(BaseModel):
    """Response payload for ``GET /internal/ollama/models``."""

    ollama_url: str
    available_models: List[str] = Field(default_factory=list)
