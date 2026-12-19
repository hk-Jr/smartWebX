"""FastAPI application and WebSocket inference server for SmartXWeb AI Service."""

from contextlib import asynccontextmanager
import json
import time
from typing import Any, Dict, Optional

from fastapi import (
    FastAPI,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
import httpx

from app.config import get_settings
from app.intelligence_engine import (
    EmbeddingService,
    IntelligenceEngine,
    StreamPhaseClassifier,
    VectorStore,
)
from app.schemas import (
    FetchSourceRequest,
    FetchSourceResponse,
    HealthResponse,
    IngestDocumentResponse,
    LiveBatchEmbedRequest,
    LiveBatchEmbedResponse,
    OllamaModelsResponse,
    RagAnswerRequest,
    RagAnswerResponse,
    STREAM_PHASES,
    StreamAnalysisResponse,
    StreamControlRequest,
    VectorSearchRequest,
    VectorSearchResponse,
)
from app.stream_preprocessor import StreamFeaturePreprocessor


class InferencePipeline:
    """Singleton lifecycle holder for Stage 1 and Stage 2 ML/RAG engines."""

    def __init__(self) -> None:
        self.stage1: Optional[StreamFeaturePreprocessor] = None
        self.vector_store: Optional[VectorStore] = None
        self.embedding_service: Optional[EmbeddingService] = None
        self.stream_classifier: Optional[StreamPhaseClassifier] = None
        self.engine: Optional[IntelligenceEngine] = None
        self.ready: bool = False
        self.vector_count: int = 0

    @property
    def is_ready(self) -> bool:
        """Return whether both Stage 1 and Stage 2 components are loaded."""
        return bool(
            self.ready
            and self.stage1 is not None
            and self.vector_store is not None
            and self.stream_classifier is not None
            and self.engine is not None
        )

    def load(self) -> None:
        """Load Stage 1 preprocessor and Stage 2 RAG/classifier models once."""
        if self.engine is not None or self.stage1 is not None:
            self.clear()

        settings = get_settings()
        stage1 = StreamFeaturePreprocessor()
        vector_store = VectorStore(chroma_dir=settings.chroma_dir)
        embedding_service = EmbeddingService(
            provider=settings.default_embedding_provider,
            model=settings.default_embedding_model,
        )
        engine = IntelligenceEngine(
            preprocessor=stage1,
            vector_store=vector_store,
            embedding_service=embedding_service,
        )
        self.vector_count = engine.warmup()
        self.stage1 = stage1
        self.vector_store = vector_store
        self.embedding_service = embedding_service
        self.stream_classifier = engine.stream_classifier
        self.engine = engine
        self.ready = True

    def clear(self) -> None:
        """Release models and stop background worker threads on shutdown."""
        self.ready = False
        if self.engine is not None:
            try:
                self.engine.shutdown()
            except Exception:
                pass
        elif self.stage1 is not None:
            try:
                self.stage1.shutdown()
            except Exception:
                pass
        self.engine = None
        self.stream_classifier = None
        self.embedding_service = None
        self.vector_store = None
        self.stage1 = None
        self.vector_count = 0


pipeline = InferencePipeline()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize inference models once on startup and clear them on shutdown."""
    pipeline.load()
    _app.state.pipeline = pipeline
    try:
        yield
    finally:
        pipeline.clear()
        _app.state.pipeline = pipeline


_startup_settings = get_settings()

app = FastAPI(
    title=_startup_settings.app_name,
    version=_startup_settings.version,
    lifespan=lifespan,
)

_cors_origins = [
    origin.strip()
    for origin in _startup_settings.cors_origins.split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


def _require_engine() -> IntelligenceEngine:
    """Ensure the inference pipeline has completed startup initialization."""
    if not pipeline.is_ready or pipeline.engine is None:
        raise HTTPException(status_code=503, detail="Models still loading")
    return pipeline.engine


def _process_frame_bytes(raw_bytes: bytes) -> StreamAnalysisResponse:
    """Run synchronous Stage 1 + Stage 2 frame analysis inside the worker threadpool."""
    if not pipeline.is_ready or pipeline.engine is None:
        raise RuntimeError("Models still loading")
    return pipeline.engine.analyze_frame(raw_bytes)


def _clean_optional_str(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    stripped = value.strip()
    return stripped if stripped else None


def _parse_optional_int(value: Optional[str], field_name: str) -> Optional[int]:
    if value is None:
        return None
    stripped = value.strip()
    if not stripped:
        return None
    try:
        return int(stripped)
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail=f"Invalid integer for '{field_name}': {value}",
        ) from exc


@app.get("/", tags=["System"])
async def root() -> Dict[str, Any]:
    """Service discovery summary."""
    ready = pipeline.is_ready
    return {
        "service": "ai-service",
        "status": "ok" if ready else "loading",
        "health_url": "/health",
        "ws_url": "/ws/analyze",
    }


@app.get("/health", response_model=HealthResponse, tags=["System"])
async def health() -> HealthResponse:
    """Return model readiness, Stage 1/Stage 2 metadata, and canonical stream phases."""
    ready = pipeline.is_ready
    return HealthResponse(
        status="ok" if ready else "loading",
        service="ai-service",
        stage1_processor=StreamFeaturePreprocessor.STAGE_NAME,
        stage2_model=StreamPhaseClassifier.MODEL_NAME,
        model_loaded=ready,
        classes=list(STREAM_PHASES),
    )


@app.websocket("/ws/analyze")
async def ws_analyze(websocket: WebSocket) -> None:
    """Low-latency WebSocket endpoint classifying binary/text JSON telemetry frames."""
    await websocket.accept()
    if not pipeline.is_ready or pipeline.engine is None:
        await websocket.send_json({"error": "Models still loading", "code": 503})
        await websocket.close(code=1013)
        return

    while True:
        try:
            message = await websocket.receive()
        except WebSocketDisconnect:
            break

        if message.get("type") == "websocket.disconnect":
            break

        raw_bytes: Optional[bytes] = message.get("bytes")
        if raw_bytes is None:
            text_data = message.get("text")
            if text_data is None:
                continue
            stripped = text_data.strip()
            if stripped == "ping":
                try:
                    await websocket.send_json({"type": "pong"})
                except WebSocketDisconnect:
                    break
                continue
            if stripped.startswith("{"):
                try:
                    parsed = json.loads(stripped)
                    if isinstance(parsed, dict) and parsed.get("type") == "ping":
                        try:
                            await websocket.send_json({"type": "pong"})
                        except WebSocketDisconnect:
                            break
                        continue
                except json.JSONDecodeError:
                    pass
            raw_bytes = text_data.encode("utf-8")

        try:
            try:
                started = time.perf_counter()
                result = await run_in_threadpool(_process_frame_bytes, raw_bytes)
                result.inference_ms = round((time.perf_counter() - started) * 1000.0, 2)
                await websocket.send_json(result.model_dump())
            except ValueError as exc:
                await websocket.send_json({"error": str(exc), "code": 400})
            except WebSocketDisconnect:
                break
            except Exception as exc:
                await websocket.send_json({"error": str(exc), "code": 500})
        except WebSocketDisconnect:
            break


@app.post(
    "/internal/documents/ingest",
    response_model=IngestDocumentResponse,
    tags=["Internal"],
)
async def internal_ingest_document(
    file: UploadFile = File(...),
    document_id: str = Form(...),
    original_name: Optional[str] = Form(default=None),
    file_type: str = Form(default=""),
    chunk_size: Optional[str] = Form(default=None),
    chunk_overlap: Optional[str] = Form(default=None),
    embedding_provider: Optional[str] = Form(default=None),
    embedding_model: Optional[str] = Form(default=None),
    gemini_key: Optional[str] = Form(default=None),
    openai_key: Optional[str] = Form(default=None),
) -> IngestDocumentResponse:
    """Parse, chunk, embed, and index an uploaded document into ChromaDB."""
    engine = _require_engine()
    parsed_chunk_size = _parse_optional_int(chunk_size, "chunk_size")
    parsed_chunk_overlap = _parse_optional_int(chunk_overlap, "chunk_overlap")

    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    resolved_name = _clean_optional_str(original_name) or file.filename or "document"
    resolved_type = _clean_optional_str(file_type) or ""

    try:
        return await run_in_threadpool(
            engine.ingest_document,
            file_bytes=file_bytes,
            document_id=document_id,
            original_name=resolved_name,
            file_type=resolved_type,
            chunk_size=parsed_chunk_size,
            chunk_overlap=parsed_chunk_overlap,
            embedding_provider=_clean_optional_str(embedding_provider),
            embedding_model=_clean_optional_str(embedding_model),
            gemini_key=_clean_optional_str(gemini_key),
            openai_key=_clean_optional_str(openai_key),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500, detail=f"Document ingestion failed: {exc}"
        ) from exc


@app.delete("/internal/vectors/document/{document_id}", tags=["Internal"])
async def internal_delete_document_vectors(document_id: str) -> Dict[str, str]:
    """Delete all ChromaDB chunks belonging to ``document_id``."""
    engine = _require_engine()
    await run_in_threadpool(engine.delete_document_vectors, document_id)
    return {"status": "deleted", "document_id": document_id}


@app.delete("/internal/vectors/stream", tags=["Internal"])
async def internal_delete_stream_vectors() -> Dict[str, str]:
    """Delete all ChromaDB chunks tagged with ``source_type='live_stream'``."""
    engine = _require_engine()
    await run_in_threadpool(engine.delete_stream_vectors)
    return {"status": "deleted", "scope": "live_stream"}


@app.delete("/internal/vectors/source/{source_id}", tags=["Internal"])
async def internal_delete_source_vectors(source_id: str) -> Dict[str, str]:
    """Delete all ChromaDB chunks associated with ``source_id``."""
    engine = _require_engine()
    await run_in_threadpool(engine.delete_source_vectors, source_id)
    return {"status": "deleted", "source_id": source_id}


@app.post("/internal/search", response_model=VectorSearchResponse, tags=["Internal"])
async def internal_search(payload: VectorSearchRequest) -> VectorSearchResponse:
    """Run semantic similarity search across ChromaDB vectors."""
    engine = _require_engine()
    return await run_in_threadpool(engine.search, payload)


@app.post("/internal/rag/answer", response_model=RagAnswerResponse, tags=["Internal"])
async def internal_rag_answer(payload: RagAnswerRequest) -> RagAnswerResponse:
    """Run grounded retrieval + PromptBrain LLM answer generation."""
    engine = _require_engine()
    return await run_in_threadpool(engine.answer_rag, payload)


@app.post(
    "/internal/stream/embed-batch",
    response_model=LiveBatchEmbedResponse,
    tags=["Internal"],
)
async def internal_stream_embed_batch(
    payload: LiveBatchEmbedRequest,
) -> LiveBatchEmbedResponse:
    """Embed and upsert a batch of live DB events into ChromaDB."""
    engine = _require_engine()
    return await run_in_threadpool(engine.embed_live_batch, payload)


@app.post("/internal/stream/control", tags=["Internal"])
async def internal_stream_control(payload: StreamControlRequest) -> Dict[str, Any]:
    """Dispatch stream simulator control actions and return status or metrics."""
    engine = _require_engine()
    try:
        return await run_in_threadpool(engine.control_stream, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post(
    "/internal/stream/fetch-source",
    response_model=FetchSourceResponse,
    tags=["Internal"],
)
async def internal_stream_fetch_source(
    payload: FetchSourceRequest,
) -> FetchSourceResponse:
    """Fetch and normalize records from an ``api_poll`` or ``file_watch`` source."""
    engine = _require_engine()
    try:
        return await run_in_threadpool(engine.fetch_source, payload)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=400, detail=f"Failed to fetch external source: {exc}"
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=400, detail=f"Source parsing failed: {exc}"
        ) from exc


@app.get(
    "/internal/ollama/models",
    response_model=OllamaModelsResponse,
    tags=["Internal"],
)
async def internal_ollama_models(
    ollama_url: Optional[str] = Query(default=None),
) -> OllamaModelsResponse:
    """Discover locally installed Ollama models from ``/api/tags``."""
    return await run_in_threadpool(IntelligenceEngine.get_ollama_models, ollama_url)
