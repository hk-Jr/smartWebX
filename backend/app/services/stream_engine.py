import time
import random
import threading
from datetime import datetime, timezone
from enum import Enum
from typing import List, Dict, Any, Optional
from app.services.embedding_service import EmbeddingService
from app.services.vector_store import vector_store

# 1. Exactly the 10 Product Categories defined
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
    "Books & Stationery"
]

class StreamPhase(str, Enum):
    SPIKE_PHASE = "SPIKE_PHASE"
    INVERSION_PHASE = "INVERSION_PHASE"
    RANDOM_SCATTER_PHASE = "RANDOM_SCATTER_PHASE"
    STEADY_PHASE = "STEADY_PHASE"

class StreamEngine:
    def __init__(self, embedding_service: Optional[EmbeddingService] = None):
        self.embedding_service = embedding_service or EmbeddingService()
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

        # Simulation State
        self.is_running: bool = False
        self.is_paused: bool = False
        self.speed: float = 1.0
        self.uptime_seconds: float = 0.0
        self.current_phase: StreamPhase = StreamPhase.STEADY_PHASE

        # Timers (simulation seconds)
        self.phase_time_elapsed: float = 0.0
        self.window_time_elapsed: float = 0.0
        self.phase_duration: float = 45.0  # seconds in sim time
        self.rolling_window_duration: float = 15.0  # seconds in sim time

        # Order Metrics
        self.category_counts: Dict[str, int] = {c: 0 for c in PRODUCT_CATEGORIES}
        self.accumulators: Dict[str, float] = {c: 0.0 for c in PRODUCT_CATEGORIES}
        self.rates: Dict[str, float] = {c: 25.0 for c in PRODUCT_CATEGORIES}
        self.prev_rates: Dict[str, float] = {c: 25.0 for c in PRODUCT_CATEGORIES}
        self.total_orders: int = 0

        # Phase tracking
        self.surging_categories: List[str] = []
        self.dormant_categories: List[str] = []
        self.previous_surging_categories: List[str] = []

        # Narrative & Event logs
        self.chunk_index_counter: int = 0
        self.latest_narrative: Optional[str] = None
        self.recent_event_logs: List[Dict[str, Any]] = []

        # Initialize baseline rates
        self._apply_phase_rates(StreamPhase.STEADY_PHASE)

    def _apply_phase_rates(
        self,
        phase: StreamPhase,
        target_spikes: Optional[List[str]] = None
    ) -> None:
        """Calculates order velocity rates per category based on active phase."""
        self.prev_rates = dict(self.rates)
        new_rates: Dict[str, float] = {}
        new_surging: List[str] = []
        new_dormant: List[str] = []

        if phase == StreamPhase.STEADY_PHASE:
            for c in PRODUCT_CATEGORIES:
                new_rates[c] = round(random.uniform(15.0, 40.0), 1)
            new_surging = []
            new_dormant = []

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
                    # Surge rate: 100-300 orders/min each
                    new_rates[c] = round(random.uniform(100.0, 300.0), 1)
                else:
                    # Remaining receive 0-5 orders/min or completely nullified
                    new_rates[c] = round(random.choice([0.0, 0.0, random.uniform(1.0, 5.0)]), 1)
                    if new_rates[c] == 0.0:
                        new_dormant.append(c)

        elif phase == StreamPhase.INVERSION_PHASE:
            # Previous surging categories drop to zero (dormant)
            prev_surge = list(self.surging_categories) if self.surging_categories else random.sample(PRODUCT_CATEGORIES, k=2)
            dormant_candidates = [c for c in PRODUCT_CATEGORIES if c not in prev_surge]
            # 2-3 previously dormant categories experience a massive surge
            new_spiking = random.sample(dormant_candidates, k=min(len(dormant_candidates), random.choice([2, 3])))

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
            # Scatters randomly across 4-6 categories with erratic bursts (30-120 orders/min)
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
        self.previous_surging_categories = list(self.surging_categories)
        self.surging_categories = new_surging
        self.dormant_categories = new_dormant
        self.current_phase = phase

    def _next_phase(self) -> StreamPhase:
        """Cycles through traffic phases."""
        cycle = [
            StreamPhase.STEADY_PHASE,
            StreamPhase.SPIKE_PHASE,
            StreamPhase.INVERSION_PHASE,
            StreamPhase.RANDOM_SCATTER_PHASE
        ]
        try:
            curr_idx = cycle.index(self.current_phase)
            return cycle[(curr_idx + 1) % len(cycle)]
        except ValueError:
            return StreamPhase.STEADY_PHASE

    def generate_narrative_chunk(self) -> Dict[str, Any]:
        """
        Computes rolling statistics and generates rich Operational Event Narrative Chunk.
        Upserts the chunk into ChromaDB and keeps history.
        """
        with self._lock:
            iso_timestamp = datetime.now(timezone.utc).isoformat()
            total_vol = round(sum(self.rates.values()), 1)

            # Surging summary
            if self.surging_categories:
                surge_items = []
                for c in self.surging_categories:
                    cur_vel = self.rates.get(c, 0.0)
                    prev_vel = self.prev_rates.get(c, 0.0)
                    pct_change = round(((cur_vel - prev_vel) / prev_vel) * 100, 1) if prev_vel > 0 else (100.0 if cur_vel > 0 else 0.0)
                    surge_items.append(f"{c} ({cur_vel} orders/min, {pct_change:+.1f}%)")
                surging_summary = ", ".join(surge_items)
            else:
                surging_summary = "None (baseline operational flow across all categories)"

            # Dormant summary
            if self.dormant_categories:
                dormant_items = [f"{c} ({self.rates.get(c, 0.0)} orders/min)" for c in self.dormant_categories]
                dormant_summary = ", ".join(dormant_items)
            else:
                dormant_summary = "None"

            # Contextual operational insight
            if self.current_phase == StreamPhase.SPIKE_PHASE:
                insight = (
                    f"Automated Alert: High demand pressure detected on fulfillment nodes for {', '.join(self.surging_categories[:2])}. "
                    "Reallocate picking robots and cross-docking logistics bandwidth immediately."
                )
            elif self.current_phase == StreamPhase.INVERSION_PHASE:
                insight = (
                    f"Operational Anomaly: Rapid demand inversion detected. Previous volume leaders collapsed to dormant status while {', '.join(self.surging_categories[:2])} surged. "
                    "Rebalance warehouse staging and logistics routing."
                )
            elif self.current_phase == StreamPhase.RANDOM_SCATTER_PHASE:
                insight = (
                    "Operational Notice: Scattered erratic burst traffic observed across distributed categories. "
                    "Maintain dynamic auto-scaling on cart checkout and payment gateways."
                )
            else:
                insight = (
                    "Operational Status: All product lines operating within normal supply chain tolerances. "
                    "Inventory replenishment schedules nominal."
                )

            # Format Narrative
            narrative = (
                f"[Operational Event Log - {iso_timestamp}]\n"
                f"Phase: {self.current_phase.value}. Total Volume: {total_vol} orders/min. "
                f"Significant surges detected in: {surging_summary}. "
                f"Categories completely dormant: {dormant_summary}. "
                f"{insight}"
            )

            self.latest_narrative = narrative
            self.chunk_index_counter += 1
            chunk_idx = self.chunk_index_counter

            spiking_str = ", ".join(self.surging_categories) if self.surging_categories else "None"
            metadata = {
                "source_type": "live_stream",
                "timestamp": iso_timestamp,
                "phase": self.current_phase.value,
                "spiking_categories": spiking_str,
                "document_name": "Live Stream Operational Log",
                "document_id": "stream_log",
                "page_number": 1,
                "chunk_index": chunk_idx
            }

            vector_id = f"stream_log_{chunk_idx}_{int(time.time() * 1000)}"

            # In-memory history
            event_log = {
                "id": vector_id,
                "timestamp": iso_timestamp,
                "phase": self.current_phase.value,
                "total_volume": total_vol,
                "narrative": narrative,
                "surging_categories": list(self.surging_categories),
                "dormant_categories": list(self.dormant_categories),
                "category_velocities": {c: round(self.rates[c], 1) for c in PRODUCT_CATEGORIES},
                "category_shares": {c: round((self.rates[c] / total_vol * 100) if total_vol > 0 else 0.0, 1) for c in PRODUCT_CATEGORIES}
            }
            self.recent_event_logs.append(event_log)
            if len(self.recent_event_logs) > 30:
                self.recent_event_logs.pop(0)

        # ChromaDB Upsert outside lock to avoid holding lock during embedding
        try:
            embeddings = self.embedding_service.embed_texts([narrative])
            vector_store.add_chunks(
                ids=[vector_id],
                documents=[narrative],
                embeddings=embeddings,
                metadatas=[metadata]
            )
        except Exception as e:
            print(f"[StreamEngine] Error embedding narrative chunk: {e}")

        return event_log

    def _worker_loop(self) -> None:
        """Background thread executing simulation ticks."""
        tick_interval = 1.0  # seconds real time

        while not self._stop_event.is_set():
            if not self.is_paused and self.is_running:
                sim_step = tick_interval * self.speed
                generate_due = False
                phase_due = False

                with self._lock:
                    # Generate orders based on rates (orders/min converted to per-tick)
                    for c in PRODUCT_CATEGORIES:
                        rate_per_sec = self.rates[c] / 60.0
                        expected = rate_per_sec * sim_step
                        self.accumulators[c] += expected
                        orders_int = int(self.accumulators[c])
                        self.accumulators[c] -= orders_int
                        self.category_counts[c] += orders_int
                        self.total_orders += orders_int

                    self.uptime_seconds += sim_step
                    self.window_time_elapsed += sim_step
                    self.phase_time_elapsed += sim_step

                    if self.window_time_elapsed >= self.rolling_window_duration:
                        self.window_time_elapsed = 0.0
                        generate_due = True

                    if self.phase_time_elapsed >= self.phase_duration:
                        self.phase_time_elapsed = 0.0
                        phase_due = True
                        next_p = self._next_phase()
                        self._apply_phase_rates(next_p)

                if generate_due:
                    self.generate_narrative_chunk()

            sleep_time = max(0.05, tick_interval / self.speed)
            self._stop_event.wait(timeout=sleep_time)

    def start(self, speed: float = 1.0) -> None:
        """Starts or resumes simulation with specified speed multiplier."""
        with self._lock:
            self.speed = max(0.1, float(speed))
            if self.is_running:
                self.is_paused = False
                return

            self.is_running = True
            self.is_paused = False
            self._stop_event.clear()

        self._thread = threading.Thread(target=self._worker_loop, daemon=True, name="StreamEngineWorker")
        self._thread.start()

    def pause(self) -> None:
        """Pauses order generation."""
        with self._lock:
            self.is_paused = True

    def resume(self) -> None:
        """Resumes order generation."""
        with self._lock:
            self.is_paused = False

    def reset(self) -> None:
        """Clears live metrics, resets phase/history, and removes stream vectors from ChromaDB."""
        with self._lock:
            self.category_counts = {c: 0 for c in PRODUCT_CATEGORIES}
            self.accumulators = {c: 0.0 for c in PRODUCT_CATEGORIES}
            self.total_orders = 0
            self.uptime_seconds = 0.0
            self.phase_time_elapsed = 0.0
            self.window_time_elapsed = 0.0
            self.recent_event_logs = []
            self.latest_narrative = None
            self._apply_phase_rates(StreamPhase.STEADY_PHASE)

        # Clear vector store stream chunks
        vector_store.delete_stream_chunks()

    def set_speed(self, speed: float) -> None:
        """Updates speed multiplier (e.g. 1.0, 2.0, 5.0)."""
        with self._lock:
            self.speed = max(0.1, float(speed))

    def trigger_spike(self, category_names: List[str]) -> Dict[str, Any]:
        """Manual override: Instantly sets current phase to SPIKE_PHASE with specified categories surging."""
        with self._lock:
            valid_cats = [c for c in category_names if c in PRODUCT_CATEGORIES]
            if not valid_cats:
                valid_cats = random.sample(PRODUCT_CATEGORIES, k=2)

            self.phase_time_elapsed = 0.0
            self._apply_phase_rates(StreamPhase.SPIKE_PHASE, target_spikes=valid_cats)

        # Generate fresh narrative reflecting the spike immediately
        return self.generate_narrative_chunk()

    def get_status(self) -> Dict[str, Any]:
        """Returns engine running status and configuration."""
        with self._lock:
            return {
                "is_running": self.is_running,
                "is_paused": self.is_paused,
                "speed": self.speed,
                "current_phase": self.current_phase.value,
                "uptime_seconds": round(self.uptime_seconds, 1)
            }

    def get_metrics(self) -> Dict[str, Any]:
        """Returns comprehensive real-time order velocities and category telemetry."""
        with self._lock:
            total_vol = round(sum(self.rates.values()), 1)
            velocities = {c: round(self.rates[c], 1) for c in PRODUCT_CATEGORIES}
            shares = {
                c: round((self.rates[c] / total_vol * 100) if total_vol > 0 else 0.0, 1)
                for c in PRODUCT_CATEGORIES
            }
            return {
                "per_category_counts": dict(self.category_counts),
                "per_category_velocities": velocities,
                "per_category_shares": shares,
                "total_orders": self.total_orders,
                "total_velocity": total_vol,
                "active_spikes": list(self.surging_categories),
                "dormant_categories": list(self.dormant_categories),
                "latest_narrative": self.latest_narrative,
                "recent_event_logs": list(self.recent_event_logs),
                "current_phase": self.current_phase.value,
                "uptime_seconds": round(self.uptime_seconds, 1)
            }

# Global singleton
stream_engine = StreamEngine()
