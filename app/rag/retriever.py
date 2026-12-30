"""Hybrid BM25 + FastEmbed ONNX Dense RRF Retriever with Deterministic Amendment Auto-Attach."""

from __future__ import annotations

import argparse
import hashlib
import logging
import re
import threading
import time
from pathlib import Path
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, Field
from rank_bm25 import BM25Okapi

from app.rag.loader import (
    DEFAULT_POLICIES_DIR,
    DEFAULT_VECTORS_PATH,
    PolicyChunk,
    compute_corpus_fingerprint,
    load_policy_chunks,
)

logger = logging.getLogger(__name__)

DEFAULT_EMBEDDING_MODEL = "BAAI/bge-small-en-v1.5"
DEFAULT_AS_OF_DATE = "2026-12-30"
RRF_K = 60

_STOPWORDS = frozenset(
    {
        "a",
        "about",
        "an",
        "and",
        "any",
        "are",
        "as",
        "at",
        "be",
        "been",
        "being",
        "by",
        "can",
        "could",
        "do",
        "does",
        "for",
        "from",
        "get",
        "had",
        "has",
        "have",
        "how",
        "i",
        "if",
        "in",
        "into",
        "is",
        "it",
        "its",
        "may",
        "me",
        "my",
        "of",
        "on",
        "or",
        "our",
        "out",
        "please",
        "should",
        "so",
        "that",
        "the",
        "their",
        "them",
        "there",
        "these",
        "they",
        "this",
        "to",
        "us",
        "was",
        "we",
        "were",
        "what",
        "when",
        "where",
        "which",
        "who",
        "why",
        "will",
        "with",
        "would",
        "you",
        "your",
    }
)

# High-frequency generic words that appear across nearly all support queries
# and should not by themselves prevent out-of-domain abstention.
_GENERIC_SUPPORT_TOKENS = frozenset(
    {
        "policy",
        "policies",
        "refund",
        "refunds",
        "refunded",
        "return",
        "returns",
        "returned",
        "order",
        "orders",
        "item",
        "items",
        "customer",
        "customers",
        "purchase",
        "purchased",
        "buy",
        "bought",
        "product",
        "products",
        "rule",
        "rules",
        "eligible",
        "eligibility",
        "fee",
        "fees",
        "offer",
        "accept",
        "allow",
        "allowed",
        "support",
        "company",
        "opsledger",
        "account",
        "accounts",
        "work",
        "works",
        "handle",
        "handled",
        "apply",
        "applies",
        "applied",
        "paid",
        "pay",
        "payment",
        "receive",
        "received",
        "send",
        "sent",
        "back",
        "money",
        "cash",
        "use",
        "using",
        "happens",
        "happen",
    }
)

_TOKEN_RE = re.compile(r"[a-z0-9]+(?:_[a-z0-9]+)*|§\d+(?:\.\d+)?")
_ORD_ID_RE = re.compile(r"\bORD-[A-Z0-9-]+\b", re.IGNORECASE)


def tokenize(text: str, *, remove_stopwords: bool = True) -> list[str]:
    """Tokenize text for BM25 and lexical title overlap, expanding underscored tokens."""
    cleaned = _ORD_ID_RE.sub(" ", text)
    raw_tokens = _TOKEN_RE.findall(cleaned.lower())
    tokens: list[str] = []
    for tok in raw_tokens:
        if remove_stopwords and tok in _STOPWORDS:
            continue
        tokens.append(tok)
        if "_" in tok:
            for part in tok.split("_"):
                if part and (not remove_stopwords or part not in _STOPWORDS):
                    tokens.append(part)
    return tokens


def _light_stem(token: str) -> str:
    """Minimal deterministic suffix stemmer for corpus vocabulary coverage checks."""
    if len(token) <= 4:
        return token
    for suffix in ("ings", "ing", "ies", "ied", "ers", "ed", "es", "s"):
        if token.endswith(suffix) and len(token) - len(suffix) >= 3:
            if suffix == "ies":
                return token[:-3] + "y"
            return token[: -len(suffix)]
    return token


def _l2_normalize(mat: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(mat, axis=-1, keepdims=True)
    norms = np.where(norms == 0, 1.0, norms)
    return (mat / norms).astype(np.float32)


def _fallback_hash_embed(texts: list[str], dim: int = 384) -> np.ndarray:
    """Deterministic local n-gram hashing fallback used ONLY if FastEmbed fails offline."""
    vectors = np.zeros((len(texts), dim), dtype=np.float32)
    for row_idx, text in enumerate(texts):
        tokens = tokenize(text, remove_stopwords=True)
        for tok in tokens:
            stem = _light_stem(tok)
            for feature in (tok, stem):
                digest = hashlib.blake2b(feature.encode("utf-8"), digest_size=8).digest()
                idx = int.from_bytes(digest[:4], "little") % dim
                sign = 1.0 if (digest[4] & 1) == 0 else -1.0
                vectors[row_idx, idx] += sign
    return _l2_normalize(vectors)


class ScoredChunk(BaseModel):
    """Retrieved policy chunk with multi-stage scoring and amendment metadata."""

    chunk: PolicyChunk
    bm25_score: float = 0.0
    dense_score: float = 0.0
    rrf_score: float = 0.0
    final_score: float = 0.0
    attached_via_supersedes: bool = False
    superseded_by: list[str] = Field(default_factory=list)


class RetrievalResult(BaseModel):
    """Full output of PolicyRetriever.search()."""

    query: str
    mode: Literal["hybrid", "bm25"]
    chunks: list[ScoredChunk]
    abstain_recommended: bool
    abstain_reason: str | None = None
    top_score: float
    top_dense_score: float = 0.0
    top_bm25_score: float = 0.0
    embedding_backend: str = "fastembed"
    latency_ms: float


class PolicyRetriever:
    """Hybrid BM25 + FastEmbed ONNX RRF retriever with Amendment Auto-Attachment."""

    # Calibrated thresholds (verified empirically against BAAI/bge-small-en-v1.5 + official query prefix)
    DENSE_HARD_ABSTAIN_FLOOR = 0.65
    DENSE_LOW_COVERAGE_ABSTAIN_FLOOR = 0.72
    BM25_ABSTAIN_FLOOR = 1.8
    BGE_QUERY_PREFIX = "Represent this sentence for searching relevant passages: "

    def __init__(
        self,
        policies_dir: Path | str | None = None,
        vectors_path: Path | str | None = None,
        model_name: str = DEFAULT_EMBEDDING_MODEL,
        as_of_date: str = DEFAULT_AS_OF_DATE,
        force_rebuild: bool = False,
    ) -> None:
        self.policies_dir = Path(policies_dir) if policies_dir else DEFAULT_POLICIES_DIR
        self.vectors_path = Path(vectors_path) if vectors_path else DEFAULT_VECTORS_PATH
        self.model_name = model_name
        self.as_of_date = as_of_date

        self.chunks: list[PolicyChunk] = load_policy_chunks(self.policies_dir)
        self.fingerprint: str = compute_corpus_fingerprint(self.model_name, self.chunks)
        self._chunk_by_label: dict[str, PolicyChunk] = {
            c.citation_label: c for c in self.chunks
        }
        self._idx_by_label: dict[str, int] = {
            c.citation_label: idx for idx, c in enumerate(self.chunks)
        }

        # Map base citation_label -> list of active addendum chunks superseding it
        self._active_addendum_supersedes: dict[str, list[int]] = {}
        self._exception_supersedes: dict[str, list[int]] = {}
        for idx, chunk in enumerate(self.chunks):
            if chunk.effective_date > self.as_of_date:
                continue
            for target in chunk.supersedes:
                if chunk.doc_type == "addendum":
                    self._active_addendum_supersedes.setdefault(target, []).append(idx)
                elif chunk.doc_type == "exception":
                    self._exception_supersedes.setdefault(target, []).append(idx)

        # Build BM25 index + corpus vocabulary for OOD specificity check
        self._tokenized_corpus: list[list[str]] = []
        self._title_tokens: list[set[str]] = []
        self._corpus_stems: set[str] = set()
        for chunk in self.chunks:
            doc_text = f"{chunk.title} {chunk.section_title} {chunk.text}"
            toks = tokenize(doc_text, remove_stopwords=True)
            self._tokenized_corpus.append(toks)
            self._corpus_stems.update(_light_stem(t) for t in toks)
            title_toks = set(
                tokenize(f"{chunk.doc_id} {chunk.title} {chunk.section_title}", remove_stopwords=True)
            )
            self._title_tokens.append(title_toks)

        self._bm25 = BM25Okapi(self._tokenized_corpus)

        self._embedder: Any = None
        self._embedder_lock = threading.Lock()
        self.embedding_backend: str = "fastembed"
        self.vectors: np.ndarray = self._load_or_build_vectors(force_rebuild=force_rebuild)

    def _is_chunk_valid_as_of(self, chunk: PolicyChunk, as_of_date: str) -> bool:
        """SQL:2011 Bitemporal VALID_TIME check (`effective_date <= as_of_date <= effective_until`)."""
        if chunk.effective_date > as_of_date:
            return False
        if chunk.effective_until is not None and as_of_date > chunk.effective_until:
            return False
        return True

    def _active_supersedes_maps(
        self, as_of_date: str
    ) -> tuple[dict[str, list[int]], dict[str, list[int]]]:
        """Compute active addendum and exception `supersedes` maps for a specific valid_time date."""
        active_addenda: dict[str, list[int]] = {}
        active_exceptions: dict[str, list[int]] = {}
        for idx, chunk in enumerate(self.chunks):
            if not self._is_chunk_valid_as_of(chunk, as_of_date):
                continue
            for target in chunk.supersedes:
                if chunk.doc_type == "addendum":
                    active_addenda.setdefault(target, []).append(idx)
                elif chunk.doc_type == "exception":
                    active_exceptions.setdefault(target, []).append(idx)
        return active_addenda, active_exceptions
    def _get_embedder(self) -> Any:
        if self._embedder is not None:
            return self._embedder
        with self._embedder_lock:
            if self._embedder is None:
                from fastembed import TextEmbedding

                self._embedder = TextEmbedding(model_name=self.model_name)
        return self._embedder

    def _encode_passages(self, texts: list[str]) -> tuple[np.ndarray, str]:
        try:
            embedder = self._get_embedder()
            if hasattr(embedder, "passage_embed"):
                raw_vecs = list(embedder.passage_embed(texts))
            else:
                raw_vecs = list(embedder.embed(texts))
            arr = _l2_normalize(np.asarray(raw_vecs, dtype=np.float32))
            return arr, "fastembed"
        except Exception as exc:
            logger.warning(
                "FastEmbed unavailable (%s); falling back to deterministic hash embeddings.",
                exc,
            )
            return _fallback_hash_embed(texts), "fallback_hash"

    def _encode_query(self, query: str) -> np.ndarray:
        if self.embedding_backend == "fastembed":
            try:
                embedder = self._get_embedder()
                cleaned_q = _ORD_ID_RE.sub("order", query).strip()
                if "bge" in self.model_name.lower():
                    cleaned_q = f"{self.BGE_QUERY_PREFIX}{cleaned_q}"
                vec = next(iter(embedder.embed([cleaned_q])))
                return _l2_normalize(np.asarray(vec, dtype=np.float32).reshape(1, -1))[0]
            except Exception as exc:
                logger.warning("FastEmbed query embed failed (%s); using hash fallback.", exc)
                self.embedding_backend = "fallback_hash"
        return _fallback_hash_embed([query], dim=self.vectors.shape[1])[0]

    def _load_or_build_vectors(self, *, force_rebuild: bool = False) -> np.ndarray:
        if not force_rebuild and self.vectors_path.exists():
            try:
                with np.load(self.vectors_path, allow_pickle=False) as data:
                    cached_fp = str(data["fingerprint"][0])
                    cached_ids = [str(x) for x in data["chunk_ids"].tolist()]
                    cached_backend = str(data["backend"][0]) if "backend" in data else "fastembed"
                    cached_fmt = str(data["passage_fmt"][0]) if "passage_fmt" in data else "v1"
                    expected_ids = [c.chunk_id for c in self.chunks]
                    if (
                        cached_fp == self.fingerprint
                        and cached_ids == expected_ids
                        and cached_fmt == "v2_bge"
                    ):
                        self.embedding_backend = cached_backend
                        return np.asarray(data["vectors"], dtype=np.float32)
            except Exception as exc:
                logger.warning("Rebuilding stale/unreadable vector cache (%s)", exc)

        passages = [
            f"{c.title} - {c.section_title}: {c.text}" for c in self.chunks
        ]
        vecs, backend = self._encode_passages(passages)
        self.embedding_backend = backend

        self.vectors_path.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(
            self.vectors_path,
            vectors=vecs,
            chunk_ids=np.asarray([c.chunk_id for c in self.chunks]),
            fingerprint=np.asarray([self.fingerprint]),
            model_name=np.asarray([self.model_name]),
            backend=np.asarray([backend]),
            passage_fmt=np.asarray(["v2_bge"]),
        )
        return vecs

    def _query_specificity_coverage(self, query_tokens: list[str]) -> tuple[float, int, int]:
        """Compute fraction of specific (non-generic) query terms covered by the KB vocabulary."""
        specific = [
            t
            for t in query_tokens
            if t not in _GENERIC_SUPPORT_TOKENS and not t.isdigit() and len(t) >= 2
        ]
        if not specific:
            return 1.0, 0, 0
        matched = sum(1 for t in specific if _light_stem(t) in self._corpus_stems)
        return matched / len(specific), matched, len(specific)

    def _evaluate_abstention(
        self,
        *,
        mode: Literal["hybrid", "bm25"],
        query: str,
        query_tokens: list[str],
        top_dense: float,
        top_bm25: float,
    ) -> tuple[bool, str | None]:
        has_order_id = bool(_ORD_ID_RE.search(query))
        if not query_tokens:
            if has_order_id:
                return False, None
            return True, "Empty or non-lexical query."

        spec_cov, spec_matched, spec_total = self._query_specificity_coverage(query_tokens)

        if mode == "bm25":
            if top_bm25 < self.BM25_ABSTAIN_FLOOR:
                if has_order_id and (spec_total < 2 or spec_cov >= 0.5):
                    return False, None
                return True, f"BM25 top score {top_bm25:.2f} below floor {self.BM25_ABSTAIN_FLOOR:.2f}."
            if spec_total >= 2 and spec_cov == 0.0:
                return True, "Zero domain-specific query terms matched the policy corpus."
            return False, None

        # Hybrid mode abstention gate
        if self.embedding_backend == "fallback_hash":
            if top_dense < 0.12 and top_bm25 < self.BM25_ABSTAIN_FLOOR and not has_order_id:
                return True, "Low lexical and hash similarity."
            if spec_total >= 2 and spec_cov == 0.0 and top_dense < 0.25:
                return True, "Query concepts are outside the operational policy corpus."
            return False, None

        # Short conversational follow-ups with explicit order IDs (e.g. "What about ORD-1002?")
        # should proceed to order lookup unless the query contains unmapped OOD concepts.
        if has_order_id and (spec_total < 2 or spec_cov >= 0.5) and top_dense >= 0.55:
            return False, None

        # High-coverage short in-domain paraphrases (e.g., "What happens if my package arrives broken?",
        # where <=1 synonym like "broken" isn't verbatim in the KB) should NOT falsely abstain.
        unmatched_specific = spec_total - spec_matched
        if (
            spec_total >= 1
            and unmatched_specific <= 1
            and spec_cov >= 0.60
            and top_bm25 >= 2.0
            and top_dense >= 0.58
        ):
            return False, None

        if top_dense < self.DENSE_HARD_ABSTAIN_FLOOR:
            return (
                True,
                f"Top dense similarity {top_dense:.3f} below calibrated floor {self.DENSE_HARD_ABSTAIN_FLOOR:.2f}.",
            )

        # Domain-adjacent OOD guard: query shares generic words like 'refund'/'return'/'paid'
        # while its specific concepts (e.g., bitcoin, solana, web3, wallet, price match)
        # do not exist in the 10-doc KB and semantic similarity isn't strongly decisive.
        if spec_total >= 2 and spec_cov < 0.40 and top_dense < self.DENSE_LOW_COVERAGE_ABSTAIN_FLOOR:
            return (
                True,
                f"Low domain-specific term coverage ({spec_matched}/{spec_total}) and dense score {top_dense:.3f} < {self.DENSE_LOW_COVERAGE_ABSTAIN_FLOOR:.2f}.",
            )
        return False, None

    def search(
        self,
        query: str,
        mode: Literal["hybrid", "bm25"] = "hybrid",
        top_k: int = 5,
        as_of_date: str | None = None,
    ) -> RetrievalResult:
        """Retrieve ranked policy chunks with Bitemporal VALID_TIME filtering + Amendment Auto-Attach."""
        t0 = time.perf_counter()
        if top_k < 1:
            raise ValueError("top_k must be >= 1")

        effective_as_of = as_of_date or self.as_of_date
        active_addendum_supersedes, exception_supersedes = self._active_supersedes_maps(effective_as_of)

        n_chunks = len(self.chunks)
        query_tokens = tokenize(query, remove_stopwords=True)
        query_token_set = set(query_tokens)

        bm25_scores = (
            np.asarray(self._bm25.get_scores(query_tokens), dtype=np.float64)
            if query_tokens
            else np.zeros(n_chunks, dtype=np.float64)
        )
        top_bm25 = float(np.max(bm25_scores)) if n_chunks else 0.0

        if mode == "bm25":
            order = np.argsort(-bm25_scores, kind="stable")[:top_k]
            scored_chunks = [
                ScoredChunk(
                    chunk=self.chunks[int(idx)],
                    bm25_score=round(float(bm25_scores[int(idx)]), 4),
                    dense_score=0.0,
                    rrf_score=0.0,
                    final_score=round(float(bm25_scores[int(idx)]), 4),
                )
                for idx in order
                if bm25_scores[int(idx)] > 0.0
            ]
            # If zero BM25 overlap across corpus, return top-1 diagnostic chunk with abstain=True
            if not scored_chunks and n_chunks:
                scored_chunks = [
                    ScoredChunk(
                        chunk=self.chunks[int(order[0])],
                        bm25_score=0.0,
                        dense_score=0.0,
                        rrf_score=0.0,
                        final_score=0.0,
                    )
                ]

            abstain, reason = self._evaluate_abstention(
                mode="bm25",
                query=query,
                query_tokens=query_tokens,
                top_dense=0.0,
                top_bm25=top_bm25,
            )
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return RetrievalResult(
                query=query,
                mode="bm25",
                chunks=scored_chunks,
                abstain_recommended=abstain,
                abstain_reason=reason,
                top_score=round(top_bm25, 4),
                top_dense_score=0.0,
                top_bm25_score=round(top_bm25, 4),
                embedding_backend=self.embedding_backend,
                latency_ms=round(elapsed_ms, 2),
            )

        # Hybrid mode: BM25 + Dense ONNX Cosine -> RRF + Title Boost + Amendment Auto-Attach
        query_vec = self._encode_query(query)
        dense_scores = (self.vectors @ query_vec).astype(np.float64)
        top_dense = float(np.max(dense_scores)) if n_chunks else 0.0

        # 1-indexed ranks (only give BM25 rank credit when bm25_score > 0)
        bm25_order = np.argsort(-bm25_scores, kind="stable")
        bm25_ranks: dict[int, int] = {}
        rank_counter = 1
        for idx in bm25_order:
            i = int(idx)
            if bm25_scores[i] > 0.0:
                bm25_ranks[i] = rank_counter
                rank_counter += 1

        dense_order = np.argsort(-dense_scores, kind="stable")
        dense_ranks = {int(idx): rank for rank, idx in enumerate(dense_order, start=1)}

        rrf_scores = np.zeros(n_chunks, dtype=np.float64)
        final_scores = np.zeros(n_chunks, dtype=np.float64)
        max_bm25_norm = top_bm25 if top_bm25 > 0.0 else 1.0

        for i in range(n_chunks):
            rrf = 1.0 / (RRF_K + dense_ranks[i])
            if i in bm25_ranks:
                rrf += 1.0 / (RRF_K + bm25_ranks[i])
            rrf_scores[i] = rrf

            # Section-title lexical rerank boost calibrated to RRF k=60 scale (~2-3 ranks max)
            title_overlap = 0.0
            if query_token_set and self._title_tokens[i]:
                matched_title = len(query_token_set & self._title_tokens[i])
                title_overlap = matched_title / max(1, min(len(query_token_set), 4))
            title_boost = 0.0008 * title_overlap

            # Preserve continuous semantic & lexical score margins so strong dense leads aren't flattened
            dense_margin = 0.020 * max(0.0, float(dense_scores[i]))
            bm25_margin = 0.0015 * (float(bm25_scores[i]) / max_bm25_norm) if bm25_scores[i] > 0.0 else 0.0
            final_scores[i] = rrf + dense_margin + bm25_margin + title_boost

        # Precedence tie-breaker: when both a base clause and an active superseding
        # addendum/exception appear in the top candidates for `effective_as_of`, favor the override.
        pre_top_indices = set(int(i) for i in np.argsort(-final_scores, kind="stable")[: max(top_k, 5)])
        pre_top_labels = {self.chunks[i].citation_label for i in pre_top_indices}
        for i in pre_top_indices:
            chunk = self.chunks[i]
            if chunk.doc_type in ("addendum", "exception") and self._is_chunk_valid_as_of(chunk, effective_as_of):
                if any(target in pre_top_labels for target in chunk.supersedes):
                    final_scores[i] += 0.0006

        # Penalize out-of-window expired/future addenda when searching with an explicit historical/future date
        for i in range(n_chunks):
            chunk = self.chunks[i]
            if chunk.doc_type == "addendum" and not self._is_chunk_valid_as_of(chunk, effective_as_of):
                final_scores[i] -= 0.015

        abstain, reason = self._evaluate_abstention(
            mode="hybrid",
            query=query,
            query_tokens=query_tokens,
            top_dense=top_dense,
            top_bm25=top_bm25,
        )

        ranked_indices = [int(i) for i in np.argsort(-final_scores, kind="stable")]
        selected_indices: list[int] = ranked_indices[:top_k]
        attached_flags: set[int] = set()

        # Deterministic Bidirectional Amendment Auto-Attachment (strictly scoped to `effective_as_of`):
        if not abstain and top_k >= 2:
            expanded: list[int] = []
            seen: set[int] = set()
            for idx in selected_indices:
                if idx not in seen:
                    expanded.append(idx)
                    seen.add(idx)
                chunk = self.chunks[idx]
                label = chunk.citation_label
                # Base -> active addendum
                for add_idx in active_addendum_supersedes.get(label, []):
                    if add_idx not in seen:
                        expanded.append(add_idx)
                        seen.add(add_idx)
                        attached_flags.add(add_idx)
                # Active addendum -> superseded base clause
                if chunk.doc_type == "addendum" and self._is_chunk_valid_as_of(chunk, effective_as_of):
                    for target_label in chunk.supersedes:
                        base_idx = self._idx_by_label.get(target_label)
                        if base_idx is not None and base_idx not in seen:
                            expanded.append(base_idx)
                            seen.add(base_idx)
                            attached_flags.add(base_idx)
            selected_indices = expanded[:top_k]

        selected_labels = {self.chunks[idx].citation_label for idx in selected_indices}

        scored_chunks: list[ScoredChunk] = []
        for idx in selected_indices:
            chunk = self.chunks[idx]
            superseded_by: list[str] = []
            for add_idx in active_addendum_supersedes.get(chunk.citation_label, []):
                superseded_by.append(self.chunks[add_idx].citation_label)
            for exc_idx in exception_supersedes.get(chunk.citation_label, []):
                exc_label = self.chunks[exc_idx].citation_label
                if exc_label in selected_labels and exc_label not in superseded_by:
                    superseded_by.append(exc_label)

            f_score = float(final_scores[idx])
            if idx in attached_flags:
                # Preserve interpretability while showing attachment elevation
                parent_scores = [
                    float(final_scores[self._idx_by_label[t]])
                    for t in chunk.supersedes
                    if t in self._idx_by_label
                ]
                if parent_scores:
                    f_score = max(f_score, max(parent_scores) - 0.0001)

            scored_chunks.append(
                ScoredChunk(
                    chunk=chunk,
                    bm25_score=round(float(bm25_scores[idx]), 4),
                    dense_score=round(float(dense_scores[idx]), 4),
                    rrf_score=round(float(rrf_scores[idx]), 5),
                    final_score=round(f_score, 5),
                    attached_via_supersedes=(idx in attached_flags),
                    superseded_by=superseded_by,
                )
            )

        top_score = scored_chunks[0].final_score if scored_chunks else 0.0
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return RetrievalResult(
            query=query,
            mode="hybrid",
            chunks=scored_chunks,
            abstain_recommended=abstain,
            abstain_reason=reason,
            top_score=round(float(top_score), 5),
            top_dense_score=round(top_dense, 4),
            top_bm25_score=round(top_bm25, 4),
            embedding_backend=self.embedding_backend,
            latency_ms=round(elapsed_ms, 2),
        )


_SINGLETON_LOCK = threading.Lock()
_SINGLETON_RETRIEVER: PolicyRetriever | None = None


def get_retriever(*, force_rebuild: bool = False) -> PolicyRetriever:
    """Return a cached process-wide PolicyRetriever singleton."""
    global _SINGLETON_RETRIEVER
    if _SINGLETON_RETRIEVER is not None and not force_rebuild:
        return _SINGLETON_RETRIEVER
    with _SINGLETON_LOCK:
        if _SINGLETON_RETRIEVER is None or force_rebuild:
            _SINGLETON_RETRIEVER = PolicyRetriever(force_rebuild=force_rebuild)
    return _SINGLETON_RETRIEVER


def _main() -> None:
    parser = argparse.ArgumentParser(description="Build or query the OpsLedger policy vector index.")
    parser.add_argument("--build-index", action="store_true", help="Force rebuild of kb/vectors.npz")
    parser.add_argument("--query", type=str, default=None, help="Run a sample retrieval query")
    parser.add_argument("--mode", choices=["hybrid", "bm25"], default="hybrid")
    parser.add_argument("--top-k", type=int, default=5)
    args = parser.parse_args()

    t0 = time.perf_counter()
    retriever = PolicyRetriever(force_rebuild=args.build_index)
    init_ms = (time.perf_counter() - t0) * 1000.0
    print(
        f"Loaded {len(retriever.chunks)} policy chunks | backend={retriever.embedding_backend} | "
        f"shape={retriever.vectors.shape} | fingerprint={retriever.fingerprint[:12]} | init={init_ms:.1f}ms"
    )
    if args.query:
        res = retriever.search(args.query, mode=args.mode, top_k=args.top_k)
        print(
            f"Query: {res.query!r} | mode={res.mode} | abstain={res.abstain_recommended} "
            f"({res.abstain_reason}) | top_dense={res.top_dense_score} | top_bm25={res.top_bm25_score} | "
            f"latency={res.latency_ms}ms"
        )
        for rank, item in enumerate(res.chunks, start=1):
            flags = []
            if item.attached_via_supersedes:
                flags.append("AUTO_ATTACHED")
            if item.superseded_by:
                flags.append(f"SUPERSEDED_BY={item.superseded_by}")
            flag_str = f" [{' | '.join(flags)}]" if flags else ""
            print(
                f"  #{rank} {item.chunk.citation_label} ({item.chunk.section_title}) "
                f"bm25={item.bm25_score} dense={item.dense_score} rrf={item.rrf_score} "
                f"final={item.final_score}{flag_str}"
            )


if __name__ == "__main__":
    _main()
