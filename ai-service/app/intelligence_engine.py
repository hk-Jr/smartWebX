"""Stage 2 intelligence engine: ChromaDB vector store, embeddings, RAG retrieval, PromptBrain, LLM routing, and StreamPhaseClassifier."""

from datetime import datetime, timezone
from enum import Enum
import hashlib
import math
from pathlib import Path
import re
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import chromadb
from chromadb.config import Settings as ChromaSettings
import httpx
import numpy as np

from app.config import get_settings
from app.schemas import (
    ChunkItemSchema,
    CitationSchema,
    FetchSourceRequest,
    FetchSourceResponse,
    IngestDocumentResponse,
    LiveBatchEmbedRequest,
    LiveBatchEmbedResponse,
    OllamaModelsResponse,
    PRODUCT_CATEGORIES,
    RagAnswerRequest,
    RagAnswerResponse,
    STREAM_PHASES,
    StreamAnalysisResponse,
    StreamControlRequest,
    VectorSearchRequest,
    VectorSearchResponse,
)
from app.stream_preprocessor import (
    DocumentParser,
    StreamFeaturePreprocessor,
    TextChunker,
    format_event_summary,
)

COMMON_STOPWORDS = {
    "what", "when", "where", "which", "who", "whom", "whose", "why", "how", "does",
    "explain", "tell", "describe", "about", "the", "and", "for", "with", "from",
    "that", "this", "these", "those", "are", "was", "were", "been", "have", "has",
    "had", "can", "could", "will", "would", "average", "many", "much", "more",
    "most", "some", "any", "other", "into", "over", "under", "their", "there",
}


class VectorStore:
    """Thread-locked ChromaDB PersistentClient wrapper for ``knowledge_base``."""

    def __init__(
        self,
        collection_name: str = "knowledge_base",
        chroma_dir: Optional[Path] = None,
    ):
        settings = get_settings()
        target_dir = Path(chroma_dir) if chroma_dir is not None else settings.chroma_dir
        target_dir.mkdir(parents=True, exist_ok=True)

        self.collection_name = collection_name
        self._lock = threading.RLock()
        self.client = chromadb.PersistentClient(
            path=str(target_dir),
            settings=ChromaSettings(anonymized_telemetry=False),
        )
        self.collection = self.client.get_or_create_collection(
            name=self.collection_name,
            metadata={"hnsw:space": "cosine"},
        )

    def add_chunks(
        self,
        ids: List[str],
        documents: List[str],
        embeddings: List[List[float]],
        metadatas: List[Dict[str, Any]],
    ) -> None:
        """Add or update vector chunks in ChromaDB."""
        if not ids:
            return

        clean_metadatas: List[Dict[str, Any]] = []
        for meta in metadatas:
            clean_meta: Dict[str, Any] = {}
            for key, val in meta.items():
                if val is None:
                    continue
                if isinstance(val, (str, int, float, bool)):
                    clean_meta[key] = val
                else:
                    clean_meta[key] = str(val)
            clean_metadatas.append(clean_meta)

        with self._lock:
            self.collection.upsert(
                ids=ids,
                documents=documents,
                embeddings=embeddings,
                metadatas=clean_metadatas,
            )

    def query(
        self,
        query_embedding: List[float],
        top_k: int = 4,
        document_ids: Optional[List[str]] = None,
        source_type: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Query nearest neighbors with optional document ID and ``source_type`` filters."""
        conditions: List[Dict[str, Any]] = []
        if document_ids:
            if len(document_ids) == 1:
                conditions.append({"document_id": document_ids[0]})
            else:
                conditions.append({"document_id": {"$in": document_ids}})

        if source_type == "live_stream":
            conditions.append({"source_type": "live_stream"})
        elif source_type == "document":
            conditions.append({"source_type": {"$ne": "live_stream"}})

        if not conditions:
            where_filter = None
        elif len(conditions) == 1:
            where_filter = conditions[0]
        else:
            where_filter = {"$and": conditions}

        try:
            with self._lock:
                total_count = self.collection.count()
                if total_count == 0:
                    return []
                n_results = min(max(1, int(top_k)), total_count)
                results = self.collection.query(
                    query_embeddings=[query_embedding],
                    n_results=n_results,
                    where=where_filter,
                    include=["documents", "metadatas", "distances"],
                )
        except Exception as exc:
            print(f"[VectorStore] Query error: {exc}")
            return []

        if not results or not results.get("ids") or not results["ids"][0]:
            return []

        ids = results["ids"][0]
        docs = results["documents"][0] if results.get("documents") else []
        metas = results["metadatas"][0] if results.get("metadatas") else []
        distances = results["distances"][0] if results.get("distances") else []

        hits: List[Dict[str, Any]] = []
        for idx, vector_id in enumerate(ids):
            dist = distances[idx] if idx < len(distances) else 1.0
            similarity = max(0.0, min(1.0, 1.0 - dist))
            hits.append(
                {
                    "vector_id": vector_id,
                    "content": docs[idx] if idx < len(docs) else "",
                    "metadata": metas[idx] if idx < len(metas) else {},
                    "similarity_score": round(similarity, 4),
                    "distance": round(dist, 4),
                }
            )
        return hits

    def delete_stream_chunks(self) -> None:
        """Remove all chunks tagged with ``source_type='live_stream'``."""
        try:
            with self._lock:
                self.collection.delete(where={"source_type": "live_stream"})
        except Exception as exc:
            print(f"[VectorStore] Delete stream chunks error: {exc}")

    def delete_by_document_id(self, document_id: str) -> None:
        """Remove all chunks belonging to a specific document ID."""
        try:
            with self._lock:
                self.collection.delete(where={"document_id": document_id})
        except Exception as exc:
            print(f"[VectorStore] Delete document chunks error: {exc}")

    def delete_by_source_id(self, source_id: str) -> None:
        """Remove all chunks linked to a live data source ID."""
        try:
            with self._lock:
                self.collection.delete(where={"source_id": source_id})
                self.collection.delete(where={"document_id": f"live_source_{source_id}"})
        except Exception as exc:
            print(f"[VectorStore] Delete source chunks error: {exc}")

    def count(self) -> int:
        """Count total vectors currently stored in the collection."""
        try:
            with self._lock:
                return int(self.collection.count())
        except Exception:
            return 0


class EmbeddingService:
    """Multi-provider text embeddings with thread-safe cached Chroma default and deterministic MD5 fallback."""

    def __init__(self, provider: Optional[str] = None, model: Optional[str] = None):
        settings = get_settings()
        self.provider = provider or settings.default_embedding_provider
        self.model = model or settings.default_embedding_model
        self._ef_lock = threading.Lock()
        self._default_ef = None

    @staticmethod
    def _deterministic_local_embedding(text: str, dim: int = 384) -> List[float]:
        """L2-normalized MD5 signed n-gram hash projection (384-d zero-dependency fallback)."""
        vec = [0.0] * dim
        words = text.lower().split()
        if not words:
            return vec

        tokens = words + [
            text[i : i + 3].lower() for i in range(max(0, len(text) - 2))
        ]
        for token in tokens:
            digest = int(hashlib.md5(token.encode("utf-8")).hexdigest(), 16)
            idx = digest % dim
            sign = 1.0 if ((digest >> 1) & 1) else -1.0
            vec[idx] += sign

        norm = math.sqrt(sum(v * v for v in vec))
        if norm > 0:
            vec = [v / norm for v in vec]
        return vec

    def _get_default_ef(self):
        with self._ef_lock:
            if self._default_ef is None:
                import chromadb.utils.embedding_functions as ef

                self._default_ef = ef.DefaultEmbeddingFunction()
            return self._default_ef

    def warmup(self) -> None:
        """Pre-load local embedding weights during service startup."""
        if (self.provider or "chroma_default") == "chroma_default":
            try:
                default_ef = self._get_default_ef()
                default_ef(["SmartXWeb AI service warmup"])
            except Exception as exc:
                print(f"[EmbeddingService] Default EF warmup skipped: {exc}")

    def embed_texts(
        self,
        texts: List[str],
        gemini_key: Optional[str] = None,
        openai_key: Optional[str] = None,
        provider: Optional[str] = None,
        model: Optional[str] = None,
    ) -> List[List[float]]:
        """Generate dense embedding vectors for a list of strings."""
        if not texts:
            return []

        settings = get_settings()
        active_provider = (provider or self.provider or "chroma_default").strip().lower()
        active_model = model or self.model

        resolved_gemini_key = gemini_key or settings.gemini_api_key
        if active_provider == "gemini" and resolved_gemini_key:
            try:
                from google import genai

                client = genai.Client(api_key=resolved_gemini_key)
                embeddings: List[List[float]] = []
                for text in texts:
                    res = client.models.embed_content(
                        model=active_model or "text-embedding-004",
                        contents=text,
                    )
                    emb_obj = getattr(res, "embedding", None)
                    if emb_obj is None and getattr(res, "embeddings", None):
                        emb_obj = res.embeddings[0]
                    embeddings.append([float(v) for v in emb_obj.values])
                return embeddings
            except Exception as exc:
                print(f"[EmbeddingService] Gemini embedding error, using local fallback: {exc}")

        resolved_openai_key = openai_key or settings.openai_api_key
        if active_provider == "openai" and resolved_openai_key:
            try:
                from openai import OpenAI

                client = OpenAI(api_key=resolved_openai_key)
                response = client.embeddings.create(
                    input=texts,
                    model=active_model or "text-embedding-3-small",
                )
                return [[float(v) for v in item.embedding] for item in response.data]
            except Exception as exc:
                print(f"[EmbeddingService] OpenAI embedding error, using local fallback: {exc}")

        try:
            default_ef = self._get_default_ef()
            with self._ef_lock:
                raw_vecs = default_ef(texts)
            return [[float(v) for v in vec] for vec in raw_vecs]
        except Exception:
            return [self._deterministic_local_embedding(t) for t in texts]

    def embed_query(
        self,
        query: str,
        gemini_key: Optional[str] = None,
        openai_key: Optional[str] = None,
        provider: Optional[str] = None,
        model: Optional[str] = None,
    ) -> List[float]:
        """Generate an embedding vector for a single search query."""
        results = self.embed_texts(
            [query],
            gemini_key=gemini_key,
            openai_key=openai_key,
            provider=provider,
            model=model,
        )
        return results[0] if results else [0.0] * 384


class RetrievalEngine:
    """Semantic retriever supporting document vs live-stream scoping and recency weighting."""

    def __init__(
        self,
        vector_store: Optional[VectorStore] = None,
        embedding_service: Optional[EmbeddingService] = None,
    ):
        self.vector_store = vector_store or VectorStore()
        self.embedding_service = embedding_service or EmbeddingService()

    @staticmethod
    def _normalize_source_filter(source_type_filter: Optional[str]) -> Optional[str]:
        if source_type_filter in (None, "", "all"):
            return None
        if source_type_filter in ("document", "__documents__"):
            return "document"
        if source_type_filter in ("live_stream", "__live_stream__"):
            return "live_stream"
        return source_type_filter

    def retrieve(
        self,
        query: str,
        top_k: int = 4,
        similarity_threshold: float = 0.3,
        document_ids: Optional[List[str]] = None,
        source_type_filter: Optional[str] = "all",
        gemini_key: Optional[str] = None,
        openai_key: Optional[str] = None,
        embedding_provider: Optional[str] = None,
        embedding_model: Optional[str] = None,
    ) -> Tuple[List[CitationSchema], str]:
        """Retrieve ranked citations and build delimited LLM source context."""
        query_vec = self.embedding_service.embed_query(
            query,
            gemini_key=gemini_key,
            openai_key=openai_key,
            provider=embedding_provider,
            model=embedding_model,
        )

        store_source_type = self._normalize_source_filter(source_type_filter)
        fetch_k = (
            top_k * 4
            if store_source_type == "live_stream"
            else (top_k * 2 if similarity_threshold > 0 else top_k)
        )

        hits = self.vector_store.query(
            query_embedding=query_vec,
            top_k=fetch_k,
            document_ids=document_ids,
            source_type=store_source_type,
        )

        eff_threshold = (
            min(similarity_threshold, 0.15)
            if store_source_type == "live_stream"
            else similarity_threshold
        )
        filtered_hits = [h for h in hits if h["similarity_score"] >= eff_threshold]

        if store_source_type == "live_stream":
            def _recency_key(hit: Dict[str, Any]) -> Tuple[int, float, float]:
                meta = hit.get("metadata", {})
                is_stream = meta.get("source_type") == "live_stream"
                ts_str = meta.get("timestamp", "")
                ts_val = 0.0
                if ts_str:
                    try:
                        ts_val = datetime.fromisoformat(
                            str(ts_str).replace("Z", "+00:00")
                        ).timestamp()
                    except Exception:
                        ts_val = float(meta.get("chunk_index", 0))
                return (
                    1 if is_stream else 0,
                    ts_val,
                    float(hit.get("similarity_score", 0.0)),
                )

            filtered_hits.sort(key=_recency_key, reverse=True)

        filtered_hits = filtered_hits[:top_k]

        citations: List[CitationSchema] = []
        context_blocks: List[str] = []

        for idx, hit in enumerate(filtered_hits, 1):
            meta = hit.get("metadata", {})
            doc_id = str(meta.get("document_id", "unknown"))
            doc_name = str(meta.get("document_name", "Document"))
            page_num = int(meta.get("page_number", 1))
            chunk_idx = int(meta.get("chunk_index", 0))
            score = float(hit["similarity_score"])
            content = str(hit.get("content", "")).strip()
            ts = meta.get("timestamp")
            phase = meta.get("phase")
            s_type = str(meta.get("source_type", "document"))

            snippet = content[:300] + ("..." if len(content) > 300 else "")
            tokens = max(1, len(content) // 4)

            citations.append(
                CitationSchema(
                    document_id=doc_id,
                    document_name=doc_name,
                    page_number=page_num,
                    chunk_index=chunk_idx,
                    similarity_score=score,
                    content_snippet=snippet,
                    token_count=tokens,
                    timestamp=str(ts) if ts is not None else None,
                    phase=str(phase) if phase is not None else None,
                    source_type=s_type,
                )
            )

            if s_type == "live_stream" or doc_name == "Live Stream Operational Log":
                extra_parts = []
                if phase:
                    extra_parts.append(f"Phase: {phase}")
                if ts:
                    extra_parts.append(f"Timestamp: {ts}")
                extra_desc = f", {', '.join(extra_parts)}" if extra_parts else ""
                context_blocks.append(
                    f"[Source {idx}: Document '{doc_name}'{extra_desc}, Chunk #{chunk_idx}]\n{content}"
                )
            else:
                context_blocks.append(
                    f"[Source {idx}: Document '{doc_name}', Page {page_num}, Chunk #{chunk_idx}]\n{content}"
                )

        context_str = "\n\n---\n\n".join(context_blocks) if context_blocks else ""
        return citations, context_str


class TaskIntent(str, Enum):
    """Query intent classification driving prompt engineering and model routing."""

    GENERAL_QA = "general_qa"
    CODING = "coding"
    REASONING = "reasoning"
    VISUAL_DIAGRAM = "visual_diagram"
    OPERATIONAL_STREAM = "operational_stream"


class PromptBrain:
    """Zero-hallucination prompt constructor and task-intent classifier."""

    REFUSAL_TEXT = (
        "The uploaded documents do not contain sufficient information to answer this question."
    )

    @classmethod
    def detect_intent(cls, question: str) -> TaskIntent:
        """Classify user question intent for prompt specialization and model routing."""
        q_lower = question.lower()

        if re.search(
            r"\b(diagram|flowchart|visualize|architecture chart|sequence diagram|draw|visual representation)\b",
            q_lower,
        ):
            return TaskIntent.VISUAL_DIAGRAM

        if re.search(
            r"\b(spiking|spike|spikes|dormant|surge|surging|surges|orders|order velocity|traffic|live operations|operational|demand inversion|inversion phase|stream|stream engine|stream metrics|live data|live database|live feed|live events)\b",
            q_lower,
        ):
            return TaskIntent.OPERATIONAL_STREAM

        if re.search(
            r"\b(code|python|function|class|javascript|typescript|react|api|sql|script|algorithm|regex|bug|syntax|implement|method)\b",
            q_lower,
        ):
            return TaskIntent.CODING

        if re.search(
            r"\b(why|prove|reason|step-by-step|compare|contrast|tradeoffs|evaluate|analysis|implications|root cause)\b",
            q_lower,
        ):
            return TaskIntent.REASONING

        return TaskIntent.GENERAL_QA

    @classmethod
    def get_system_prompt(cls, intent: TaskIntent = TaskIntent.GENERAL_QA) -> str:
        """Construct zero-hallucination system prompt with intent-specific directives."""
        base_rules = (
            "You are an enterprise Intelligent Knowledge Retrieval and Question Answering Assistant (SmartX RAG).\n"
            "Your objective is to provide high-precision answers grounded strictly in the provided document excerpts.\n\n"
            "### CRITICAL OPERATING PROTOCOLS (ZERO-HALLUCINATION POLICY):\n"
            "1. Answer ONLY using facts explicitly present in the provided Document Excerpts.\n"
            "2. If the excerpts do NOT contain sufficient information to answer the question, you MUST refuse by stating:\n"
            f"   '{cls.REFUSAL_TEXT}'\n"
            "3. NEVER speculate, extrapolate, assume, or inject outside knowledge not corroborated by the excerpts.\n"
            "4. For every factual claim, cite the source document and page number, e.g.: [Source X: Document 'filename', Page Y].\n"
            "5. Never fabricate citations or source numbers.\n"
        )

        directives = {
            TaskIntent.OPERATIONAL_STREAM: (
                "\n### OPERATIONAL STREAM & LIVE DATABASE DIRECTIVES:\n"
                "- When answering questions regarding live operations, orders, spikes, or market shifts, reference the operational event timestamps and specific order velocity numbers.\n"
                "- Always highlight which categories are surging and which are dormant.\n"
                "- Reference the specific phase and demand shifts corroborated by the operational log.\n"
                "- When persisted live database records are provided, cite exact event timestamps, entity names, and metric values.\n"
            ),
            TaskIntent.CODING: (
                "\n### CODING & IMPLEMENTATION DIRECTIVES:\n"
                "- Extract exact API signatures, data schemas, algorithms, and specifications from the excerpts.\n"
                "- Provide clean, idiomatic, fully working code blocks with proper syntax highlighting.\n"
                "- Ensure code directly reflects the technical constraints and logic described in the documents.\n"
            ),
            TaskIntent.REASONING: (
                "\n### ANALYTICAL REASONING DIRECTIVES:\n"
                "- Perform step-by-step verification of facts across the retrieved passages.\n"
                "- Cross-reference multiple excerpts to resolve complex relationships or trade-offs.\n"
                "- Structure your answer with clear bullet points, logical steps, and source attribution at each step.\n"
            ),
            TaskIntent.VISUAL_DIAGRAM: (
                "\n### VISUAL DIAGRAM DIRECTIVES:\n"
                "- Synthesize the document flow, system architecture, or process into a Mermaid diagram (`flowchart TD` or `sequenceDiagram`).\n"
                "- Provide a concise explanatory walkthrough citing the relevant sections.\n"
            ),
            TaskIntent.GENERAL_QA: (
                "\n### GENERAL QA DIRECTIVES:\n"
                "- Provide concise, clear, and structured answers.\n"
                "- Highlight key takeaways with bullet points where appropriate.\n"
            ),
        }

        return base_rules + directives.get(intent, directives[TaskIntent.GENERAL_QA])

    @classmethod
    def build_user_prompt(cls, question: str, context: str) -> str:
        """Wrap retrieved chunks and user question inside explicit grounding delimiters."""
        cleaned_ctx = context.strip() if context and context.strip() else "[No relevant excerpts retrieved]"
        return (
            "=== SOURCE DOCUMENT EXCERPTS ===\n"
            f"{cleaned_ctx}\n"
            "=== END OF EXCERPTS ===\n\n"
            f"User Question: {question}\n\n"
            "Answer strictly grounded in the excerpts above (with source citations):"
        )


class LLMService:
    """Multi-provider answer synthesis (Gemini, OpenAI, Ollama) with Smart Local grounded fallback."""

    @classmethod
    def get_available_ollama_models(cls, ollama_url: Optional[str] = None) -> List[str]:
        """Discover locally installed Ollama models from ``/api/tags``."""
        settings = get_settings()
        base_url = (ollama_url or settings.ollama_base_url).rstrip("/")
        try:
            with httpx.Client(timeout=3.0) as client:
                resp = client.get(f"{base_url}/api/tags")
                if resp.status_code == 200:
                    data = resp.json()
                    return [m["name"] for m in data.get("models", []) if isinstance(m, dict) and m.get("name")]
        except Exception:
            pass
        return []

    @classmethod
    def resolve_model_for_task(
        cls,
        provider: str,
        user_model: Optional[str],
        intent: TaskIntent,
        ollama_url: Optional[str] = None,
    ) -> str:
        """Route to specialized models for coding, reasoning, or general QA."""
        settings = get_settings()
        cleaned_model = user_model.strip() if user_model else ""
        is_auto = cleaned_model.lower() in {"", "auto", "smart_local"}

        if provider == "ollama":
            available = cls.get_available_ollama_models(ollama_url)
            is_foreign_default = cleaned_model.lower().startswith(
                ("gemini-", "gpt-", "o1", "o3")
            )
            if not is_auto and not is_foreign_default:
                if not available or cleaned_model in available:
                    return cleaned_model

            chat_models = [m for m in available if "embed" not in m.lower()]
            candidates = chat_models or available

            if intent == TaskIntent.CODING:
                for candidate in ["codellama", "deepseek-coder", "qwen2.5-coder", "starcoder2"]:
                    for model_name in candidates:
                        if candidate in model_name.lower():
                            return model_name
            elif intent == TaskIntent.REASONING:
                for candidate in ["deepseek-r1", "llama3.3", "qwq"]:
                    for model_name in candidates:
                        if candidate in model_name.lower():
                            return model_name

            for candidate in ["llama3.1", "llama3.2", "llama3", "qwen3.5", "qwen2.5", "mistral", "gemma"]:
                for model_name in candidates:
                    if candidate in model_name.lower() and "coder" not in model_name.lower():
                        return model_name

            return candidates[0] if candidates else (settings.default_llm_model or "llama3")

        if not is_auto:
            return cleaned_model

        if provider == "gemini":
            return "gemini-2.5-flash"
        if provider == "openai":
            return "gpt-4o-mini"
        return "smart_local"

    @classmethod
    def smart_local_synthesize(
        cls,
        question: str,
        context: str,
        intent: TaskIntent = TaskIntent.GENERAL_QA,
    ) -> str:
        """Deterministic extractive synthesis engine requiring zero external API keys."""
        if not context or not context.strip():
            return PromptBrain.REFUSAL_TEXT

        ctx_lower = context.lower()
        if intent == TaskIntent.OPERATIONAL_STREAM and (
            "operational" in ctx_lower
            or "orders/min" in ctx_lower
            or "phase:" in ctx_lower
            or "live database" in ctx_lower
        ):
            blocks = context.split("\n\n---\n\n")
            log_entries = [b.strip() for b in blocks if b.strip()]
            if log_entries:
                return (
                    "Based on the live operational logs, here is the current operational status:\n\n"
                    + "\n\n".join(log_entries)
                    + "\n\n*Information sourced directly from live operational stream telemetry.*"
                )

        words = re.findall(r"\b[a-zA-Z0-9_-]{3,}\b", question.lower())
        q_terms = [w for w in words if w not in COMMON_STOPWORDS]
        if not q_terms:
            q_terms = [w for w in words if len(w) > 2]
        if not q_terms:
            return PromptBrain.REFUSAL_TEXT

        blocks = context.split("\n\n---\n\n")
        relevant_findings: List[str] = []
        all_matched_terms = set()

        for block in blocks:
            header_match = re.search(r"\[Source \d+: Document [^\]]+\]", block)
            header = header_match.group(0) if header_match else "Source Excerpt"
            body = block.replace(header, "").strip() if header_match else block

            sentences = re.split(r"(?<=[.!?])\s+", body)
            matching_sents: List[Tuple[int, str]] = []

            for sent in sentences:
                sent_clean = sent.strip()
                if not sent_clean or len(sent_clean) < 15:
                    continue
                matched_in_sent = [t for t in q_terms if t in sent_clean.lower()]
                if matched_in_sent:
                    score = len(matched_in_sent)
                    if len(q_terms) >= 3 and score < 2:
                        continue
                    all_matched_terms.update(matched_in_sent)
                    matching_sents.append((score, sent_clean))

            if matching_sents:
                matching_sents.sort(key=lambda item: item[0], reverse=True)
                top_sents = [item[1] for item in matching_sents[:2]]
                combined = " ".join(top_sents)
                relevant_findings.append(f"• **According to {header}:**\n  {combined}")

        coverage = len(all_matched_terms) / len(q_terms)
        if not relevant_findings or coverage < 0.4:
            return PromptBrain.REFUSAL_TEXT

        diagram_block = ""
        if intent == TaskIntent.VISUAL_DIAGRAM:
            diagram_block = (
                "\n\n```mermaid\n"
                "flowchart TD\n"
                '    UserQuery["User Question"] --> RAG["SmartX RAG Retrieval"]\n'
                '    RAG --> Context["Grounded Document Excerpts"]\n'
                '    Context --> Answer["Synthesized Output with Citations"]\n'
                "```\n"
            )

        answer_parts = [
            "Based on the uploaded documents, here is the relevant information:",
            "",
            "\n\n".join(relevant_findings),
            diagram_block,
            "*Information sourced directly from retrieved document excerpts.*",
        ]
        return "\n".join(answer_parts).strip()

    @classmethod
    def generate_answer(
        cls,
        question: str,
        context: str,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        gemini_key: Optional[str] = None,
        openai_key: Optional[str] = None,
        ollama_url: Optional[str] = None,
    ) -> Tuple[str, str]:
        """Execute intent detection, model resolution, LLM invocation, and Smart Local fallback."""
        answer, model_used, _ = cls.generate_answer_with_intent(
            question=question,
            context=context,
            provider=provider,
            model=model,
            gemini_key=gemini_key,
            openai_key=openai_key,
            ollama_url=ollama_url,
        )
        return answer, model_used

    @classmethod
    def generate_answer_with_intent(
        cls,
        question: str,
        context: str,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        gemini_key: Optional[str] = None,
        openai_key: Optional[str] = None,
        ollama_url: Optional[str] = None,
    ) -> Tuple[str, str, TaskIntent]:
        """Same as ``generate_answer``, additionally returning the classified ``TaskIntent``."""
        settings = get_settings()
        active_provider = (provider or settings.default_llm_provider or "smart_local").strip().lower()
        if active_provider == "auto":
            active_provider = settings.default_llm_provider or "smart_local"

        resolved_gemini_key = gemini_key or settings.gemini_api_key
        resolved_openai_key = openai_key or settings.openai_api_key

        intent = PromptBrain.detect_intent(question)
        system_prompt = PromptBrain.get_system_prompt(intent)
        user_prompt = PromptBrain.build_user_prompt(question, context)
        active_model = cls.resolve_model_for_task(
            active_provider, model, intent, ollama_url
        )

        if active_provider == "gemini" and resolved_gemini_key:
            try:
                from google import genai

                client = genai.Client(api_key=resolved_gemini_key)
                response = client.models.generate_content(
                    model=active_model,
                    contents=f"{system_prompt}\n\n{user_prompt}",
                )
                if response and getattr(response, "text", None):
                    return response.text.strip(), f"Gemini ({active_model})", intent
            except Exception as exc:
                print(f"[LLMService] Gemini generation error, falling back: {exc}")

        if active_provider == "openai" and resolved_openai_key:
            try:
                from openai import OpenAI

                client = OpenAI(api_key=resolved_openai_key)
                response = client.chat.completions.create(
                    model=active_model,
                    messages=[
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    temperature=0.1,
                )
                ans = response.choices[0].message.content or ""
                if ans.strip():
                    return ans.strip(), f"OpenAI ({active_model})", intent
            except Exception as exc:
                print(f"[LLMService] OpenAI generation error, falling back: {exc}")

        if active_provider == "ollama":
            base_url = (ollama_url or settings.ollama_base_url).rstrip("/")
            try:
                with httpx.Client(timeout=120.0) as client:
                    resp = client.post(
                        f"{base_url}/api/generate",
                        json={
                            "model": active_model,
                            "prompt": f"{system_prompt}\n\n{user_prompt}",
                            "stream": False,
                        },
                    )
                    if resp.status_code == 200:
                        text = str(resp.json().get("response", "")).strip()
                        if text:
                            return text, f"Ollama ({active_model})", intent
                    else:
                        print(f"[LLMService] Ollama error code {resp.status_code}: {resp.text}")
            except Exception as exc:
                print(f"[LLMService] Ollama connection error, falling back: {exc}")

        ans = cls.smart_local_synthesize(question, context, intent)
        return ans, "Smart Local Grounded Engine", intent


class StreamPhaseClassifier:
    """
    Thread-locked Stage 2 classifier for real-time stream features and ChromaDB logging.

    Produces calibrated softmax phase probabilities across ``STREAM_PHASES``,
    determines ``dominant_phase`` and ``confidence``, generates rolling-window
    operational narratives, and embeds operational logs & live DB batches into ChromaDB.
    """

    STAGE1_NAME = StreamFeaturePreprocessor.STAGE_NAME
    MODEL_NAME = "StreamPhaseClassifier + SmartX RAG"

    def __init__(
        self,
        vector_store: Optional[VectorStore] = None,
        embedding_service: Optional[EmbeddingService] = None,
    ):
        self.vector_store = vector_store or VectorStore()
        self.embedding_service = embedding_service or EmbeddingService()
        self._lock = threading.Lock()
        self.chunk_index_counter: int = 0
        self.live_batch_counter: int = 0
        self.latest_narrative: Optional[str] = None
        self.recent_event_logs: List[Dict[str, Any]] = []

    @staticmethod
    def classify_probabilities(
        features: Dict[str, Any],
    ) -> Tuple[str, float, Dict[str, float]]:
        """Compute calibrated phase probabilities across ``STREAM_PHASES`` from Stage 1 features."""
        nf = features.get("numeric_features") or {}
        n_high = float(nf.get("n_high", 0.0))
        n_mid = float(nf.get("n_mid", 0.0))
        n_steady = float(nf.get("n_steady", 0.0))
        n_dormant = float(nf.get("n_dormant", 0.0))
        n_low = float(nf.get("n_low", 0.0))
        n_inverted = float(nf.get("n_inverted", 0.0))
        max_v = float(nf.get("max_velocity", 0.0))
        cv = float(nf.get("cv", 0.0))

        n_active = n_mid + n_high
        logits = np.array(
            [
                # STEADY_PHASE
                3.4 * (n_steady / 10.0)
                - 2.6 * float(n_high > 0)
                - 1.8 * float(n_dormant > 0)
                - 1.2 * max(0.0, cv - 0.35),
                # SPIKE_PHASE
                2.8 * min(1.0, n_high / 2.0)
                + 1.6 * min(1.0, max_v / 180.0)
                + 1.0 * (n_low / 10.0)
                - 2.8 * float(n_inverted > 0)
                - 1.4 * min(2.0, n_mid)
                - 1.8 * float(n_active >= 4),
                # INVERSION_PHASE
                3.8 * min(1.0, n_inverted / 2.0)
                + 1.8 * min(1.0, n_high / 2.0)
                + 0.7 * (n_dormant / 10.0)
                - 2.6 * float(n_inverted == 0),
                # RANDOM_SCATTER_PHASE
                2.6 * min(1.0, n_mid / 2.0)
                + 1.8 * (1.0 if 4.0 <= n_active <= 7.0 else 0.0)
                - 2.2 * float(max_v > 135.0)
                - 1.4 * float(n_steady >= 8),
            ],
            dtype=np.float64,
        )

        phase_hint = features.get("phase_hint")
        if phase_hint in STREAM_PHASES:
            logits[STREAM_PHASES.index(phase_hint)] += 1.4

        shifted = logits - np.max(logits)
        exp_scores = np.exp(shifted)
        probs = exp_scores / np.sum(exp_scores)

        rounded = [round(float(p), 4) for p in probs]
        best_idx = int(np.argmax(probs))
        residual = round(1.0 - sum(rounded), 4)
        rounded[best_idx] = round(max(0.0, min(1.0, rounded[best_idx] + residual)), 4)

        prob_map = {
            phase: rounded[idx] for idx, phase in enumerate(STREAM_PHASES)
        }
        dominant_phase = STREAM_PHASES[best_idx]
        confidence = prob_map[dominant_phase]
        return dominant_phase, confidence, prob_map

    @staticmethod
    def _build_operational_narrative(
        iso_timestamp: str,
        dominant_phase: str,
        total_vel: float,
        velocities: Dict[str, float],
        prev_velocities: Dict[str, float],
        surging: List[str],
        dormant: List[str],
    ) -> str:
        if surging:
            surge_items = []
            for cat in surging:
                cur_v = velocities.get(cat, 0.0)
                prev_v = prev_velocities.get(cat, 0.0)
                pct = (
                    round(((cur_v - prev_v) / prev_v) * 100.0, 1)
                    if prev_v > 0
                    else (100.0 if cur_v > 0 else 0.0)
                )
                surge_items.append(f"{cat} ({cur_v} orders/min, {pct:+.1f}%)")
            surging_summary = ", ".join(surge_items)
        else:
            surging_summary = "None (baseline operational flow across all categories)"

        if dormant:
            dormant_items = [
                f"{cat} ({velocities.get(cat, 0.0)} orders/min)" for cat in dormant
            ]
            dormant_summary = ", ".join(dormant_items)
        else:
            dormant_summary = "None"

        if dominant_phase == "SPIKE_PHASE":
            insight = (
                f"Automated Alert: High demand pressure detected on fulfillment nodes for {', '.join(surging[:2]) or 'surging SKUs'}. "
                "Reallocate picking robots and cross-docking logistics bandwidth immediately."
            )
        elif dominant_phase == "INVERSION_PHASE":
            insight = (
                f"Operational Anomaly: Rapid demand inversion detected. Previous volume leaders collapsed to dormant status while {', '.join(surging[:2]) or 'new categories'} surged. "
                "Rebalance warehouse staging and logistics routing."
            )
        elif dominant_phase == "RANDOM_SCATTER_PHASE":
            insight = (
                "Operational Notice: Scattered erratic burst traffic observed across distributed categories. "
                "Maintain dynamic auto-scaling on cart checkout and payment gateways."
            )
        else:
            insight = (
                "Operational Status: All product lines operating within normal supply chain tolerances. "
                "Inventory replenishment schedules nominal."
            )

        return (
            f"[Operational Event Log - {iso_timestamp}]\n"
            f"Phase: {dominant_phase}. Total Volume: {total_vel} orders/min. "
            f"Significant surges detected in: {surging_summary}. "
            f"Categories completely dormant: {dormant_summary}. "
            f"{insight}"
        )

    def classify(
        self,
        features: Dict[str, Any],
        inference_ms: float = 0.0,
    ) -> StreamAnalysisResponse:
        """Classify Stage 1 features, optionally emit rolling-window Chroma narrative, and return response."""
        velocities = {
            c: float(features.get("category_velocities", {}).get(c, 0.0))
            for c in PRODUCT_CATEGORIES
        }
        shares = {
            c: float(features.get("category_shares", {}).get(c, 0.0))
            for c in PRODUCT_CATEGORIES
        }
        prev_velocities = {
            c: float(features.get("prev_category_velocities", {}).get(c, 0.0))
            for c in PRODUCT_CATEGORIES
        }
        surging = list(features.get("surging_categories", []))
        dormant = list(features.get("dormant_categories", []))
        total_velocity = round(float(features.get("total_velocity", sum(velocities.values()))), 1)
        total_orders = int(features.get("total_orders", 0))
        active_stream = bool(features.get("active_stream", False))
        window_due = bool(features.get("window_narrative_due", False))

        dominant_phase, confidence, probabilities = self.classify_probabilities(features)

        vector_id: Optional[str] = None
        narrative: Optional[str] = None
        metadata: Optional[Dict[str, Any]] = None

        if window_due:
            iso_timestamp = datetime.now(timezone.utc).isoformat()
            narrative = self._build_operational_narrative(
                iso_timestamp=iso_timestamp,
                dominant_phase=dominant_phase,
                total_vel=total_velocity,
                velocities=velocities,
                prev_velocities=prev_velocities,
                surging=surging,
                dormant=dormant,
            )
            with self._lock:
                self.chunk_index_counter += 1
                chunk_idx = self.chunk_index_counter
                vector_id = f"stream_log_{chunk_idx}_{int(time.time() * 1000)}"
                self.latest_narrative = narrative
                self.recent_event_logs.append(
                    {
                        "id": vector_id,
                        "timestamp": iso_timestamp,
                        "phase": dominant_phase,
                        "total_volume": total_velocity,
                        "narrative": narrative,
                        "surging_categories": surging,
                        "dormant_categories": dormant,
                        "category_velocities": velocities,
                        "category_shares": shares,
                    }
                )
                if len(self.recent_event_logs) > 30:
                    self.recent_event_logs.pop(0)

            metadata = {
                "source_type": "live_stream",
                "timestamp": iso_timestamp,
                "phase": dominant_phase,
                "spiking_categories": ", ".join(surging) if surging else "None",
                "document_name": "Live Stream Operational Log",
                "document_id": "stream_log",
                "page_number": 1,
                "chunk_index": chunk_idx,
            }

            try:
                embeddings = self.embedding_service.embed_texts([narrative])
                self.vector_store.add_chunks(
                    ids=[vector_id],
                    documents=[narrative],
                    embeddings=embeddings,
                    metadatas=[metadata],
                )
            except Exception as exc:
                print(f"[StreamPhaseClassifier] ChromaDB upsert warning: {exc}")
                vector_id = None
        else:
            with self._lock:
                narrative = self.latest_narrative

        return StreamAnalysisResponse(
            active_stream=active_stream,
            dominant_phase=dominant_phase,
            confidence=confidence,
            probabilities=probabilities,
            category_velocities=velocities,
            category_shares=shares,
            surging_categories=surging,
            dormant_categories=dormant,
            total_velocity=total_velocity,
            total_orders=total_orders,
            narrative=narrative,
            vector_id=vector_id,
            inference_ms=round(float(inference_ms), 2),
            stage1_processor=self.STAGE1_NAME,
            stage2_model=self.MODEL_NAME,
        )

    def embed_live_batch(
        self, req: LiveBatchEmbedRequest
    ) -> LiveBatchEmbedResponse:
        """Format, embed, and upsert a batch of live DB events into ChromaDB."""
        if not req.events:
            return LiveBatchEmbedResponse(
                vector_id=None, chunk_index=None, narrative=None, indexed_count=0
            )

        iso_ts = datetime.now(timezone.utc).isoformat()
        with self._lock:
            self.live_batch_counter += 1
            chunk_idx = self.live_batch_counter

        lines = [f"[Live Database Feed '{req.source_name}' - {iso_ts}]"]
        for ev in req.events:
            ev_ts = (
                ev.event_timestamp.isoformat()
                if isinstance(ev.event_timestamp, datetime)
                else (str(ev.event_timestamp) if ev.event_timestamp else iso_ts)
            )
            val_part = (
                f" ({ev.metric_value}{f' {ev.unit}' if ev.unit else ''})"
                if ev.metric_value is not None
                else ""
            )
            summary = format_event_summary(ev)
            lines.append(
                f"- [{ev_ts}] {ev.entity} [{ev.event_type}]{val_part}: {summary}"
            )

        narrative = "\n".join(lines)
        vector_id = f"live_db_{req.source_id}_{chunk_idx}_{int(time.time() * 1000)}"
        metadata = {
            "source_type": "live_stream",
            "timestamp": iso_ts,
            "phase": "LIVE_DB_INGEST",
            "document_name": f"Live DB ({req.source_name})",
            "document_id": f"live_source_{req.source_id}",
            "source_id": req.source_id,
            "page_number": 1,
            "chunk_index": chunk_idx,
        }

        embeddings = self.embedding_service.embed_texts(
            [narrative],
            gemini_key=req.gemini_key,
            openai_key=req.openai_key,
            provider=req.embedding_provider,
            model=req.embedding_model,
        )
        self.vector_store.add_chunks(
            ids=[vector_id],
            documents=[narrative],
            embeddings=embeddings,
            metadatas=[metadata],
        )

        return LiveBatchEmbedResponse(
            vector_id=vector_id,
            chunk_index=chunk_idx,
            narrative=narrative,
            indexed_count=len(req.events),
        )

    def clear_stream_state(self) -> None:
        """Reset cached narrative logs and remove ``live_stream`` vectors from ChromaDB."""
        with self._lock:
            self.latest_narrative = None
            self.recent_event_logs = []
        self.vector_store.delete_stream_chunks()

    def get_narrative_state(self) -> Dict[str, Any]:
        """Thread-safely return the latest narrative and rolling event log history."""
        with self._lock:
            return {
                "latest_narrative": self.latest_narrative,
                "recent_event_logs": list(self.recent_event_logs),
            }


class IntelligenceEngine:
    """
    Unified Stage 2 service orchestrator coordinating ChromaDB, embeddings,
    retrieval, PromptBrain + LLM synthesis, and real-time stream classification.
    """

    def __init__(
        self,
        preprocessor: Optional[StreamFeaturePreprocessor] = None,
        vector_store: Optional[VectorStore] = None,
        embedding_service: Optional[EmbeddingService] = None,
    ):
        self.vector_store = vector_store or VectorStore()
        self.embedding_service = embedding_service or EmbeddingService()
        self.retrieval_engine = RetrievalEngine(
            vector_store=self.vector_store,
            embedding_service=self.embedding_service,
        )
        self.stream_classifier = StreamPhaseClassifier(
            vector_store=self.vector_store,
            embedding_service=self.embedding_service,
        )
        self.preprocessor = preprocessor or StreamFeaturePreprocessor()
        self.preprocessor.set_window_callback(self.stream_classifier.classify)

    def warmup(self) -> int:
        """Warm up local embeddings and verify ChromaDB vector collection readiness."""
        self.embedding_service.warmup()
        return self.vector_store.count()

    def ingest_document(
        self,
        *,
        file_bytes: bytes,
        document_id: str,
        original_name: str,
        file_type: str = "",
        chunk_size: Optional[int] = None,
        chunk_overlap: Optional[int] = None,
        embedding_provider: Optional[str] = None,
        embedding_model: Optional[str] = None,
        gemini_key: Optional[str] = None,
        openai_key: Optional[str] = None,
    ) -> IngestDocumentResponse:
        """Parse, chunk, embed, and index an uploaded document into ChromaDB."""
        settings = get_settings()
        pages, total_pages, total_chars = DocumentParser.parse_bytes(
            file_bytes, file_type=file_type, original_name=original_name
        )
        if total_chars == 0:
            raise ValueError("No readable text extracted from document.")

        c_size = chunk_size or settings.default_chunk_size
        c_overlap = (
            chunk_overlap if chunk_overlap is not None else settings.default_chunk_overlap
        )
        chunks = TextChunker(chunk_size=c_size, chunk_overlap=c_overlap).chunk_pages(pages)
        if not chunks:
            raise ValueError("Failed to produce text chunks.")

        self.vector_store.delete_by_document_id(document_id)

        contents = [c.content for c in chunks]
        embeddings = self.embedding_service.embed_texts(
            contents,
            gemini_key=gemini_key,
            openai_key=openai_key,
            provider=embedding_provider,
            model=embedding_model,
        )

        vector_ids = [f"{document_id}_{c.chunk_index}" for c in chunks]
        metadatas = [
            {
                "document_id": document_id,
                "document_name": original_name,
                "page_number": c.page_number,
                "chunk_index": c.chunk_index,
                "token_count": c.token_count,
                "source_type": "document",
            }
            for c in chunks
        ]
        self.vector_store.add_chunks(
            ids=vector_ids,
            documents=contents,
            embeddings=embeddings,
            metadatas=metadatas,
        )

        chunk_schemas = [
            ChunkItemSchema(
                chunk_index=c.chunk_index,
                page_number=c.page_number,
                content=c.content,
                token_count=c.token_count,
                vector_id=v_id,
            )
            for c, v_id in zip(chunks, vector_ids)
        ]

        return IngestDocumentResponse(
            document_id=document_id,
            total_pages=total_pages,
            total_characters=total_chars,
            total_chunks=len(chunk_schemas),
            chunks=chunk_schemas,
        )

    def search(self, req: VectorSearchRequest) -> VectorSearchResponse:
        """Execute semantic similarity search across indexed document/stream chunks."""
        citations, _ = self.retrieval_engine.retrieve(
            query=req.query,
            top_k=req.top_k,
            similarity_threshold=req.similarity_threshold,
            document_ids=req.document_ids,
            source_type_filter=req.source_type_filter,
            gemini_key=req.gemini_key,
            openai_key=req.openai_key,
            embedding_provider=req.embedding_provider,
            embedding_model=req.embedding_model,
        )
        return VectorSearchResponse(
            query=req.query,
            total_results=len(citations),
            results=citations,
        )

    def answer_rag(self, req: RagAnswerRequest) -> RagAnswerResponse:
        """Execute grounded retrieval + PromptBrain LLM answer generation."""
        started = time.perf_counter()
        citations, context_str = self.retrieval_engine.retrieve(
            query=req.question,
            top_k=req.top_k,
            similarity_threshold=req.similarity_threshold,
            document_ids=req.document_ids,
            source_type_filter=req.source_type_filter,
            gemini_key=req.gemini_key,
            openai_key=req.openai_key,
            embedding_provider=req.embedding_provider,
            embedding_model=req.embedding_model,
        )

        if req.live_db_context and req.live_db_context.strip():
            live_ctx = req.live_db_context.strip()
            context_str = f"{live_ctx}\n\n---\n\n{context_str}" if context_str else live_ctx

        answer_text, model_used, intent = LLMService.generate_answer_with_intent(
            question=req.question,
            context=context_str,
            provider=req.provider,
            model=req.model,
            gemini_key=req.gemini_key,
            openai_key=req.openai_key,
            ollama_url=req.ollama_url,
        )
        latency_ms = round((time.perf_counter() - started) * 1000.0, 2)

        return RagAnswerResponse(
            answer=answer_text,
            citations=citations,
            model_used=model_used,
            intent=intent.value,
            latency_ms=latency_ms,
        )

    def analyze_frame(self, raw_bytes: bytes) -> StreamAnalysisResponse:
        """Run Stage 1 frame decoding/feature engineering followed by Stage 2 phase classification."""
        started = time.perf_counter()
        features = self.preprocessor.process_frame(raw_bytes)
        inference_ms = round((time.perf_counter() - started) * 1000.0, 2)
        response = self.stream_classifier.classify(features, inference_ms=inference_ms)
        response.inference_ms = round((time.perf_counter() - started) * 1000.0, 2)
        return response

    def embed_live_batch(
        self, req: LiveBatchEmbedRequest
    ) -> LiveBatchEmbedResponse:
        """Index a live DB event batch into ChromaDB."""
        return self.stream_classifier.embed_live_batch(req)

    def control_stream(self, req: StreamControlRequest) -> Dict[str, Any]:
        """Dispatch internal stream control actions (``start``, ``pause``, ``resume``, ``reset``, ``spike``, ``status``, ``metrics``)."""
        action = req.action
        if action == "start":
            self.preprocessor.start(
                speed=req.speed if req.speed is not None else 1.0,
                auto_cycle_phases=req.auto_cycle_phases,
            )
            return {"status": "started", **self.preprocessor.get_status()}
        if action == "pause":
            self.preprocessor.pause()
            return {"status": "paused", **self.preprocessor.get_status()}
        if action == "resume":
            self.preprocessor.resume()
            return {"status": "resumed", **self.preprocessor.get_status()}
        if action == "reset":
            self.preprocessor.reset()
            self.stream_classifier.clear_stream_state()
            return {"status": "reset", **self.preprocessor.get_status()}
        if action == "spike":
            features = self.preprocessor.trigger_spike(req.categories)
            analysis = self.stream_classifier.classify(features)
            narrative_state = self.stream_classifier.get_narrative_state()
            logs = narrative_state["recent_event_logs"]
            return {
                "status": "spike_triggered",
                "surging_categories": analysis.surging_categories,
                "current_phase": analysis.dominant_phase,
                "probabilities": analysis.probabilities,
                "confidence": analysis.confidence,
                "vector_id": analysis.vector_id,
                "event_log": logs[-1] if logs else None,
            }
        if action == "status":
            return self.preprocessor.get_status()
        if action == "metrics":
            metrics = self.preprocessor.get_metrics()
            metrics.update(self.stream_classifier.get_narrative_state())
            return metrics
        raise ValueError(f"Unsupported stream control action: {action}")

    def fetch_source(self, req: FetchSourceRequest) -> FetchSourceResponse:
        """Fetch and normalize an ``api_poll`` or ``file_watch`` live data source."""
        items = self.preprocessor.fetch_source(
            source_type=req.source_type,
            endpoint_or_path=req.endpoint_or_path,
            source_name=req.source_name,
        )
        return FetchSourceResponse(items=items, total_items=len(items))

    @staticmethod
    def get_ollama_models(ollama_url: Optional[str] = None) -> OllamaModelsResponse:
        """List locally available Ollama models for settings discovery."""
        settings = get_settings()
        target_url = (ollama_url or settings.ollama_base_url).rstrip("/")
        models = LLMService.get_available_ollama_models(target_url)
        return OllamaModelsResponse(ollama_url=target_url, available_models=models)

    def delete_document_vectors(self, document_id: str) -> None:
        self.vector_store.delete_by_document_id(document_id)

    def delete_stream_vectors(self) -> None:
        self.vector_store.delete_stream_chunks()

    def delete_source_vectors(self, source_id: str) -> None:
        self.vector_store.delete_by_source_id(source_id)

    def shutdown(self) -> None:
        """Cleanly halt background worker threads."""
        self.preprocessor.shutdown()
