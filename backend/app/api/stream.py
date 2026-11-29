import time
from typing import List, Optional, Dict, Any
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from app.services.stream_engine import stream_engine, PRODUCT_CATEGORIES
from app.services.retrieval_engine import retrieval_engine
from app.services.llm_service import LLMService
from app.schemas.chat import Citation

router = APIRouter(prefix="/stream", tags=["stream"])

class StreamStartRequest(BaseModel):
    speed: Optional[float] = Field(1.0, ge=0.1, le=10.0, description="Speed multiplier (1x, 2x, 5x)")

class TriggerSpikeRequest(BaseModel):
    categories: List[str] = Field(..., min_length=1, description="List of category names to surge")

class StreamAskRequest(BaseModel):
    question: str = Field(..., min_length=1, description="Operational question about stream")
    top_k: Optional[int] = Field(4, ge=1, le=20)

class StreamAskResponse(BaseModel):
    question: str
    answer: str
    citations: List[Citation]
    model_used: str
    latency_ms: float

@router.post("/start")
def start_stream(
    req: Optional[StreamStartRequest] = None,
    speed: Optional[float] = Query(None, ge=0.1, le=10.0)
):
    """Starts or resumes order simulation with speed multiplier."""
    effective_speed = 1.0
    if req and req.speed is not None:
        effective_speed = req.speed
    elif speed is not None:
        effective_speed = speed

    stream_engine.start(speed=effective_speed)
    status = stream_engine.get_status()
    return {
        "status": "started",
        **status
    }

@router.post("/pause")
def pause_stream():
    """Pauses real-time order generation."""
    stream_engine.pause()
    status = stream_engine.get_status()
    return {
        "status": "paused",
        **status
    }

@router.post("/resume")
def resume_stream():
    """Resumes real-time order generation."""
    stream_engine.resume()
    status = stream_engine.get_status()
    return {
        "status": "resumed",
        **status
    }

@router.post("/reset")
def reset_stream():
    """Clears live metrics, resets phase/history, and removes stream vectors from ChromaDB."""
    stream_engine.reset()
    status = stream_engine.get_status()
    return {
        "status": "reset",
        **status
    }

@router.get("/status")
def get_stream_status():
    """Returns engine execution status and configuration."""
    return stream_engine.get_status()

@router.get("/metrics")
def get_stream_metrics():
    """Returns per-category counts, velocities, active spikes, dormant categories, and recent event logs."""
    return stream_engine.get_metrics()

@router.get("/categories")
def get_categories():
    """Returns the 10 defined product categories."""
    return {"categories": PRODUCT_CATEGORIES}

@router.post("/trigger-spike")
def trigger_spike(req: TriggerSpikeRequest):
    """Manually forces a SPIKE_PHASE on the specified categories."""
    invalid = [c for c in req.categories if c not in PRODUCT_CATEGORIES]
    if invalid:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid categories: {invalid}. Must be in defined categories."
        )

    event_log = stream_engine.trigger_spike(req.categories)
    return {
        "status": "spike_triggered",
        "surging_categories": req.categories,
        "current_phase": stream_engine.current_phase.value,
        "event_log": event_log
    }

@router.post("/ask", response_model=StreamAskResponse)
def ask_stream(req: StreamAskRequest):
    """Directly answers operational questions against the live stream RAG vector memory."""
    start_time = time.perf_counter()

    citations, context_str = retrieval_engine.retrieve(
        query=req.question,
        top_k=req.top_k or 4,
        similarity_threshold=0.1,
        source_type_filter="live_stream"
    )

    answer_text, model_used = LLMService.generate_answer(
        question=req.question,
        context=context_str,
        provider="smart_local"
    )

    latency = round((time.perf_counter() - start_time) * 1000, 2)

    return StreamAskResponse(
        question=req.question,
        answer=answer_text,
        citations=citations,
        model_used=model_used,
        latency_ms=latency
    )
