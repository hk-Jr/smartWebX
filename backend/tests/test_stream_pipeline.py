import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.database import engine, Base
from app.services.stream_engine import (
    stream_engine,
    PRODUCT_CATEGORIES,
    StreamPhase
)
from app.services.vector_store import vector_store
from app.services.retrieval_engine import retrieval_engine
from app.services.prompt_brain import PromptBrain, TaskIntent
from app.services.llm_service import LLMService

client = TestClient(app)

@pytest.fixture(scope="session", autouse=True)
def setup_test_db():
    Base.metadata.create_all(bind=engine)
    yield
    # Clean up after test session
    stream_engine.reset()

def test_ten_product_categories():
    """Verify exactly 10 defined categories exist with required names."""
    expected = [
        "Smartphones & Tablets",
        "Laptops & Workstations",
        "Audio & Headphones",
        "Gaming Consoles & Gear",
        "Casual Wear & Apparel",
        "Footwear & Sneakers",
        "Home Decor & Lighting",
        "Kitchenware & Appliances",
        "Fitness & Outdoor Equipment",
        "Books & Stationery"
    ]
    assert len(PRODUCT_CATEGORIES) == 10
    assert set(PRODUCT_CATEGORIES) == set(expected)

def test_stream_engine_state_and_spike_triggering():
    """Verify engine start, pause, resume, reset, and manual spike triggering."""
    stream_engine.reset()

    # Start simulation
    stream_engine.start(speed=2.0)
    assert stream_engine.is_running is True
    assert stream_engine.is_paused is False
    assert stream_engine.speed == 2.0

    # Pause simulation
    stream_engine.pause()
    assert stream_engine.is_paused is True

    # Resume simulation
    stream_engine.resume()
    assert stream_engine.is_paused is False

    # Manual Spike Trigger
    spike_targets = ["Audio & Headphones", "Footwear & Sneakers"]
    stream_engine.trigger_spike(spike_targets)

    assert stream_engine.current_phase == StreamPhase.SPIKE_PHASE
    assert set(stream_engine.surging_categories) == set(spike_targets)

    # Check that surging categories receive 100-300 orders/min
    for cat in spike_targets:
        assert 100.0 <= stream_engine.rates[cat] <= 300.0

    # Check non-spiking categories receive 0-5 orders/min
    for cat in PRODUCT_CATEGORIES:
        if cat not in spike_targets:
            assert 0.0 <= stream_engine.rates[cat] <= 5.0

    # Reset
    stream_engine.reset()
    assert stream_engine.total_orders == 0
    assert all(count == 0 for count in stream_engine.category_counts.values())

def test_stream_phase_transitions():
    """Verify phase simulation behavior across all 4 traffic phases."""
    # 1. STEADY_PHASE: 15-40 orders/min across all categories
    stream_engine._apply_phase_rates(StreamPhase.STEADY_PHASE)
    assert stream_engine.current_phase == StreamPhase.STEADY_PHASE
    for c in PRODUCT_CATEGORIES:
        assert 15.0 <= stream_engine.rates[c] <= 40.0

    # 2. SPIKE_PHASE: 2-3 categories surging (100-300), others 0-5
    stream_engine._apply_phase_rates(StreamPhase.SPIKE_PHASE)
    assert stream_engine.current_phase == StreamPhase.SPIKE_PHASE
    assert 2 <= len(stream_engine.surging_categories) <= 3
    for c in stream_engine.surging_categories:
        assert 100.0 <= stream_engine.rates[c] <= 300.0

    surging_before_inversion = list(stream_engine.surging_categories)

    # 3. INVERSION_PHASE: Previous surging drop to 0, dormant categories surge
    stream_engine._apply_phase_rates(StreamPhase.INVERSION_PHASE)
    assert stream_engine.current_phase == StreamPhase.INVERSION_PHASE
    for c in surging_before_inversion:
        assert stream_engine.rates[c] == 0.0
        assert c in stream_engine.dormant_categories

    assert 2 <= len(stream_engine.surging_categories) <= 3
    for c in stream_engine.surging_categories:
        assert c not in surging_before_inversion
        assert 100.0 <= stream_engine.rates[c] <= 300.0

    # 4. RANDOM_SCATTER_PHASE: 4-6 categories with erratic bursts (30-120)
    stream_engine._apply_phase_rates(StreamPhase.RANDOM_SCATTER_PHASE)
    assert stream_engine.current_phase == StreamPhase.RANDOM_SCATTER_PHASE
    elevated = [c for c in PRODUCT_CATEGORIES if stream_engine.rates[c] >= 30.0]
    assert 4 <= len(elevated) <= 6

def test_narrative_generation_and_chromadb_upsert():
    """Verify narrative chunk format, in-memory log history, and vector store upsert."""
    stream_engine.reset()

    # Trigger spike for predictable narrative verification
    spike_targets = ["Smartphones & Tablets", "Gaming Consoles & Gear"]
    stream_engine.trigger_spike(spike_targets)

    # Generate narrative chunk
    log_chunk = stream_engine.generate_narrative_chunk()
    narrative = log_chunk["narrative"]

    # Verify Format
    assert "[Operational Event Log -" in narrative
    assert "Phase: SPIKE_PHASE" in narrative
    assert "Total Volume:" in narrative
    assert "Smartphones & Tablets" in narrative
    assert "Gaming Consoles & Gear" in narrative
    assert "orders/min" in narrative

    # Verify history tracking
    assert len(stream_engine.recent_event_logs) >= 1
    latest_log = stream_engine.recent_event_logs[-1]
    assert latest_log["phase"] == "SPIKE_PHASE"
    assert "Smartphones & Tablets" in latest_log["surging_categories"]

    # Verify ChromaDB deletion
    stream_engine.reset()
    # Check that stream chunks are cleaned up from ChromaDB
    hits = vector_store.query(
        query_embedding=[0.0] * 384,
        top_k=5,
        source_type="live_stream"
    )
    assert len(hits) == 0

def test_retrieval_engine_source_type_filter():
    """Verify retrieval engine filtering for live_stream vs document vs all."""
    stream_engine.reset()

    # Generate an operational log chunk in vector store
    stream_engine.trigger_spike(["Smartphones & Tablets", "Gaming Consoles & Gear"])
    stream_engine.generate_narrative_chunk()

    # 1. Retrieve with live_stream filter
    citations, context = retrieval_engine.retrieve(
        query="Which categories are experiencing surges and high order volume?",
        top_k=2,
        similarity_threshold=0.05,
        source_type_filter="live_stream"
    )

    assert len(citations) >= 1
    top_citation = citations[0]
    assert top_citation.document_name == "Live Stream Operational Log"
    assert top_citation.source_type == "live_stream"
    assert top_citation.timestamp is not None
    assert top_citation.phase == "SPIKE_PHASE"
    assert "Smartphones & Tablets" in context or "Gaming Consoles" in context

    # 2. Retrieve with document filter (must NOT return live_stream logs)
    citations_doc, _ = retrieval_engine.retrieve(
        query="Which categories are experiencing surges?",
        top_k=5,
        similarity_threshold=0.05,
        source_type_filter="document"
    )
    for c in citations_doc:
        assert c.source_type != "live_stream"
        assert c.document_name != "Live Stream Operational Log"

def test_prompt_brain_operational_intent():
    """Verify operational query intent detection and system prompt directives."""
    # Intent Detection
    assert PromptBrain.detect_intent("Which categories are spiking right now?") == TaskIntent.OPERATIONAL_STREAM
    assert PromptBrain.detect_intent("What is the current order velocity and dormant category?") == TaskIntent.OPERATIONAL_STREAM
    assert PromptBrain.detect_intent("Explain the demand inversion and volume shift") == TaskIntent.OPERATIONAL_STREAM
    assert PromptBrain.detect_intent("Show me live operations traffic surge") == TaskIntent.OPERATIONAL_STREAM

    # Operational Directives in System Prompt
    system_prompt = PromptBrain.get_system_prompt(TaskIntent.OPERATIONAL_STREAM)
    assert "When answering questions regarding live operations, orders, spikes, or market shifts" in system_prompt
    assert "Always highlight which categories are surging and which are dormant" in system_prompt
    assert "ZERO-HALLUCINATION POLICY" in system_prompt

def test_stream_rest_endpoints():
    """Verify all FastAPI REST endpoints for the streaming pipeline."""
    stream_engine.reset()

    # 1. POST /api/stream/start
    res_start = client.post("/api/stream/start", json={"speed": 2.0})
    assert res_start.status_code == 200
    start_data = res_start.json()
    assert start_data["status"] == "started"
    assert start_data["is_running"] is True
    assert start_data["speed"] == 2.0

    # 2. GET /api/stream/status
    res_status = client.get("/api/stream/status")
    assert res_status.status_code == 200
    status_data = res_status.json()
    assert status_data["is_running"] is True
    assert "current_phase" in status_data
    assert "uptime_seconds" in status_data

    # 3. GET /api/stream/categories
    res_cats = client.get("/api/stream/categories")
    assert res_cats.status_code == 200
    assert len(res_cats.json()["categories"]) == 10

    # 4. POST /api/stream/pause
    res_pause = client.post("/api/stream/pause")
    assert res_pause.status_code == 200
    assert res_pause.json()["is_paused"] is True

    # 5. POST /api/stream/resume
    res_resume = client.post("/api/stream/resume")
    assert res_resume.status_code == 200
    assert res_resume.json()["is_paused"] is False

    # 6. POST /api/stream/trigger-spike
    spike_payload = {"categories": ["Laptops & Workstations", "Books & Stationery"]}
    res_spike = client.post("/api/stream/trigger-spike", json=spike_payload)
    assert res_spike.status_code == 200
    spike_data = res_spike.json()
    assert spike_data["status"] == "spike_triggered"
    assert "Laptops & Workstations" in spike_data["surging_categories"]

    # 7. Invalid category spike trigger
    res_invalid_spike = client.post("/api/stream/trigger-spike", json={"categories": ["Non-Existent Category"]})
    assert res_invalid_spike.status_code == 400

    # 8. GET /api/stream/metrics
    res_metrics = client.get("/api/stream/metrics")
    assert res_metrics.status_code == 200
    metrics_data = res_metrics.json()
    assert "per_category_velocities" in metrics_data
    assert "per_category_shares" in metrics_data
    assert "active_spikes" in metrics_data
    assert "recent_event_logs" in metrics_data
    assert len(metrics_data["recent_event_logs"]) >= 1

    # 9. POST /api/stream/ask
    ask_payload = {
        "question": "Which categories are surging in the current operational phase?",
        "top_k": 3
    }
    res_ask = client.post("/api/stream/ask", json=ask_payload)
    assert res_ask.status_code == 200
    ask_data = res_ask.json()
    assert "answer" in ask_data
    assert len(ask_data["citations"]) >= 1
    assert ask_data["citations"][0]["document_name"] == "Live Stream Operational Log"
    assert "Laptops & Workstations" in ask_data["answer"] or "Books & Stationery" in ask_data["answer"]

    # 10. POST /api/chat/ask with source_type_filter="live_stream"
    chat_payload = {
        "question": "What is the order velocity and active spikes?",
        "source_type_filter": "live_stream",
        "top_k": 3
    }
    res_chat = client.post("/api/chat/ask", json=chat_payload)
    assert res_chat.status_code == 200
    chat_data = res_chat.json()
    assert len(chat_data["citations"]) >= 1
    assert chat_data["citations"][0]["document_name"] == "Live Stream Operational Log"

    # 11. POST /api/stream/reset
    res_reset = client.post("/api/stream/reset")
    assert res_reset.status_code == 200
    assert res_reset.json()["status"] == "reset"
