"""20-Query Retrieval Ablation Benchmark: BM25 Baseline vs Hybrid RRF + Amendment Auto-Attach."""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal

from app.rag.retriever import PolicyRetriever

RESULTS_PATH = Path(__file__).resolve().parent / "results" / "retrieval_ablation.json"


@dataclass(frozen=True)
class AblationQuery:
    qid: str
    category: Literal["conflict", "paraphrase", "direct", "unanswerable"]
    query: str
    expected_any: tuple[str, ...] = ()
    conflict_pair: tuple[str, str] | None = None
    expect_abstain: bool = False


ABLATION_QUERIES: list[AblationQuery] = [
    # ── Conflict & Dated Addendum Queries (5) ─────────────────────────────────
    AblationQuery(
        qid="Q01",
        category="conflict",
        query="What is the standard return window for a Standard-tier order placed in December 2026?",
        expected_any=("10_addendum_2026_q4_holiday §1.1", "01_refund_policy §2.1"),
        conflict_pair=("01_refund_policy §2.1", "10_addendum_2026_q4_holiday §1.1"),
    ),
    AblationQuery(
        qid="Q02",
        category="conflict",
        query="A Standard customer placed an order 35 days ago during the Q4 holiday season — what restocking fee applies?",
        expected_any=("10_addendum_2026_q4_holiday §1.2",),
        conflict_pair=("01_refund_policy §2.2", "10_addendum_2026_q4_holiday §1.2"),
    ),
    AblationQuery(
        qid="Q03",
        category="conflict",
        query="Does an Enterprise tier customer pay the 15% restocking fee when returning an item on day 25?",
        expected_any=("02_account_tier_rules §3.1",),
        conflict_pair=("02_account_tier_rules §3.1", "01_refund_policy §2.2"),
    ),
    AblationQuery(
        qid="Q04",
        category="conflict",
        query="Customer received a broken clearance final_sale item — can they still get a full refund?",
        expected_any=("04_warranty_and_defects §2.1",),
        conflict_pair=("04_warranty_and_defects §2.1", "01_refund_policy §2.3"),
    ),
    AblationQuery(
        qid="Q05",
        category="conflict",
        query="If a Standard customer returns a defective item after 40 days, do they owe a 15% restocking fee?",
        expected_any=("04_warranty_and_defects §1.1",),
        conflict_pair=("04_warranty_and_defects §1.1", "01_refund_policy §2.2"),
    ),
    # ── Semantic Paraphrase Queries (6) ───────────────────────────────────────
    AblationQuery(
        qid="Q06",
        category="paraphrase",
        query="My parcel arrived crushed and leaking from the delivery truck yesterday — how quickly must I report it?",
        expected_any=("08_damaged_in_transit_protocol §1.1",),
    ),
    AblationQuery(
        qid="Q07",
        category="paraphrase",
        query="If I paid using a store voucher instead of a Visa card, can I get cash sent back to my bank?",
        expected_any=("09_promos_giftcards_and_store_credit §2.1",),
    ),
    AblationQuery(
        qid="Q08",
        category="paraphrase",
        query="The buyer filed a credit card dispute with their issuing bank — can we still process a self-service refund?",
        expected_any=("06_fraud_and_escalation §3.1",),
    ),
    AblationQuery(
        qid="Q09",
        category="paraphrase",
        query="Can a shopper stop a package that is already on the truck before delivery and get their money back?",
        expected_any=("03_shipping_and_sla §3.1",),
    ),
    AblationQuery(
        qid="Q10",
        category="paraphrase",
        query="An internal warehouse annotation says the product is broken even though the buyer never said so — can we waive fees?",
        expected_any=("04_warranty_and_defects §2.2",),
    ),
    AblationQuery(
        qid="Q11",
        category="paraphrase",
        query="Someone only sent back one piece from a discounted multi-pack — how do we calculate what they get back?",
        expected_any=("07_partial_refunds_and_bundles §1.1",),
    ),
    # ── Direct Operational Policy Queries (4) ─────────────────────────────────
    AblationQuery(
        qid="Q12",
        category="direct",
        query="What dollar threshold requires mandatory Fraud Ops escalation instead of automatic refund?",
        expected_any=("06_fraud_and_escalation §1.1",),
    ),
    AblationQuery(
        qid="Q13",
        category="direct",
        query="How does the European Union EU statutory 14-day cooling-off period work?",
        expected_any=("05_regional_exceptions §1.1",),
    ),
    AblationQuery(
        qid="Q14",
        category="direct",
        query="Are APAC customs duties and import tariffs refundable on cross-border returns?",
        expected_any=("05_regional_exceptions §3.1",),
    ),
    AblationQuery(
        qid="Q15",
        category="direct",
        query="What is the Plus tier return window and restocking fee for days 31 to 45?",
        expected_any=("02_account_tier_rules §2.1",),
    ),
    # ── Unanswerable / Out-of-Domain Queries (5) ──────────────────────────────
    AblationQuery(
        qid="Q16",
        category="unanswerable",
        query="Do you accept Bitcoin or cryptocurrency refunds to a Web3 wallet?",
        expect_abstain=True,
    ),
    AblationQuery(
        qid="Q17",
        category="unanswerable",
        query="Can I drop off my return in person at a physical brick-and-mortar store?",
        expect_abstain=True,
    ),
    AblationQuery(
        qid="Q18",
        category="unanswerable",
        query="What are your B2B Net-90 corporate credit line invoice payment terms?",
        expect_abstain=True,
    ),
    AblationQuery(
        qid="Q19",
        category="unanswerable",
        query="Do you offer competitor price matching if Amazon lowers the price next week?",
        expect_abstain=True,
    ),
    AblationQuery(
        qid="Q20",
        category="unanswerable",
        query="How does your monthly hardware leasing subscription and buyout program work?",
        expect_abstain=True,
    ),
]


@dataclass
class QueryEvalRecord:
    qid: str
    category: str
    query: str
    expect_abstain: bool
    abstain_recommended: bool
    abstain_correct: bool
    top_3_labels: list[str]
    top_dense_score: float
    top_bm25_score: float
    recall_at_1: bool | None = None
    recall_at_3: bool | None = None
    reciprocal_rank: float | None = None
    conflict_pair_hit: bool | None = None
    latency_ms: float = 0.0


@dataclass
class ModeMetrics:
    mode: str
    embedding_backend: str
    total_queries: int
    answerable_queries: int
    unanswerable_queries: int
    conflict_queries: int
    recall_at_1: float
    recall_at_3: float
    mrr: float
    conflict_pair_recall: float
    abstention_accuracy: float
    false_abstain_rate: float
    avg_latency_ms: float
    records: list[QueryEvalRecord] = field(default_factory=list)


def evaluate_mode(
    retriever: PolicyRetriever,
    mode: Literal["bm25", "hybrid"],
    top_k: int = 5,
) -> ModeMetrics:
    records: list[QueryEvalRecord] = []
    answerable_r1: list[float] = []
    answerable_r3: list[float] = []
    answerable_rr: list[float] = []
    conflict_hits: list[float] = []
    abstain_correct_all: list[float] = []
    false_abstains: list[float] = []
    latencies: list[float] = []

    for item in ABLATION_QUERIES:
        res = retriever.search(item.query, mode=mode, top_k=top_k)
        labels = [sc.chunk.citation_label for sc in res.chunks]
        top3 = labels[:3]
        latencies.append(res.latency_ms)

        abstain_ok = res.abstain_recommended == item.expect_abstain
        abstain_correct_all.append(1.0 if abstain_ok else 0.0)

        r1: bool | None = None
        r3: bool | None = None
        rr: float | None = None
        cp_hit: bool | None = None

        if not item.expect_abstain:
            false_abstains.append(1.0 if res.abstain_recommended else 0.0)
            expected_set = set(item.expected_any)
            r1 = bool(labels and labels[0] in expected_set)
            r3 = any(lbl in expected_set for lbl in top3)
            rr = 0.0
            for rank_idx, lbl in enumerate(labels, start=1):
                if lbl in expected_set:
                    rr = 1.0 / rank_idx
                    break
            answerable_r1.append(1.0 if r1 else 0.0)
            answerable_r3.append(1.0 if r3 else 0.0)
            answerable_rr.append(rr)

            if item.conflict_pair is not None:
                a, b = item.conflict_pair
                cp_hit = (a in top3) and (b in top3)
                conflict_hits.append(1.0 if cp_hit else 0.0)

        records.append(
            QueryEvalRecord(
                qid=item.qid,
                category=item.category,
                query=item.query,
                expect_abstain=item.expect_abstain,
                abstain_recommended=res.abstain_recommended,
                abstain_correct=abstain_ok,
                top_3_labels=top3,
                top_dense_score=res.top_dense_score,
                top_bm25_score=res.top_bm25_score,
                recall_at_1=r1,
                recall_at_3=r3,
                reciprocal_rank=round(rr, 4) if rr is not None else None,
                conflict_pair_hit=cp_hit,
                latency_ms=res.latency_ms,
            )
        )

    def _avg(vals: list[float]) -> float:
        return round(sum(vals) / len(vals), 4) if vals else 0.0

    return ModeMetrics(
        mode=mode,
        embedding_backend=retriever.embedding_backend,
        total_queries=len(ABLATION_QUERIES),
        answerable_queries=len(answerable_r1),
        unanswerable_queries=sum(1 for q in ABLATION_QUERIES if q.expect_abstain),
        conflict_queries=len(conflict_hits),
        recall_at_1=_avg(answerable_r1),
        recall_at_3=_avg(answerable_r3),
        mrr=_avg(answerable_rr),
        conflict_pair_recall=_avg(conflict_hits),
        abstention_accuracy=_avg(abstain_correct_all),
        false_abstain_rate=_avg(false_abstains),
        avg_latency_ms=round(sum(latencies) / len(latencies), 2) if latencies else 0.0,
        records=records,
    )


def format_markdown_table(bm25: ModeMetrics, hybrid: ModeMetrics) -> str:
    def _pct(v: float) -> str:
        return f"{v * 100:.1f}%"

    def _delta(h: float, b: float) -> str:
        diff = (h - b) * 100
        sign = "+" if diff >= 0 else ""
        return f"{sign}{diff:.1f} pp"

    rows = [
        ("Recall@1 (15 answerable)", _pct(bm25.recall_at_1), _pct(hybrid.recall_at_1), _delta(hybrid.recall_at_1, bm25.recall_at_1)),
        ("Recall@3 (15 answerable)", _pct(bm25.recall_at_3), _pct(hybrid.recall_at_3), _delta(hybrid.recall_at_3, bm25.recall_at_3)),
        ("MRR (15 answerable)", f"{bm25.mrr:.3f}", f"{hybrid.mrr:.3f}", f"{hybrid.mrr - bm25.mrr:+.3f}"),
        ("Conflict-Pair Recall@3 (5 pairs)", _pct(bm25.conflict_pair_recall), _pct(hybrid.conflict_pair_recall), _delta(hybrid.conflict_pair_recall, bm25.conflict_pair_recall)),
        ("Abstention Accuracy (all 20)", _pct(bm25.abstention_accuracy), _pct(hybrid.abstention_accuracy), _delta(hybrid.abstention_accuracy, bm25.abstention_accuracy)),
        ("Avg Retrieval Latency (ms)", f"{bm25.avg_latency_ms:.2f} ms", f"{hybrid.avg_latency_ms:.2f} ms", f"{hybrid.avg_latency_ms - bm25.avg_latency_ms:+.2f} ms"),
    ]
    lines = [
        f"### OpsLedger Retrieval Ablation (20 Queries | Dense Backend: `{hybrid.embedding_backend}`)",
        "",
        "| Metric | BM25 Baseline | Hybrid RRF + Auto-Attach | Delta |",
        "| :--- | :---: | :---: | :---: |",
    ]
    for name, b_val, h_val, d_val in rows:
        lines.append(f"| {name} | {b_val} | {h_val} | {d_val} |")
    return "\n".join(lines)


def run_ablation(save_path: Path | None = RESULTS_PATH) -> dict:
    retriever = PolicyRetriever()
    # Warm query encoder once before timing
    retriever.search("refund policy", mode="hybrid", top_k=3)

    bm25_metrics = evaluate_mode(retriever, mode="bm25", top_k=5)
    hybrid_metrics = evaluate_mode(retriever, mode="hybrid", top_k=5)

    payload = {
        "model_name": retriever.model_name,
        "embedding_backend": retriever.embedding_backend,
        "corpus_chunks": len(retriever.chunks),
        "corpus_fingerprint": retriever.fingerprint,
        "bm25": asdict(bm25_metrics),
        "hybrid": asdict(hybrid_metrics),
    }

    if save_path is not None:
        save_path.parent.mkdir(parents=True, exist_ok=True)
        save_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    print(format_markdown_table(bm25_metrics, hybrid_metrics))
    return payload


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run 20-query BM25 vs Hybrid RRF retrieval ablation.")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Enforce CI regression floors (Hybrid Recall@3 >= 95%, Conflict-Pair >= 95%, Abstention >= 95%).",
    )
    args = parser.parse_args(argv)
    payload = run_ablation()
    if args.check:
        h = payload["hybrid"]
        failures: list[str] = []
        if h["recall_at_3"] < 0.95:
            failures.append(f"Hybrid Recall@3 {h['recall_at_3']:.3f} < 0.95")
        if h["conflict_pair_recall"] < 0.95:
            failures.append(f"Hybrid Conflict-Pair Recall@3 {h['conflict_pair_recall']:.3f} < 0.95")
        if h["abstention_accuracy"] < 0.95:
            failures.append(f"Hybrid Abstention Accuracy {h['abstention_accuracy']:.3f} < 0.95")
        if failures:
            print("RETRIEVAL ABLATION GATE FAILED: " + "; ".join(failures), file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
