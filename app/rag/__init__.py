"""Operational Knowledge Base loader and Hybrid RRF + Amendment Auto-Attach retriever."""

from app.rag.loader import (
    DEFAULT_POLICIES_DIR,
    DEFAULT_VECTORS_PATH,
    PolicyChunk,
    compute_corpus_fingerprint,
    load_policy_chunks,
)
from app.rag.retriever import (
    DEFAULT_EMBEDDING_MODEL,
    PolicyRetriever,
    RetrievalResult,
    ScoredChunk,
    get_retriever,
)

__all__ = [
    "DEFAULT_EMBEDDING_MODEL",
    "DEFAULT_POLICIES_DIR",
    "DEFAULT_VECTORS_PATH",
    "PolicyChunk",
    "PolicyRetriever",
    "RetrievalResult",
    "ScoredChunk",
    "compute_corpus_fingerprint",
    "get_retriever",
    "load_policy_chunks",
]
