"""Pytest integration and unit suite for SmartXWeb FastAPI AI Service."""

import gc
import json
from pathlib import Path
import sys
import tempfile
from typing import Dict, Iterator

from fastapi.testclient import TestClient
import pytest
from starlette.websockets import WebSocketDisconnect

AI_SERVICE_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = AI_SERVICE_ROOT.parent
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.config import get_settings  # noqa: E402
from app.intelligence_engine import LLMService  # noqa: E402
from app.main import app, pipeline  # noqa: E402
from app.schemas import PRODUCT_CATEGORIES, STREAM_PHASES  # noqa: E402


@pytest.fixture()
def client(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    """Create a TestClient backed by an isolated temporary ChromaDB directory."""
    temp_dir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
    monkeypatch.setenv("CHROMA_SUBDIR", temp_dir.name)
    get_settings.cache_clear()

    with TestClient(app) as test_client:
        yield test_client

    get_settings.cache_clear()
    gc.collect()
    temp_dir.cleanup()


def _steady_velocities() -> Dict[str, float]:
    return {cat: 26.0 for cat in PRODUCT_CATEGORIES}


def _spike_velocities() -> Dict[str, float]:
    vels = {cat: 1.5 for cat in PRODUCT_CATEGORIES}
    vels[PRODUCT_CATEGORIES[0]] = 235.0
    vels[PRODUCT_CATEGORIES[1]] = 210.0
    return vels


def _inversion_payload() -> Dict[str, object]:
    prev_vels = _spike_velocities()
    curr_vels = {cat: 1.5 for cat in PRODUCT_CATEGORIES}
    curr_vels[PRODUCT_CATEGORIES[0]] = 0.0
    curr_vels[PRODUCT_CATEGORIES[1]] = 0.0
    curr_vels[PRODUCT_CATEGORIES[2]] = 240.0
    curr_vels[PRODUCT_CATEGORIES[3]] = 195.0
    return {
        "command": "analyze",
        "metrics_snapshot": {
            "category_velocities": curr_vels,
            "prev_category_velocities": prev_vels,
            "total_orders": 500,
        },
    }


def _scatter_velocities() -> Dict[str, float]:
    vels = {cat: 2.0 for cat in PRODUCT_CATEGORIES}
    for idx in range(5):
        vels[PRODUCT_CATEGORIES[idx]] = 52.0 + idx * 5.0
    return vels


def test_health_ready_and_loading_states(client: TestClient) -> None:
    """GET /health reflects pipeline readiness and exposes canonical classes."""
    resp = client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["service"] == "ai-service"
    assert body["stage1_processor"] == "StreamFeaturePreprocessor"
    assert body["stage2_model"] == "StreamPhaseClassifier + SmartX RAG"
    assert body["model_loaded"] is True
    assert body["classes"] == STREAM_PHASES

    root_resp = client.get("/")
    assert root_resp.status_code == 200
    assert root_resp.json()["status"] == "ok"

    original_ready = pipeline.ready
    try:
        pipeline.ready = False
        loading_resp = client.get("/health")
        assert loading_resp.status_code == 200
        loading_body = loading_resp.json()
        assert loading_body["status"] == "loading"
        assert loading_body["model_loaded"] is False
    finally:
        pipeline.ready = original_ready


def test_cors_middleware_allows_configured_origin(client: TestClient) -> None:
    """CORS preflight allows configured local Node/Vite origins and required methods."""
    resp = client.options(
        "/health",
        headers={
            "Origin": "http://localhost:5000",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert resp.status_code == 200
    assert resp.headers.get("access-control-allow-origin") == "http://localhost:5000"
    allowed_methods = resp.headers.get("access-control-allow-methods", "")
    for method in ("GET", "POST", "PUT", "DELETE", "OPTIONS"):
        assert method in allowed_methods


def test_ws_analyze_not_ready_returns_503_and_closes_1013(client: TestClient) -> None:
    """/ws/analyze rejects frames with 503 JSON and WS close code 1013 when loading."""
    original_ready = pipeline.ready
    try:
        pipeline.ready = False
        with client.websocket_connect("/ws/analyze") as ws:
            msg = ws.receive_json()
            assert msg == {"error": "Models still loading", "code": 503}
            with pytest.raises(WebSocketDisconnect) as exc_info:
                ws.receive_text()
            assert exc_info.value.code == 1013
    finally:
        pipeline.ready = original_ready


def test_ws_analyze_ping_pong_and_binary_text_frames(client: TestClient) -> None:
    """/ws/analyze responds to ping/pong and classifies binary/text frames."""
    with client.websocket_connect("/ws/analyze") as ws:
        ws.send_text("ping")
        assert ws.receive_json() == {"type": "pong"}

        ws.send_text(json.dumps({"type": "ping"}))
        assert ws.receive_json() == {"type": "pong"}

        tick_payload = json.dumps({"command": "tick", "speed": 2.0}).encode("utf-8")
        ws.send_bytes(tick_payload)
        tick_res = ws.receive_json()
        assert tick_res["active_stream"] is True
        assert tick_res["dominant_phase"] in STREAM_PHASES
        assert 0.0 <= tick_res["confidence"] <= 1.0
        assert set(tick_res["probabilities"].keys()) == set(STREAM_PHASES)
        assert abs(sum(tick_res["probabilities"].values()) - 1.0) <= 0.01
        assert set(tick_res["category_velocities"].keys()) == set(PRODUCT_CATEGORIES)
        assert set(tick_res["category_shares"].keys()) == set(PRODUCT_CATEGORIES)
        assert tick_res["inference_ms"] >= 0.0
        assert tick_res["stage1_processor"] == "StreamFeaturePreprocessor"
        assert tick_res["stage2_model"] == "StreamPhaseClassifier + SmartX RAG"

        spike_payload = json.dumps(
            {
                "command": "spike",
                "categories": [PRODUCT_CATEGORIES[0], PRODUCT_CATEGORIES[2]],
            }
        ).encode("utf-8")
        ws.send_bytes(spike_payload)
        spike_res = ws.receive_json()
        assert spike_res["dominant_phase"] == "SPIKE_PHASE"
        assert PRODUCT_CATEGORIES[0] in spike_res["surging_categories"]
        assert PRODUCT_CATEGORIES[2] in spike_res["surging_categories"]
        assert spike_res["narrative"] is not None
        assert spike_res["vector_id"] is not None

        ws.send_text(json.dumps({"command": "analyze"}))
        text_res = ws.receive_json()
        assert text_res["dominant_phase"] in STREAM_PHASES


def test_ws_analyze_error_handling_400_and_500(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Malformed frames return code 400 and unexpected errors return code 500."""
    with client.websocket_connect("/ws/analyze") as ws:
        ws.send_bytes(b"{not-valid-json")
        err_json = ws.receive_json()
        assert err_json["code"] == 400
        assert "Malformed JSON" in err_json["error"]

        ws.send_bytes(b"\xff\xfe\xfd")
        err_utf8 = ws.receive_json()
        assert err_utf8["code"] == 400
        assert "UTF-8" in err_utf8["error"]

        ws.send_bytes(json.dumps({"command": "invalid_cmd"}).encode("utf-8"))
        err_cmd = ws.receive_json()
        assert err_cmd["code"] == 400

        ws.send_bytes(
            json.dumps({"command": "spike", "categories": ["NonExistent"]}).encode("utf-8")
        )
        err_cat = ws.receive_json()
        assert err_cat["code"] == 400

        def _raise_internal(_raw: bytes):
            raise RuntimeError("synthetic inference failure")

        assert pipeline.engine is not None
        monkeypatch.setattr(pipeline.engine, "analyze_frame", _raise_internal)
        ws.send_bytes(json.dumps({"command": "tick"}).encode("utf-8"))
        err_500 = ws.receive_json()
        assert err_500 == {"error": "synthetic inference failure", "code": 500}


def test_ws_analyze_phase_classification_all_four_regimes(client: TestClient) -> None:
    """Stage 1 + Stage 2 classify all 4 canonical stream phases accurately under 200ms."""
    regimes = [
        (
            "STEADY_PHASE",
            {"command": "analyze", "metrics_snapshot": {"category_velocities": _steady_velocities()}},
        ),
        (
            "SPIKE_PHASE",
            {"command": "analyze", "metrics_snapshot": {"category_velocities": _spike_velocities()}},
        ),
        ("INVERSION_PHASE", _inversion_payload()),
        (
            "RANDOM_SCATTER_PHASE",
            {"command": "analyze", "metrics_snapshot": {"category_velocities": _scatter_velocities()}},
        ),
    ]

    with client.websocket_connect("/ws/analyze") as ws:
        for expected_phase, payload in regimes:
            ws.send_bytes(json.dumps(payload).encode("utf-8"))
            res = ws.receive_json()
            assert res["dominant_phase"] == expected_phase
            assert res["confidence"] >= 0.45
            assert res["inference_ms"] < 200.0


def test_document_ingest_search_rag_and_delete(client: TestClient) -> None:
    """Document ingest, semantic search, grounded RAG, refusal, and delete work end-to-end."""
    sample_txt = REPO_ROOT / "data" / "sample_documents" / "Mars_Exploration_Rover_Mission.txt"
    sample_pdf = REPO_ROOT / "data" / "sample_documents" / "Deep_Learning_Architectures.pdf"
    assert sample_txt.exists()
    assert sample_pdf.exists()

    # Empty file rejected cleanly
    empty_resp = client.post(
        "/internal/documents/ingest",
        files={"file": ("empty.txt", b"", "text/plain")},
        data={"document_id": "doc-empty", "original_name": "empty.txt", "file_type": ".txt"},
    )
    assert empty_resp.status_code == 400

    # Ingest TXT document
    doc_id = "test-mars-doc-1"
    ingest_resp = client.post(
        "/internal/documents/ingest",
        files={"file": ("Mars_Exploration_Rover_Mission.txt", sample_txt.read_bytes(), "text/plain")},
        data={
            "document_id": doc_id,
            "original_name": "Mars_Exploration_Rover_Mission.txt",
            "file_type": ".txt",
            "chunk_size": "320",
            "chunk_overlap": "40",
            "embedding_provider": "chroma_default",
            "embedding_model": "text-embedding-004",
            "gemini_key": "",
            "openai_key": "",
        },
    )
    assert ingest_resp.status_code == 200
    ingest_data = ingest_resp.json()
    assert ingest_data["document_id"] == doc_id
    assert ingest_data["total_pages"] >= 1
    assert ingest_data["total_characters"] > 100
    assert ingest_data["total_chunks"] >= 1
    assert ingest_data["chunks"][0]["vector_id"] == f"{doc_id}_0"

    # Ingest PDF document
    pdf_id = "test-dl-pdf-1"
    pdf_resp = client.post(
        "/internal/documents/ingest",
        files={"file": ("Deep_Learning_Architectures.pdf", sample_pdf.read_bytes(), "application/pdf")},
        data={
            "document_id": pdf_id,
            "original_name": "Deep_Learning_Architectures.pdf",
            "file_type": ".pdf",
        },
    )
    assert pdf_resp.status_code == 200
    pdf_data = pdf_resp.json()
    assert pdf_data["total_pages"] == 2
    assert pdf_data["total_chunks"] >= 2

    # Semantic search scoped to ingested doc
    search_resp = client.post(
        "/internal/search",
        json={
            "query": "Ingenuity helicopter flights Jezero Crater",
            "top_k": 3,
            "similarity_threshold": 0.0,
            "document_ids": [doc_id],
        },
    )
    assert search_resp.status_code == 200
    search_data = search_resp.json()
    assert search_data["total_results"] >= 1
    assert search_data["results"][0]["document_id"] == doc_id

    # Grounded RAG answer
    rag_resp = client.post(
        "/internal/rag/answer",
        json={
            "question": "How many flights did the Ingenuity helicopter complete?",
            "top_k": 4,
            "similarity_threshold": 0.1,
            "document_ids": [doc_id],
            "provider": "smart_local",
        },
    )
    assert rag_resp.status_code == 200
    rag_data = rag_resp.json()
    assert "72" in rag_data["answer"]
    assert len(rag_data["citations"]) >= 1
    assert rag_data["model_used"] == "Smart Local Grounded Engine"
    assert rag_data["intent"] == "general_qa"

    # Visual diagram intent via /internal/rag/answer
    diag_resp = client.post(
        "/internal/rag/answer",
        json={
            "question": "Draw a flowchart diagram of the Ingenuity helicopter mission.",
            "top_k": 3,
            "similarity_threshold": 0.1,
            "document_ids": [doc_id],
            "provider": "smart_local",
        },
    )
    assert diag_resp.status_code == 200
    assert diag_resp.json()["intent"] == "visual_diagram"
    assert "```mermaid" in diag_resp.json()["answer"]

    # Ingest DOCX document
    sample_docx = REPO_ROOT / "data" / "sample_documents" / "Quantum_Computing_Principles.docx"
    assert sample_docx.exists()
    docx_id = "test-quantum-docx-1"
    docx_resp = client.post(
        "/internal/documents/ingest",
        files={
            "file": (
                "Quantum_Computing_Principles.docx",
                sample_docx.read_bytes(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
        data={"document_id": docx_id, "original_name": "Quantum_Computing_Principles.docx"},
    )
    assert docx_resp.status_code == 200
    assert docx_resp.json()["total_chunks"] >= 1

    # Out-of-scope refusal
    refusal_resp = client.post(
        "/internal/rag/answer",
        json={
            "question": "What was the exact municipal budget of Reykjavik in 1821?",
            "top_k": 3,
            "similarity_threshold": 0.75,
            "document_ids": [doc_id],
            "provider": "smart_local",
        },
    )
    assert refusal_resp.status_code == 200
    assert "do not contain sufficient information" in refusal_resp.json()["answer"].lower()

    # Live DB context injection on RAG endpoint
    live_rag_resp = client.post(
        "/internal/rag/answer",
        json={
            "question": "What live database events are currently surging?",
            "top_k": 3,
            "similarity_threshold": 0.1,
            "source_type_filter": "live_stream",
            "provider": "smart_local",
            "live_db_context": (
                "[Live Database State - Total Persisted Events: 1]\n"
                "- [2026-12-18T11:00:00Z] Smartphones & Tablets [order_spike] (240.0 orders/min): Live spike recorded."
            ),
        },
    )
    assert live_rag_resp.status_code == 200
    assert "Smartphones & Tablets" in live_rag_resp.json()["answer"]

    # Delete vectors and verify removal
    del_resp = client.delete(f"/internal/vectors/document/{doc_id}")
    assert del_resp.status_code == 200
    assert del_resp.json()["status"] == "deleted"

    post_del_search = client.post(
        "/internal/search",
        json={
            "query": "Ingenuity helicopter flights",
            "top_k": 3,
            "similarity_threshold": 0.0,
            "document_ids": [doc_id],
        },
    )
    assert post_del_search.status_code == 200
    assert post_del_search.json()["total_results"] == 0

    client.delete(f"/internal/vectors/document/{pdf_id}")
    client.delete(f"/internal/vectors/document/{docx_id}")


def test_stream_control_embed_batch_fetch_source_and_vector_deletes(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Stream controls, live batch embedding, source fetching, and vector deletions work cleanly."""
    start_resp = client.post(
        "/internal/stream/control",
        json={"action": "start", "speed": 2.0, "auto_cycle_phases": False},
    )
    assert start_resp.status_code == 200
    assert start_resp.json()["is_running"] is True
    assert start_resp.json()["speed"] == 2.0

    assert client.post("/internal/stream/control", json={"action": "pause"}).json()["is_paused"] is True
    assert client.post("/internal/stream/control", json={"action": "resume"}).json()["is_paused"] is False

    spike_resp = client.post(
        "/internal/stream/control",
        json={"action": "spike", "categories": [PRODUCT_CATEGORIES[0], PRODUCT_CATEGORIES[3]]},
    )
    assert spike_resp.status_code == 200
    spike_body = spike_resp.json()
    assert spike_body["status"] == "spike_triggered"
    assert spike_body["current_phase"] == "SPIKE_PHASE"
    assert PRODUCT_CATEGORIES[0] in spike_body["surging_categories"]

    bad_spike = client.post(
        "/internal/stream/control",
        json={"action": "spike", "categories": ["Invalid Category"]},
    )
    assert bad_spike.status_code == 400

    metrics_resp = client.post("/internal/stream/control", json={"action": "metrics"})
    assert metrics_resp.status_code == 200
    metrics_body = metrics_resp.json()
    assert set(metrics_body["per_category_velocities"].keys()) == set(PRODUCT_CATEGORIES)
    assert metrics_body["latest_narrative"] is not None

    # Live batch embedding & source deletion
    embed_resp = client.post(
        "/internal/stream/embed-batch",
        json={
            "source_id": "src-test-1",
            "source_name": "Orders Warehouse Feed",
            "events": [
                {
                    "event_type": "order_batch",
                    "entity": "Laptops & Workstations",
                    "metric_value": 188.5,
                    "unit": "orders/min",
                    "summary_text": "Sudden workstation demand surge in EU-West",
                }
            ],
        },
    )
    assert embed_resp.status_code == 200
    embed_body = embed_resp.json()
    assert embed_body["indexed_count"] == 1
    assert embed_body["vector_id"].startswith("live_db_src-test-1_")

    stream_search = client.post(
        "/internal/search",
        json={
            "query": "workstation demand surge EU-West",
            "top_k": 5,
            "similarity_threshold": 0.0,
            "source_type_filter": "live_stream",
        },
    )
    assert stream_search.status_code == 200
    assert any(
        item["document_id"] == "live_source_src-test-1"
        for item in stream_search.json()["results"]
    )

    del_source_resp = client.delete("/internal/vectors/source/src-test-1")
    assert del_source_resp.status_code == 200
    post_del_source_search = client.post(
        "/internal/search",
        json={
            "query": "workstation demand surge EU-West",
            "top_k": 5,
            "similarity_threshold": 0.0,
            "source_type_filter": "live_stream",
        },
    )
    assert all(
        item["document_id"] != "live_source_src-test-1"
        for item in post_del_source_search.json()["results"]
    )

    # file_watch CSV fetch-source
    csv_file = tmp_path / "telemetry.csv"
    csv_file.write_text(
        "entity,event_type,value,unit,summary\n"
        "Audio & Headphones,order_rate,142.5,orders/min,Headphones spike\n",
        encoding="utf-8",
    )
    fetch_csv = client.post(
        "/internal/stream/fetch-source",
        json={
            "source_type": "file_watch",
            "endpoint_or_path": str(csv_file),
            "source_name": "CSV Feed",
        },
    )
    assert fetch_csv.status_code == 200
    fetch_data = fetch_csv.json()
    assert fetch_data["total_items"] == 1
    assert fetch_data["items"][0]["entity"] == "Audio & Headphones"
    assert fetch_data["items"][0]["metric_value"] == 142.5
    assert fetch_data["items"][0]["dedup_key"]

    missing_fetch = client.post(
        "/internal/stream/fetch-source",
        json={
            "source_type": "file_watch",
            "endpoint_or_path": str(tmp_path / "does_not_exist.csv"),
            "source_name": "Missing",
        },
    )
    assert missing_fetch.status_code == 404

    # api_poll mock check
    monkeypatch.setattr(
        "app.stream_preprocessor.fetch_api_source",
        lambda endpoint, source_name="Live API": [
            {
                "event_type": "price_tick",
                "entity": "Smartphones & Tablets",
                "metric_value": 99.0,
                "unit": "usd",
                "summary_text": f"Polled from {endpoint}",
                "dedup_key": "api-1",
            }
        ],
    )
    fetch_api = client.post(
        "/internal/stream/fetch-source",
        json={
            "source_type": "api_poll",
            "endpoint_or_path": "https://example.invalid/feed",
            "source_name": "Mock API",
        },
    )
    assert fetch_api.status_code == 200
    assert fetch_api.json()["total_items"] == 1

    # file_watch JSONL fetch-source
    jsonl_file = tmp_path / "events.jsonl"
    jsonl_file.write_text(
        json.dumps({"entity": "Gaming Consoles & Gear", "value": 165.0, "summary": "Console spike"}) + "\n",
        encoding="utf-8",
    )
    fetch_jsonl = client.post(
        "/internal/stream/fetch-source",
        json={
            "source_type": "file_watch",
            "endpoint_or_path": str(jsonl_file),
            "source_name": "JSONL Feed",
        },
    )
    assert fetch_jsonl.status_code == 200
    assert fetch_jsonl.json()["total_items"] == 1
    assert fetch_jsonl.json()["items"][0]["entity"] == "Gaming Consoles & Gear"

    # Verify DELETE /internal/vectors/stream preserves document vectors while clearing stream vectors
    keep_doc_resp = client.post(
        "/internal/documents/ingest",
        files={"file": ("keep.txt", b"Enterprise security requires FIDO2 MFA keys and TLS 1.3.", "text/plain")},
        data={"document_id": "keep-doc-1", "original_name": "keep.txt", "file_type": ".txt"},
    )
    assert keep_doc_resp.status_code == 200

    # Reset and delete stream vectors
    reset_resp = client.post("/internal/stream/control", json={"action": "reset"})
    assert reset_resp.status_code == 200
    assert reset_resp.json()["current_phase"] == "STEADY_PHASE"

    del_stream = client.delete("/internal/vectors/stream")
    assert del_stream.status_code == 200
    assert pipeline.vector_store is not None
    assert pipeline.vector_store.query([0.0] * 384, top_k=5, source_type="live_stream") == []

    doc_still_there = client.post(
        "/internal/search",
        json={"query": "FIDO2 MFA keys", "top_k": 3, "similarity_threshold": 0.0, "document_ids": ["keep-doc-1"]},
    )
    assert doc_still_there.status_code == 200
    assert doc_still_there.json()["total_results"] == 1
    client.delete("/internal/vectors/document/keep-doc-1")


def test_ollama_models_discovery(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """GET /internal/ollama/models proxies local Ollama tag discovery."""
    monkeypatch.setattr(
        LLMService,
        "get_available_ollama_models",
        classmethod(lambda cls, ollama_url=None: ["llama3.1:8b", "qwen2.5-coder:7b"]),
    )
    resp = client.get("/internal/ollama/models", params={"ollama_url": "http://localhost:11434/"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["ollama_url"] == "http://localhost:11434"
    assert body["available_models"] == ["llama3.1:8b", "qwen2.5-coder:7b"]


def test_lifespan_clears_pipeline_on_shutdown(monkeypatch: pytest.MonkeyPatch) -> None:
    """Lifespan initializes Stage 1 & Stage 2 on startup and clears them on shutdown."""
    temp_dir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
    monkeypatch.setenv("CHROMA_SUBDIR", temp_dir.name)
    get_settings.cache_clear()

    try:
        with TestClient(app) as tc:
            assert pipeline.is_ready is True
            assert pipeline.stage1 is not None
            assert pipeline.engine is not None
            assert pipeline.vector_store is not None
            assert pipeline.stream_classifier is not None
            assert tc.get("/health").json()["status"] == "ok"

        assert pipeline.ready is False
        assert pipeline.is_ready is False
        assert pipeline.stage1 is None
        assert pipeline.engine is None
        assert pipeline.vector_store is None
        assert pipeline.stream_classifier is None
    finally:
        get_settings.cache_clear()
        gc.collect()
        temp_dir.cleanup()
