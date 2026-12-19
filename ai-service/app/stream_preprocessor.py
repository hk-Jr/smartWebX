"""Stage 1 preprocessing: document extraction, boundary-aware chunking, live source normalization, and stream feature engineering."""

from dataclasses import dataclass
from datetime import datetime, timezone
import csv
import hashlib
import io
import json
import random
import re
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import docx
import httpx
import numpy as np
import pymupdf

from app.config import get_settings
from app.schemas import (
    LiveEventInputSchema,
    PRODUCT_CATEGORIES,
    STREAM_PHASES,
    StreamPhase,
)


@dataclass
class ExtractedPage:
    """Single extracted document page with 1-based page indexing."""

    page_number: int
    text: str


@dataclass
class ChunkItem:
    """Boundary-aware text chunk produced from extracted pages."""

    chunk_index: int
    page_number: int
    content: str
    token_count: int

    def to_dict(self) -> Dict[str, Any]:
        return {
            "chunk_index": self.chunk_index,
            "page_number": self.page_number,
            "content": self.content,
            "token_count": self.token_count,
        }


class DocumentParser:
    """Extracts cleaned, paginated text from PDF, DOCX, and plain text files."""

    PLAIN_ENCODINGS = ("utf-8", "utf-8-sig", "latin-1", "cp1252")
    SYNTHETIC_PAGE_THRESHOLD = 3000
    SYNTHETIC_PAGE_SIZE = 2500

    @staticmethod
    def clean_text(text: str) -> str:
        """Clean and normalize extracted whitespace and line breaks."""
        if not text:
            return ""
        text = re.sub(r"\r\n|\r", "\n", text)
        text = re.sub(r"[ \t]+", " ", text)
        text = re.sub(r"\n{3,}", "\n\n", text)
        return text.strip()

    @classmethod
    def _paginate_text(cls, cleaned_text: str) -> List[ExtractedPage]:
        if len(cleaned_text) <= cls.SYNTHETIC_PAGE_THRESHOLD:
            return [ExtractedPage(page_number=1, text=cleaned_text)]

        pages: List[ExtractedPage] = []
        for idx in range(0, len(cleaned_text), cls.SYNTHETIC_PAGE_SIZE):
            pages.append(
                ExtractedPage(
                    page_number=len(pages) + 1,
                    text=cleaned_text[idx : idx + cls.SYNTHETIC_PAGE_SIZE],
                )
            )
        return pages

    @classmethod
    def _extract_pdf_doc(cls, doc: pymupdf.Document) -> List[ExtractedPage]:
        pages: List[ExtractedPage] = []
        try:
            for page_idx in range(len(doc)):
                raw_text = doc[page_idx].get_text("text") or ""
                cleaned = cls.clean_text(raw_text)
                pages.append(ExtractedPage(page_number=page_idx + 1, text=cleaned))
        finally:
            doc.close()
        return pages

    @classmethod
    def _extract_docx_doc(cls, doc: docx.Document) -> List[ExtractedPage]:
        parts: List[str] = []
        for para in doc.paragraphs:
            text = para.text.strip()
            if text:
                parts.append(text)
        for table in doc.tables:
            for row in table.rows:
                row_text = " | ".join(cell.text.strip() for cell in row.cells if cell.text.strip())
                if row_text:
                    parts.append(row_text)
        cleaned = cls.clean_text("\n\n".join(parts))
        return cls._paginate_text(cleaned)

    @classmethod
    def _decode_plain_bytes(cls, data: bytes) -> str:
        for encoding in cls.PLAIN_ENCODINGS:
            try:
                return data.decode(encoding)
            except (UnicodeDecodeError, LookupError):
                continue
        return data.decode("utf-8", errors="replace")

    @classmethod
    def parse_pdf(cls, file_path: Path) -> List[ExtractedPage]:
        """Extract text per page from PDF on disk using PyMuPDF."""
        return cls._extract_pdf_doc(pymupdf.open(str(file_path)))

    @classmethod
    def parse_pdf_bytes(cls, data: bytes) -> List[ExtractedPage]:
        """Extract text per page from PDF bytes in memory."""
        return cls._extract_pdf_doc(pymupdf.open(stream=data, filetype="pdf"))

    @classmethod
    def parse_docx(cls, file_path: Path) -> List[ExtractedPage]:
        """Extract paragraphs and tables from a Word DOCX file on disk."""
        return cls._extract_docx_doc(docx.Document(str(file_path)))

    @classmethod
    def parse_docx_bytes(cls, data: bytes) -> List[ExtractedPage]:
        """Extract paragraphs and tables from DOCX bytes in memory."""
        return cls._extract_docx_doc(docx.Document(io.BytesIO(data)))

    @classmethod
    def parse_plain_text(cls, file_path: Path) -> List[ExtractedPage]:
        """Extract text from TXT/Markdown/CSV/JSON files with fallback encodings."""
        raw_bytes = Path(file_path).read_bytes()
        return cls.parse_plain_text_bytes(raw_bytes)

    @classmethod
    def parse_plain_text_bytes(cls, data: bytes) -> List[ExtractedPage]:
        """Extract text from plain-text bytes with fallback encodings."""
        raw_text = cls._decode_plain_bytes(data)
        cleaned = cls.clean_text(raw_text)
        return cls._paginate_text(cleaned)

    @staticmethod
    def _normalize_ext(file_type: str, fallback_name: str = "") -> str:
        ext = (file_type or Path(fallback_name).suffix or "").strip().lower()
        if ext and not ext.startswith("."):
            ext = f".{ext}"
        return ext

    @classmethod
    def parse_file(cls, file_path: Path, file_type: str = "") -> Tuple[List[ExtractedPage], int, int]:
        """Parse a file on disk into ``(pages, total_pages, total_characters)``."""
        ext = cls._normalize_ext(file_type, str(file_path))
        if ext == ".pdf":
            pages = cls.parse_pdf(file_path)
        elif ext in {".docx", ".doc"}:
            pages = cls.parse_docx(file_path)
        else:
            pages = cls.parse_plain_text(file_path)

        total_pages = len(pages)
        total_chars = sum(len(p.text) for p in pages)
        return pages, total_pages, total_chars

    @classmethod
    def parse_bytes(
        cls, data: bytes, file_type: str = "", original_name: str = ""
    ) -> Tuple[List[ExtractedPage], int, int]:
        """Parse in-memory document bytes into ``(pages, total_pages, total_characters)``."""
        ext = cls._normalize_ext(file_type, original_name)
        if ext == ".pdf":
            pages = cls.parse_pdf_bytes(data)
        elif ext in {".docx", ".doc"}:
            pages = cls.parse_docx_bytes(data)
        else:
            pages = cls.parse_plain_text_bytes(data)

        total_pages = len(pages)
        total_chars = sum(len(p.text) for p in pages)
        return pages, total_pages, total_chars


class TextChunker:
    """Splits extracted pages into boundary-aware overlapping text chunks."""

    def __init__(self, chunk_size: int = 500, chunk_overlap: int = 50):
        self.chunk_size = max(100, int(chunk_size))
        self.chunk_overlap = min(max(0, int(chunk_overlap)), self.chunk_size // 2)

    def _split_into_units(self, text: str) -> List[str]:
        """Split text cleanly into paragraph, sentence, or word-bounded units."""
        paragraphs = [p.strip() for p in text.split("\n\n") if p.strip()]
        units: List[str] = []

        for para in paragraphs:
            if len(para) <= self.chunk_size:
                units.append(para)
                continue

            sentences = re.split(r"(?<=[.!?])\s+", para)
            current_sent = ""
            for sent in sentences:
                sent = sent.strip()
                if not sent:
                    continue
                if len(current_sent) + len(sent) + 1 <= self.chunk_size:
                    current_sent = f"{current_sent} {sent}".strip()
                    continue

                if current_sent:
                    units.append(current_sent)

                if len(sent) > self.chunk_size:
                    sub_w = ""
                    for word in sent.split(" "):
                        if len(sub_w) + len(word) + 1 <= self.chunk_size:
                            sub_w = f"{sub_w} {word}".strip()
                        else:
                            if sub_w:
                                units.append(sub_w)
                            sub_w = word
                    if sub_w:
                        units.append(sub_w)
                    current_sent = ""
                else:
                    current_sent = sent

            if current_sent:
                units.append(current_sent)

        return units

    def chunk_pages(self, pages: List[ExtractedPage]) -> List[ChunkItem]:
        """Chunk pages while preserving 1-based page numbers and overlap."""
        chunks: List[ChunkItem] = []
        global_chunk_idx = 0

        for page in pages:
            page_text = page.text.strip()
            if not page_text:
                continue

            units = self._split_into_units(page_text)
            if not units:
                continue

            current_chunk = ""
            for unit in units:
                if not current_chunk:
                    current_chunk = unit
                elif len(current_chunk) + len(unit) + 2 <= self.chunk_size:
                    current_chunk = f"{current_chunk}\n\n{unit}"
                else:
                    chunks.append(
                        ChunkItem(
                            chunk_index=global_chunk_idx,
                            page_number=page.page_number,
                            content=current_chunk,
                            token_count=max(1, len(current_chunk) // 4),
                        )
                    )
                    global_chunk_idx += 1

                    if self.chunk_overlap > 0 and len(current_chunk) > self.chunk_overlap:
                        overlap_text = current_chunk[-self.chunk_overlap :]
                        space_idx = overlap_text.find(" ")
                        if space_idx != -1:
                            overlap_text = overlap_text[space_idx + 1 :]
                        current_chunk = f"{overlap_text}\n{unit}".strip()
                    else:
                        current_chunk = unit

            if current_chunk.strip():
                stripped = current_chunk.strip()
                chunks.append(
                    ChunkItem(
                        chunk_index=global_chunk_idx,
                        page_number=page.page_number,
                        content=stripped,
                        token_count=max(1, len(stripped) // 4),
                    )
                )
                global_chunk_idx += 1

        return chunks


def format_event_summary(ev: LiveEventInputSchema) -> str:
    """Build a concise human-readable summary string for a normalized live event."""
    if ev.summary_text and ev.summary_text.strip():
        return ev.summary_text.strip()

    parts = [f"[{ev.event_type}] {ev.entity}"]
    if ev.metric_value is not None:
        unit_str = f" {ev.unit}" if ev.unit else ""
        parts.append(f": {ev.metric_value}{unit_str}")
    if ev.payload:
        kv_pairs = [f"{k}={v}" for k, v in list(ev.payload.items())[:8]]
        if kv_pairs:
            parts.append(" | " + ", ".join(kv_pairs))
    return "".join(parts)


def normalize_raw_record(raw: Dict[str, Any], default_entity: str = "record") -> LiveEventInputSchema:
    """Convert an arbitrary JSON or CSV dictionary into a ``LiveEventInputSchema``."""
    event_type = str(raw.get("event_type") or raw.get("type") or raw.get("status") or "record")
    entity = str(
        raw.get("entity")
        or raw.get("category")
        or raw.get("name")
        or raw.get("symbol")
        or raw.get("service")
        or raw.get("id")
        or default_entity
    )

    metric_val: Optional[float] = None
    for key in ("metric_value", "value", "price", "velocity", "count", "amount", "temperature", "rate"):
        if raw.get(key) is not None:
            try:
                metric_val = float(raw[key])
                break
            except (TypeError, ValueError):
                continue

    unit = raw.get("unit")
    summary_text = (
        raw.get("summary_text")
        or raw.get("summary")
        or raw.get("message")
        or raw.get("description")
    )

    dedup_raw = raw.get("dedup_key") or raw.get("id") or raw.get("event_id")
    if dedup_raw is not None:
        dedup_key = str(dedup_raw)
    else:
        canonical = json.dumps(raw, sort_keys=True, default=str)
        dedup_key = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:32]

    event_ts: Optional[str] = None
    ts_raw = raw.get("event_timestamp") or raw.get("timestamp") or raw.get("created_at")
    if isinstance(ts_raw, str) and ts_raw.strip():
        try:
            parsed = datetime.fromisoformat(ts_raw.replace("Z", "+00:00"))
            event_ts = parsed.isoformat()
        except ValueError:
            event_ts = None

    return LiveEventInputSchema(
        event_type=event_type,
        entity=entity,
        metric_value=metric_val,
        unit=str(unit) if unit is not None else None,
        summary_text=str(summary_text) if summary_text is not None else None,
        payload=raw,
        dedup_key=dedup_key,
        event_timestamp=event_ts,
    )


def fetch_api_source(endpoint: str, source_name: str = "Live API") -> List[LiveEventInputSchema]:
    """Fetch JSON payloads from an ``api_poll`` endpoint and normalize records."""
    if not endpoint or not endpoint.strip():
        raise ValueError("API URL is required for api_poll sources.")

    with httpx.Client(timeout=10.0) as client:
        resp = client.get(endpoint.strip())
        resp.raise_for_status()
        data = resp.json()

    raw_items: List[Dict[str, Any]]
    if isinstance(data, list):
        raw_items = [item for item in data if isinstance(item, dict)]
    elif isinstance(data, dict):
        extracted = None
        for key in ("events", "items", "data", "records", "results"):
            if isinstance(data.get(key), list):
                extracted = data[key]
                break
        raw_items = (
            [item for item in extracted if isinstance(item, dict)]
            if extracted is not None
            else [data]
        )
    else:
        raw_items = [{"value": data, "entity": source_name}]

    return [normalize_raw_record(item, default_entity=source_name) for item in raw_items]


def fetch_file_source(file_path_str: str, source_name: str = "Live File") -> List[LiveEventInputSchema]:
    """Read a CSV, JSONL, or JSON file and normalize its records."""
    if not file_path_str or not file_path_str.strip():
        raise ValueError("File path is required for file_watch sources.")

    path = Path(file_path_str.strip())
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(f"Watched file not found: {path}")

    raw_bytes = path.read_bytes()
    raw_text = DocumentParser._decode_plain_bytes(raw_bytes)
    ext = path.suffix.lower()
    raw_items: List[Dict[str, Any]] = []

    if ext == ".csv":
        reader = csv.DictReader(io.StringIO(raw_text))
        for idx, row in enumerate(reader):
            item = dict(row)
            if "dedup_key" not in item and "id" not in item:
                canonical = json.dumps(item, sort_keys=True)
                item["dedup_key"] = hashlib.sha256(f"{idx}:{canonical}".encode("utf-8")).hexdigest()[:32]
            raw_items.append(item)
    elif ext == ".jsonl":
        for idx, line in enumerate(raw_text.splitlines()):
            stripped = line.strip()
            if not stripped:
                continue
            obj = json.loads(stripped)
            if isinstance(obj, dict):
                if "dedup_key" not in obj and "id" not in obj:
                    obj["dedup_key"] = hashlib.sha256(f"{idx}:{stripped}".encode("utf-8")).hexdigest()[:32]
                raw_items.append(obj)
    else:
        parsed = json.loads(raw_text) if raw_text.strip() else []
        if isinstance(parsed, list):
            raw_items = [item for item in parsed if isinstance(item, dict)]
        elif isinstance(parsed, dict):
            extracted = parsed.get("events") or parsed.get("items") or parsed.get("data")
            if isinstance(extracted, list):
                raw_items = [item for item in extracted if isinstance(item, dict)]
            else:
                raw_items = [parsed]

    return [normalize_raw_record(item, default_entity=path.stem or source_name) for item in raw_items]


def fetch_and_normalize_source(
    source_type: str,
    endpoint_or_path: str,
    source_name: str = "Live Source",
) -> List[LiveEventInputSchema]:
    """Dispatch normalization for ``api_poll`` or ``file_watch`` live data sources."""
    if source_type == "api_poll":
        return fetch_api_source(endpoint_or_path, source_name=source_name)
    if source_type == "file_watch":
        return fetch_file_source(endpoint_or_path, source_name=source_name)
    raise ValueError(f"Unsupported live source_type: {source_type}")


class StreamFeaturePreprocessor:
    """
    Thread-locked Stage 1 preprocessor for real-time telemetry frames and live sources.

    Decodes binary JSON frames arriving on ``/ws/analyze``, advances or snapshots
    per-category order velocities, shares, accumulation counts, and surging/dormant flags,
    and produces structured numerical feature dictionaries for Stage 2 classification.
    """

    STAGE_NAME = "StreamFeaturePreprocessor"

    def __init__(
        self,
        auto_cycle_phases: bool = False,
        phase_duration: float = 45.0,
        rolling_window_duration: float = 15.0,
        on_window_ready: Optional[Callable[[Dict[str, Any]], Any]] = None,
    ):
        self._settings = get_settings()
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._on_window_ready = on_window_ready
        self._last_ws_tick_at: float = 0.0

        self.is_running: bool = False
        self.is_paused: bool = False
        self.speed: float = 1.0
        self.uptime_seconds: float = 0.0
        self.current_phase: StreamPhase = StreamPhase.STEADY_PHASE
        self.auto_cycle_phases: bool = bool(auto_cycle_phases)

        self.phase_time_elapsed: float = 0.0
        self.window_time_elapsed: float = 0.0
        self.phase_duration: float = float(phase_duration)
        self.rolling_window_duration: float = float(rolling_window_duration)

        self.category_counts: Dict[str, int] = {c: 0 for c in PRODUCT_CATEGORIES}
        self.accumulators: Dict[str, float] = {c: 0.0 for c in PRODUCT_CATEGORIES}
        self.rates: Dict[str, float] = {c: 25.0 for c in PRODUCT_CATEGORIES}
        self.prev_rates: Dict[str, float] = {c: 25.0 for c in PRODUCT_CATEGORIES}
        self.total_orders: int = 0

        self.surging_categories: List[str] = []
        self.dormant_categories: List[str] = []
        self.previous_surging_categories: List[str] = []

        self._apply_phase_rates(StreamPhase.STEADY_PHASE)

    def set_window_callback(self, callback: Optional[Callable[[Dict[str, Any]], Any]]) -> None:
        """Register or replace the callback invoked when a background rolling window closes."""
        with self._lock:
            self._on_window_ready = callback

    def _apply_phase_rates(
        self,
        phase: StreamPhase,
        target_spikes: Optional[List[str]] = None,
    ) -> None:
        """Compute category velocity regimes (orders/min) under the active traffic phase."""
        self.prev_rates = dict(self.rates)
        new_rates: Dict[str, float] = {}
        new_surging: List[str] = []
        new_dormant: List[str] = []

        if phase == StreamPhase.STEADY_PHASE:
            for c in PRODUCT_CATEGORIES:
                new_rates[c] = round(random.uniform(15.0, 40.0), 1)
        elif phase == StreamPhase.SPIKE_PHASE:
            if target_spikes:
                spiking = [c for c in target_spikes if c in PRODUCT_CATEGORIES]
                if not spiking:
                    spiking = random.sample(PRODUCT_CATEGORIES, k=random.choice([2, 3]))
            else:
                spiking = random.sample(PRODUCT_CATEGORIES, k=random.choice([2, 3]))

            new_surging = list(spiking)
            for c in PRODUCT_CATEGORIES:
                if c in spiking:
                    new_rates[c] = round(random.uniform(100.0, 300.0), 1)
                else:
                    new_rates[c] = round(random.choice([0.0, 0.0, random.uniform(1.0, 5.0)]), 1)
                    if new_rates[c] == 0.0:
                        new_dormant.append(c)
        elif phase == StreamPhase.INVERSION_PHASE:
            prev_surge = (
                list(self.surging_categories)
                if self.surging_categories
                else random.sample(PRODUCT_CATEGORIES, k=2)
            )
            dormant_candidates = [c for c in PRODUCT_CATEGORIES if c not in prev_surge]
            new_spiking = random.sample(
                dormant_candidates,
                k=min(len(dormant_candidates), random.choice([2, 3])),
            )
            new_surging = list(new_spiking)
            for c in PRODUCT_CATEGORIES:
                if c in prev_surge:
                    new_rates[c] = 0.0
                    new_dormant.append(c)
                elif c in new_spiking:
                    new_rates[c] = round(random.uniform(100.0, 300.0), 1)
                else:
                    new_rates[c] = round(random.choice([0.0, random.uniform(0.5, 4.0)]), 1)
                    if new_rates[c] == 0.0 and c not in new_dormant:
                        new_dormant.append(c)
        elif phase == StreamPhase.RANDOM_SCATTER_PHASE:
            scatter_k = random.randint(4, 6)
            scatter_cats = random.sample(PRODUCT_CATEGORIES, k=scatter_k)
            for c in PRODUCT_CATEGORIES:
                if c in scatter_cats:
                    new_rates[c] = round(random.uniform(30.0, 120.0), 1)
                    if new_rates[c] >= 85.0:
                        new_surging.append(c)
                else:
                    new_rates[c] = round(random.choice([0.0, random.uniform(0.5, 5.0)]), 1)
                    if new_rates[c] == 0.0:
                        new_dormant.append(c)

        self.rates = new_rates
        self.previous_surging_categories = (
            list(self.surging_categories)
            if phase == StreamPhase.INVERSION_PHASE
            else []
        )
        self.surging_categories = new_surging
        self.dormant_categories = new_dormant
        self.current_phase = phase

    def _next_phase(self) -> StreamPhase:
        try:
            idx = STREAM_PHASES.index(self.current_phase.value)
            return StreamPhase(STREAM_PHASES[(idx + 1) % len(STREAM_PHASES)])
        except ValueError:
            return StreamPhase.STEADY_PHASE

    def _apply_micro_jitter(self) -> None:
        """Apply bounded per-tick jitter without breaking phase rate invariants."""
        for c in PRODUCT_CATEGORIES:
            val = self.rates[c]
            if val == 0.0:
                continue
            jittered = val + random.uniform(-0.8, 0.8)
            if self.current_phase == StreamPhase.STEADY_PHASE:
                jittered = max(15.0, min(40.0, jittered))
            elif self.current_phase in (StreamPhase.SPIKE_PHASE, StreamPhase.INVERSION_PHASE):
                if c in self.surging_categories:
                    jittered = max(100.0, min(300.0, jittered))
                else:
                    jittered = max(0.5, min(5.0, jittered))
            elif self.current_phase == StreamPhase.RANDOM_SCATTER_PHASE:
                if val >= 30.0:
                    low = 85.0 if c in self.surging_categories else 30.0
                    high = 120.0 if c in self.surging_categories else 84.9
                    jittered = max(low, min(high, jittered))
                else:
                    jittered = max(0.5, min(5.0, jittered))
            self.rates[c] = round(jittered, 1)

    def _advance_sim_step_locked(self, sim_step: float, apply_jitter: bool = False) -> bool:
        """Advance fractional order accumulators and phase/window timers under lock."""
        if apply_jitter:
            self._apply_micro_jitter()

        for c in PRODUCT_CATEGORIES:
            expected = (self.rates[c] / 60.0) * sim_step
            self.accumulators[c] += expected
            orders_int = int(self.accumulators[c])
            if orders_int > 0:
                self.accumulators[c] -= orders_int
                self.category_counts[c] += orders_int
                self.total_orders += orders_int

        self.uptime_seconds += sim_step
        self.window_time_elapsed += sim_step

        window_due = False
        if self.window_time_elapsed >= self.rolling_window_duration:
            self.window_time_elapsed = 0.0
            window_due = True

        if self.auto_cycle_phases:
            self.phase_time_elapsed += sim_step
            if self.phase_time_elapsed >= self.phase_duration:
                self.phase_time_elapsed = 0.0
                self._apply_phase_rates(self._next_phase())
        else:
            self.phase_time_elapsed = 0.0

        return window_due

    @staticmethod
    def _compute_numeric_features(
        velocities: Dict[str, float],
        prev_velocities: Dict[str, float],
        previous_surging: List[str],
        phase_hint: Optional[str] = None,
    ) -> Dict[str, float]:
        vals = np.array([velocities[c] for c in PRODUCT_CATEGORIES], dtype=np.float64)
        mean_v = float(np.mean(vals))
        std_v = float(np.std(vals))
        max_v = float(np.max(vals))
        min_v = float(np.min(vals))
        cv = std_v / max(mean_v, 1.0)

        n_high = float(np.sum(vals >= 85.0))
        n_mid = float(np.sum((vals >= 30.0) & (vals < 85.0)))
        n_steady = float(np.sum((vals >= 12.0) & (vals <= 48.0)))
        n_dormant = float(np.sum(vals <= 0.5))
        n_low = float(np.sum(vals <= 8.0))

        inverted_refs = set(previous_surging)
        if phase_hint in (None, StreamPhase.INVERSION_PHASE.value):
            for c in PRODUCT_CATEGORIES:
                if prev_velocities.get(c, 0.0) >= 80.0:
                    inverted_refs.add(c)
        n_inverted = (
            float(sum(1 for c in inverted_refs if velocities.get(c, 0.0) <= 5.0))
            if phase_hint in (None, StreamPhase.INVERSION_PHASE.value)
            else 0.0
        )

        return {
            "mean_velocity": round(mean_v, 3),
            "std_velocity": round(std_v, 3),
            "max_velocity": round(max_v, 3),
            "min_velocity": round(min_v, 3),
            "cv": round(cv, 4),
            "n_high": n_high,
            "n_mid": n_mid,
            "n_steady": n_steady,
            "n_dormant": n_dormant,
            "n_low": n_low,
            "n_inverted": n_inverted,
        }

    def _build_features_dict(
        self,
        *,
        active_stream: bool,
        phase_hint: Optional[str],
        velocities: Dict[str, float],
        prev_velocities: Dict[str, float],
        counts: Dict[str, int],
        total_orders: int,
        surging: List[str],
        dormant: List[str],
        previous_surging: List[str],
        uptime_seconds: float,
        speed: float,
        auto_cycle_phases: bool,
        window_narrative_due: bool,
    ) -> Dict[str, Any]:
        clean_vel = {c: round(float(velocities.get(c, 0.0)), 1) for c in PRODUCT_CATEGORIES}
        clean_prev = {c: round(float(prev_velocities.get(c, 0.0)), 1) for c in PRODUCT_CATEGORIES}
        total_vel = round(sum(clean_vel.values()), 1)
        shares = {
            c: round((clean_vel[c] / total_vel * 100.0) if total_vel > 0.0 else 0.0, 1)
            for c in PRODUCT_CATEGORIES
        }

        return {
            "active_stream": active_stream,
            "phase_hint": phase_hint,
            "category_velocities": clean_vel,
            "prev_category_velocities": clean_prev,
            "category_shares": shares,
            "category_counts": dict(counts),
            "total_velocity": total_vel,
            "total_orders": int(total_orders),
            "surging_categories": list(surging),
            "dormant_categories": list(dormant),
            "previous_surging_categories": list(previous_surging),
            "uptime_seconds": round(float(uptime_seconds), 1),
            "speed": round(float(speed), 2),
            "auto_cycle_phases": bool(auto_cycle_phases),
            "window_narrative_due": bool(window_narrative_due),
            "numeric_features": self._compute_numeric_features(
                clean_vel, clean_prev, previous_surging, phase_hint=phase_hint
            ),
        }

    def _snapshot_locked(self, window_narrative_due: bool = False) -> Dict[str, Any]:
        return self._build_features_dict(
            active_stream=self.is_running and not self.is_paused,
            phase_hint=self.current_phase.value,
            velocities=self.rates,
            prev_velocities=self.prev_rates,
            counts=self.category_counts,
            total_orders=self.total_orders,
            surging=self.surging_categories,
            dormant=self.dormant_categories,
            previous_surging=self.previous_surging_categories,
            uptime_seconds=self.uptime_seconds,
            speed=self.speed,
            auto_cycle_phases=self.auto_cycle_phases,
            window_narrative_due=window_narrative_due,
        )

    @staticmethod
    def decode_frame(raw_bytes: bytes) -> Dict[str, Any]:
        """Decode binary UTF-8 JSON frame payload from ``/ws/analyze``."""
        if isinstance(raw_bytes, (bytes, bytearray)):
            try:
                text = bytes(raw_bytes).decode("utf-8")
            except UnicodeDecodeError as exc:
                raise ValueError(f"Frame payload is not valid UTF-8: {exc}") from exc
        elif isinstance(raw_bytes, str):
            text = raw_bytes
        else:
            raise ValueError("Frame payload must be UTF-8 JSON bytes.")

        try:
            parsed = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ValueError(f"Malformed JSON frame: {exc}") from exc

        if not isinstance(parsed, dict):
            raise ValueError("Frame JSON payload must be an object.")
        return parsed

    def _extract_external_snapshot(self, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        snapshot = payload.get("metrics_snapshot")
        raw_vels: Optional[Dict[str, Any]] = None

        if isinstance(snapshot, dict):
            candidate = (
                snapshot.get("category_velocities")
                or snapshot.get("per_category_velocities")
                or snapshot
            )
            if isinstance(candidate, dict) and any(k in PRODUCT_CATEGORIES for k in candidate):
                raw_vels = candidate
        elif isinstance(payload.get("category_velocities"), dict):
            raw_vels = payload["category_velocities"]

        if not raw_vels:
            return None

        velocities = {
            c: max(0.0, float(raw_vels.get(c, 0.0))) for c in PRODUCT_CATEGORIES
        }
        prev_raw = (
            (snapshot.get("prev_category_velocities") if isinstance(snapshot, dict) else None)
            or payload.get("prev_category_velocities")
            or {}
        )
        prev_velocities = {
            c: max(0.0, float(prev_raw.get(c, 0.0))) for c in PRODUCT_CATEGORIES
        }
        counts_raw = (
            (snapshot.get("category_counts") or snapshot.get("per_category_counts"))
            if isinstance(snapshot, dict)
            else {}
        ) or {}
        counts = {c: int(counts_raw.get(c, 0)) for c in PRODUCT_CATEGORIES}

        surging = [c for c in PRODUCT_CATEGORIES if velocities[c] >= 85.0]
        dormant = [c for c in PRODUCT_CATEGORIES if velocities[c] <= 0.5]
        prev_surging = [c for c in PRODUCT_CATEGORIES if prev_velocities[c] >= 80.0]

        with self._lock:
            total_orders = int(
                (snapshot.get("total_orders") if isinstance(snapshot, dict) else None)
                or self.total_orders
            )
            uptime = float(
                (snapshot.get("uptime_seconds") if isinstance(snapshot, dict) else None)
                or self.uptime_seconds
            )
            speed = self.speed
            auto_cycle = self.auto_cycle_phases

        return self._build_features_dict(
            active_stream=bool(payload.get("active_stream", True)),
            phase_hint=None,
            velocities=velocities,
            prev_velocities=prev_velocities,
            counts=counts,
            total_orders=total_orders,
            surging=surging,
            dormant=dormant,
            previous_surging=prev_surging,
            uptime_seconds=uptime,
            speed=speed,
            auto_cycle_phases=auto_cycle,
            window_narrative_due=bool(payload.get("emit_narrative", False)),
        )

    def process_frame(self, raw_bytes: bytes) -> Dict[str, Any]:
        """Decode binary frame and extract Stage 1 features."""
        payload = self.decode_frame(raw_bytes)
        return self.process_payload(payload)

    def process_payload(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        """Process a decoded JSON command frame and return Stage 1 features."""
        if not isinstance(payload, dict):
            raise ValueError("Frame payload must be a dictionary.")

        command = str(payload.get("command") or "analyze").strip().lower()

        raw_speed = payload.get("speed")
        parsed_speed: Optional[float] = None
        if raw_speed is not None:
            try:
                parsed_speed = float(raw_speed)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Invalid speed value: {raw_speed}") from exc
            if parsed_speed <= 0:
                raise ValueError("Speed must be greater than 0.")
            parsed_speed = max(0.1, min(10.0, parsed_speed))

        raw_auto_cycle = payload.get("auto_cycle_phases")

        if command == "tick":
            now_mono = time.monotonic()
            with self._lock:
                if parsed_speed is not None:
                    self.speed = parsed_speed
                if raw_auto_cycle is not None:
                    self.auto_cycle_phases = bool(raw_auto_cycle)

                self.is_running = True
                self.is_paused = False

                if payload.get("dt") is not None:
                    dt = max(0.05, min(2.0, float(payload["dt"])))
                elif self._last_ws_tick_at > 0.0:
                    dt = max(0.05, min(1.0, now_mono - self._last_ws_tick_at))
                else:
                    dt = 0.2
                self._last_ws_tick_at = now_mono

                window_due = self._advance_sim_step_locked(
                    sim_step=dt * self.speed,
                    apply_jitter=True,
                )
                return self._snapshot_locked(window_narrative_due=window_due)

        if command == "spike":
            cats = payload.get("categories") or []
            if not isinstance(cats, list):
                raise ValueError("'categories' must be a list of category names.")
            invalid = [c for c in cats if c not in PRODUCT_CATEGORIES]
            if invalid:
                raise ValueError(
                    f"Invalid categories: {invalid}. Must be in PRODUCT_CATEGORIES."
                )
            with self._lock:
                if parsed_speed is not None:
                    self.speed = parsed_speed
                if raw_auto_cycle is not None:
                    self.auto_cycle_phases = bool(raw_auto_cycle)
                self.is_running = True
                self.is_paused = False
                self.phase_time_elapsed = 0.0
                self._apply_phase_rates(
                    StreamPhase.SPIKE_PHASE,
                    target_spikes=cats or None,
                )
                return self._snapshot_locked(window_narrative_due=True)

        if command == "start":
            self.start(
                speed=parsed_speed if parsed_speed is not None else self.speed,
                auto_cycle_phases=(
                    bool(raw_auto_cycle) if raw_auto_cycle is not None else None
                ),
                start_worker=False,
            )
            return self.extract_features()

        if command == "pause":
            self.pause()
            return self.extract_features()

        if command == "resume":
            self.resume()
            return self.extract_features()

        if command == "reset":
            self.reset()
            return self.extract_features()

        if command == "analyze":
            with self._lock:
                if parsed_speed is not None:
                    self.speed = parsed_speed
                if raw_auto_cycle is not None:
                    self.auto_cycle_phases = bool(raw_auto_cycle)
            external = self._extract_external_snapshot(payload)
            if external is not None:
                return external
            return self.extract_features()

        raise ValueError(f"Unsupported stream command: {command}")

    def extract_features(self, window_narrative_due: bool = False) -> Dict[str, Any]:
        """Thread-safely capture the current Stage 1 feature snapshot."""
        with self._lock:
            return self._snapshot_locked(window_narrative_due=window_narrative_due)

    def _worker_loop(self) -> None:
        tick_interval = 1.0
        while not self._stop_event.is_set():
            features_for_window: Optional[Dict[str, Any]] = None
            callback = None
            with self._lock:
                ws_active = (time.monotonic() - self._last_ws_tick_at) < 1.0
                if self.is_running and not self.is_paused and not ws_active:
                    sim_step = tick_interval * self.speed
                    window_due = self._advance_sim_step_locked(
                        sim_step=sim_step,
                        apply_jitter=False,
                    )
                    if window_due and self._on_window_ready is not None:
                        features_for_window = self._snapshot_locked(window_narrative_due=True)
                        callback = self._on_window_ready
                current_speed = self.speed

            if features_for_window is not None and callback is not None:
                try:
                    callback(features_for_window)
                except Exception as exc:
                    print(f"[StreamFeaturePreprocessor] Window callback error: {exc}")

            sleep_time = max(0.05, tick_interval / max(0.1, current_speed))
            self._stop_event.wait(timeout=sleep_time)

    def start(
        self,
        speed: float = 1.0,
        auto_cycle_phases: Optional[bool] = None,
        start_worker: bool = True,
    ) -> None:
        """Start or resume telemetry simulation."""
        should_spawn = False
        with self._lock:
            self.speed = max(0.1, min(10.0, float(speed)))
            if auto_cycle_phases is not None:
                self.auto_cycle_phases = bool(auto_cycle_phases)
            if self.is_running:
                self.is_paused = False
            else:
                self.is_running = True
                self.is_paused = False
                self._stop_event.clear()
                should_spawn = start_worker and (
                    self._thread is None or not self._thread.is_alive()
                )

        if should_spawn:
            self._thread = threading.Thread(
                target=self._worker_loop,
                daemon=True,
                name="StreamPreprocessorWorker",
            )
            self._thread.start()

    def pause(self) -> None:
        """Pause order accumulation."""
        with self._lock:
            self.is_paused = True

    def resume(self) -> None:
        """Resume order accumulation."""
        with self._lock:
            self.is_paused = False

    def reset(self) -> None:
        """Reset stream counters, accumulators, and rates back to steady baseline."""
        with self._lock:
            self.category_counts = {c: 0 for c in PRODUCT_CATEGORIES}
            self.accumulators = {c: 0.0 for c in PRODUCT_CATEGORIES}
            self.total_orders = 0
            self.uptime_seconds = 0.0
            self.phase_time_elapsed = 0.0
            self.window_time_elapsed = 0.0
            self._last_ws_tick_at = 0.0
            self._apply_phase_rates(StreamPhase.STEADY_PHASE)

    def trigger_spike(self, categories: Optional[List[str]] = None) -> Dict[str, Any]:
        """Force ``SPIKE_PHASE`` on target categories and return Stage 1 features."""
        cats = list(categories or [])
        invalid = [c for c in cats if c not in PRODUCT_CATEGORIES]
        if invalid:
            raise ValueError(
                f"Invalid categories: {invalid}. Must be in PRODUCT_CATEGORIES."
            )
        with self._lock:
            self.phase_time_elapsed = 0.0
            self._apply_phase_rates(StreamPhase.SPIKE_PHASE, target_spikes=cats or None)
            return self._snapshot_locked(window_narrative_due=True)

    def get_status(self) -> Dict[str, Any]:
        """Return simulator operational status and configuration."""
        with self._lock:
            return {
                "is_running": self.is_running,
                "is_paused": self.is_paused,
                "speed": self.speed,
                "current_phase": self.current_phase.value,
                "uptime_seconds": round(self.uptime_seconds, 1),
                "auto_cycle_phases": self.auto_cycle_phases,
            }

    def get_metrics(self) -> Dict[str, Any]:
        """Return per-category counts, velocities, shares, and active anomalies."""
        with self._lock:
            total_vel = round(sum(self.rates.values()), 1)
            velocities = {c: round(self.rates[c], 1) for c in PRODUCT_CATEGORIES}
            shares = {
                c: round((self.rates[c] / total_vel * 100.0) if total_vel > 0.0 else 0.0, 1)
                for c in PRODUCT_CATEGORIES
            }
            return {
                "per_category_counts": dict(self.category_counts),
                "per_category_velocities": velocities,
                "per_category_shares": shares,
                "total_orders": self.total_orders,
                "total_velocity": total_vel,
                "active_spikes": list(self.surging_categories),
                "dormant_categories": list(self.dormant_categories),
                "current_phase": self.current_phase.value,
                "uptime_seconds": round(self.uptime_seconds, 1),
            }

    @staticmethod
    def fetch_source(
        source_type: str,
        endpoint_or_path: str,
        source_name: str = "Live Source",
    ) -> List[LiveEventInputSchema]:
        """Fetch and normalize records from an ``api_poll`` or ``file_watch`` source."""
        return fetch_and_normalize_source(
            source_type=source_type,
            endpoint_or_path=endpoint_or_path,
            source_name=source_name,
        )

    def shutdown(self) -> None:
        """Stop background simulation thread cleanly on service shutdown."""
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)
        with self._lock:
            self.is_running = False
            self.is_paused = False
