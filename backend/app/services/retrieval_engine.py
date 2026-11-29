from datetime import datetime
from typing import List, Dict, Any, Optional, Tuple
from app.services.embedding_service import EmbeddingService
from app.services.vector_store import vector_store
from app.schemas.chat import Citation
from app.config import settings

class RetrievalEngine:
    def __init__(self, embedding_service: Optional[EmbeddingService] = None):
        self.embedding_service = embedding_service or EmbeddingService()

    def retrieve(
        self,
        query: str,
        top_k: int = 4,
        similarity_threshold: float = 0.3,
        document_ids: Optional[List[str]] = None,
        source_type_filter: Optional[str] = "all",
        gemini_key: Optional[str] = None,
        openai_key: Optional[str] = None
    ) -> Tuple[List[Citation], str]:
        """
        Retrieves relevant document chunks and constructs grounded context string.
        Returns: (List[Citation], context_str)
        """
        # 1. Generate query embedding
        query_vec = self.embedding_service.embed_query(
            query,
            gemini_key=gemini_key,
            openai_key=openai_key
        )

        # 2. Vector search in ChromaDB
        store_source_type = None if source_type_filter in [None, "all"] else source_type_filter
        fetch_k = top_k * 4 if source_type_filter == "live_stream" else (top_k * 2 if similarity_threshold > 0 else top_k)

        hits = vector_store.query(
            query_embedding=query_vec,
            top_k=fetch_k,
            document_ids=document_ids,
            source_type=store_source_type
        )

        # 3. Filter by threshold
        eff_threshold = min(similarity_threshold, 0.15) if source_type_filter == "live_stream" else similarity_threshold
        filtered_hits = [
            h for h in hits if h["similarity_score"] >= eff_threshold
        ]

        # 4. For live stream queries, sort/weight with priority on freshest timestamps
        if source_type_filter == "live_stream" or any(h.get("metadata", {}).get("source_type") == "live_stream" for h in filtered_hits):
            def _recency_key(hit):
                meta = hit.get("metadata", {})
                is_stream = meta.get("source_type") == "live_stream"
                ts_str = meta.get("timestamp", "")
                ts_val = 0.0
                if ts_str:
                    try:
                        ts_val = datetime.fromisoformat(ts_str.replace("Z", "+00:00")).timestamp()
                    except Exception:
                        ts_val = float(meta.get("chunk_index", 0))
                return (1 if is_stream else 0, ts_val, hit.get("similarity_score", 0.0))

            if source_type_filter == "live_stream":
                filtered_hits.sort(key=_recency_key, reverse=True)

        filtered_hits = filtered_hits[:top_k]

        citations: List[Citation] = []
        context_blocks: List[str] = []

        for idx, hit in enumerate(filtered_hits, 1):
            meta = hit.get("metadata", {})
            doc_id = meta.get("document_id", "unknown")
            doc_name = meta.get("document_name", "Document")
            page_num = int(meta.get("page_number", 1))
            chunk_idx = int(meta.get("chunk_index", 0))
            score = hit["similarity_score"]
            content = hit.get("content", "").strip()
            ts = meta.get("timestamp")
            phase = meta.get("phase")
            s_type = meta.get("source_type", "document")

            snippet = content[:300] + ("..." if len(content) > 300 else "")
            tokens = max(1, len(content) // 4)

            citation = Citation(
                document_id=doc_id,
                document_name=doc_name,
                page_number=page_num,
                chunk_index=chunk_idx,
                similarity_score=score,
                content_snippet=snippet,
                token_count=tokens,
                timestamp=ts,
                phase=phase,
                source_type=s_type
            )
            citations.append(citation)

            # Block format for LLM context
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

# Singleton
retrieval_engine = RetrievalEngine()

