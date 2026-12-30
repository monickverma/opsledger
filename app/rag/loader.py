"""Markdown policy parser with YAML frontmatter and section-level chunking."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, Field

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_POLICIES_DIR = REPO_ROOT / "kb" / "policies"
DEFAULT_VECTORS_PATH = REPO_ROOT / "kb" / "vectors.npz"

_FRONTMATTER_RE = re.compile(r"\A---\s*\r?\n(.*?)\r?\n---\s*\r?\n(.*)\Z", re.DOTALL)
_SECTION_HEADING_RE = re.compile(r"^##\s+(§\d+(?:\.\d+)?)\s+(.+?)\s*$", re.MULTILINE)
_OVERRIDE_VERBS_RE = re.compile(
    r"\b(supersede[sd]?|superseding|replace[sd]?|replacing|override[sd]?|overriding|"
    r"precedence|waive[sd]?|waiver|instead\s+of)\b",
    re.IGNORECASE,
)


class PolicyChunk(BaseModel):
    """Single section-level operational policy chunk with structured provenance."""

    chunk_id: str
    doc_id: str
    title: str
    section_id: str
    section_title: str = ""
    doc_type: Literal["base", "exception", "addendum"]
    effective_date: str
    effective_until: str | None = None
    supersedes: list[str] = Field(default_factory=list)
    doc_supersedes: list[str] = Field(default_factory=list)
    text: str
    citation_label: str


def _normalize_citation(raw: str) -> str:
    cleaned = re.sub(r"\s+", " ", raw.strip())
    return re.sub(r"§\s+", "§", cleaned)


def _extract_section_supersedes(
    section_text: str,
    doc_supersedes: list[str],
    doc_type: str,
) -> list[str]:
    """Scope document-level `supersedes` entries to sections that actually enact them."""
    if not doc_supersedes:
        return []

    matched: list[str] = []
    has_override_verb = bool(_OVERRIDE_VERBS_RE.search(section_text))
    for target in doc_supersedes:
        if target in section_text and (has_override_verb or doc_type == "addendum"):
            matched.append(target)
    return matched


def parse_policy_file(path: Path) -> list[PolicyChunk]:
    """Parse a single policy markdown file into section-level PolicyChunks."""
    raw = path.read_text(encoding="utf-8")
    fm_match = _FRONTMATTER_RE.match(raw)
    if not fm_match:
        raise ValueError(f"Policy file missing valid YAML frontmatter: {path}")

    frontmatter_raw, body = fm_match.group(1), fm_match.group(2)
    meta = yaml.safe_load(frontmatter_raw) or {}

    doc_id = str(meta["doc_id"]).strip()
    title = str(meta["title"]).strip()
    doc_type = str(meta["doc_type"]).strip()
    if doc_type not in ("base", "exception", "addendum"):
        raise ValueError(f"Invalid doc_type {doc_type!r} in {path}")
    effective_date = str(meta["effective_date"]).strip()
    raw_until = meta.get("effective_until")
    effective_until = str(raw_until).strip() if raw_until is not None and str(raw_until).strip() else None
    doc_supersedes = [_normalize_citation(str(s)) for s in (meta.get("supersedes") or [])]

    matches = list(_SECTION_HEADING_RE.finditer(body))
    if not matches:
        raise ValueError(f"Policy file has no '## §X.Y Title' sections: {path}")

    chunks: list[PolicyChunk] = []
    assigned_targets: set[str] = set()

    for idx, match in enumerate(matches):
        section_id = _normalize_citation(match.group(1))
        section_title = match.group(2).strip()
        start = match.start()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(body)
        section_text = body[start:end].strip()

        sec_supersedes = _extract_section_supersedes(section_text, doc_supersedes, doc_type)
        assigned_targets.update(sec_supersedes)

        citation_label = f"{doc_id} {section_id}"
        chunks.append(
            PolicyChunk(
                chunk_id=f"{doc_id}::{section_id}",
                doc_id=doc_id,
                title=title,
                section_id=section_id,
                section_title=section_title,
                doc_type=doc_type,  # type: ignore[arg-type]
                effective_date=effective_date,
                effective_until=effective_until,
                supersedes=sec_supersedes,
                doc_supersedes=doc_supersedes,
                text=section_text,
                citation_label=citation_label,
            )
        )

    # Guarantee that every frontmatter `supersedes` target on an addendum is bound to at least one chunk.
    if doc_type == "addendum" and doc_supersedes:
        unassigned = [t for t in doc_supersedes if t not in assigned_targets]
        if unassigned and chunks:
            chunks[0].supersedes = list(dict.fromkeys([*chunks[0].supersedes, *unassigned]))

    return chunks


def load_policy_chunks(policies_dir: Path | str | None = None) -> list[PolicyChunk]:
    """Load and parse all operational policy markdown files in deterministic sorted order."""
    directory = Path(policies_dir) if policies_dir is not None else DEFAULT_POLICIES_DIR
    if not directory.exists():
        raise FileNotFoundError(f"Policies directory does not exist: {directory}")

    md_files = sorted(p for p in directory.glob("*.md") if p.is_file())
    if not md_files:
        raise FileNotFoundError(f"No policy markdown files found in: {directory}")

    all_chunks: list[PolicyChunk] = []
    for path in md_files:
        all_chunks.extend(parse_policy_file(path))
    return all_chunks


def compute_corpus_fingerprint(model_name: str, chunks: list[PolicyChunk]) -> str:
    """Compute a deterministic SHA-256 fingerprint over model name and all policy chunks."""
    hasher = hashlib.sha256()
    hasher.update(model_name.encode("utf-8"))
    hasher.update(b"\x00")
    for chunk in chunks:
        hasher.update(chunk.chunk_id.encode("utf-8"))
        hasher.update(b"\x1f")
        hasher.update(chunk.effective_date.encode("utf-8"))
        hasher.update(b"\x1f")
        hasher.update((chunk.effective_until or "").encode("utf-8"))
        hasher.update(b"\x1f")
        hasher.update(",".join(chunk.supersedes).encode("utf-8"))
        hasher.update(b"\x1f")
        hasher.update(chunk.text.encode("utf-8"))
        hasher.update(b"\x00")
    return hasher.hexdigest()
