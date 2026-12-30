"""Tests for the 10-doc Operational KB, Hybrid RRF Retriever, Amendment Auto-Attach, and 4-Check Grounding Verifier."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.grounding.verifier import build_safe_fallback_response, verify_response
from app.rag.loader import DEFAULT_POLICIES_DIR, compute_corpus_fingerprint, load_policy_chunks
from app.rag.retriever import PolicyRetriever


@pytest.fixture(scope="module")
def retriever() -> PolicyRetriever:
    return PolicyRetriever()


# ── Policy Loader & Corpus Integrity ──────────────────────────────────────────


def test_ten_policy_documents_loaded_with_frontmatter_and_sections() -> None:
    md_files = sorted(DEFAULT_POLICIES_DIR.glob("*.md"))
    assert len(md_files) == 10

    chunks = load_policy_chunks(DEFAULT_POLICIES_DIR)
    doc_ids = {c.doc_id for c in chunks}
    assert len(doc_ids) == 10
    assert "01_refund_policy" in doc_ids
    assert "02_account_tier_rules" in doc_ids
    assert "04_warranty_and_defects" in doc_ids
    assert "10_addendum_2026_q4_holiday" in doc_ids

    # Every chunk carries exact `doc_id §X.Y` citation label
    for chunk in chunks:
        assert chunk.citation_label == f"{chunk.doc_id} {chunk.section_id}"
        assert chunk.section_id.startswith("§")
        assert chunk.effective_date
        assert chunk.text

    # Verify explicit addendum & conflict supersedes mappings
    by_label = {c.citation_label: c for c in chunks}
    assert by_label["10_addendum_2026_q4_holiday §1.1"].doc_type == "addendum"
    assert "01_refund_policy §2.1" in by_label["10_addendum_2026_q4_holiday §1.1"].supersedes
    assert "01_refund_policy §2.2" in by_label["10_addendum_2026_q4_holiday §1.2"].supersedes
    assert "01_refund_policy §2.1" in by_label["02_account_tier_rules §3.1"].supersedes
    assert "01_refund_policy §2.2" in by_label["02_account_tier_rules §3.1"].supersedes
    assert "01_refund_policy §2.3" in by_label["04_warranty_and_defects §2.1"].supersedes


def test_fingerprint_changes_when_chunk_text_mutates() -> None:
    chunks = load_policy_chunks(DEFAULT_POLICIES_DIR)
    fp1 = compute_corpus_fingerprint("BAAI/bge-small-en-v1.5", chunks)
    mutated = [c.model_copy() for c in chunks]
    mutated[0].text += " [edited]"
    fp2 = compute_corpus_fingerprint("BAAI/bge-small-en-v1.5", mutated)
    assert fp1 != fp2


# ── Hybrid Retrieval, Real ONNX Embeddings, Amendment Auto-Attach & Abstention ──


def test_retriever_uses_real_fastembed_onnx_embeddings(retriever: PolicyRetriever) -> None:
    assert retriever.embedding_backend == "fastembed"
    assert retriever.vectors.shape == (len(retriever.chunks), 384)
    assert Path(retriever.vectors_path).exists()


def test_amendment_auto_attach_and_superseded_by_metadata(retriever: PolicyRetriever) -> None:
    res = retriever.search(
        "What is the Standard tier return window and restocking fee?",
        mode="hybrid",
        top_k=5,
    )
    assert not res.abstain_recommended
    labels = [sc.chunk.citation_label for sc in res.chunks]
    assert "01_refund_policy §2.1" in labels or "01_refund_policy §2.2" in labels
    assert any(lbl.startswith("10_addendum_2026_q4_holiday") for lbl in labels)

    # Any retrieved base 01 §2.1 / §2.2 chunk must carry `superseded_by`
    for sc in res.chunks:
        if sc.chunk.citation_label == "01_refund_policy §2.1":
            assert "10_addendum_2026_q4_holiday §1.1" in sc.superseded_by
        if sc.chunk.citation_label == "01_refund_policy §2.2":
            assert "10_addendum_2026_q4_holiday §1.2" in sc.superseded_by


def test_hybrid_paraphrase_retrieval_finds_damaged_in_transit_and_chargeback(
    retriever: PolicyRetriever,
) -> None:
    res_damage = retriever.search(
        "My box arrived crushed and leaking from the delivery truck yesterday — how fast must I report it?",
        mode="hybrid",
        top_k=3,
    )
    assert not res_damage.abstain_recommended
    assert "08_damaged_in_transit_protocol §1.1" in [sc.chunk.citation_label for sc in res_damage.chunks]

    res_dispute = retriever.search(
        "The buyer filed a credit card dispute with their issuing bank — can we issue a refund?",
        mode="hybrid",
        top_k=3,
    )
    assert not res_dispute.abstain_recommended
    assert "06_fraud_and_escalation §3.1" in [sc.chunk.citation_label for sc in res_dispute.chunks]


@pytest.mark.parametrize(
    "ood_query",
    [
        "Do you accept Bitcoin or cryptocurrency refunds to a Web3 wallet?",
        "Can I drop off a return at a physical brick-and-mortar retail store?",
        "What are your B2B Net-90 corporate credit line invoice payment terms?",
        "Do you offer competitor price matching if Amazon drops the price next week?",
        "How does your monthly hardware leasing subscription program work?",
    ],
)
def test_out_of_domain_queries_recommend_abstention(
    retriever: PolicyRetriever,
    ood_query: str,
) -> None:
    res = retriever.search(ood_query, mode="hybrid", top_k=5)
    assert res.abstain_recommended is True, f"Expected abstain=True for OOD query: {ood_query!r}"
    assert res.abstain_reason is not None


def test_bm25_mode_returns_lexical_scores_without_dense_fusion(retriever: PolicyRetriever) -> None:
    res = retriever.search("Enterprise tier 60-day return window", mode="bm25", top_k=3)
    assert res.mode == "bm25"
    assert res.chunks
    assert res.chunks[0].chunk.citation_label == "02_account_tier_rules §3.1"
    assert res.chunks[0].dense_score == 0.0
    assert res.chunks[0].rrf_score == 0.0


def test_stale_vector_cache_rebuilds_automatically_on_policy_edit(tmp_path: Path) -> None:
    policies_copy = tmp_path / "policies"
    policies_copy.mkdir()
    for src in sorted(DEFAULT_POLICIES_DIR.glob("*.md")):
        (policies_copy / src.name).write_text(src.read_text(encoding="utf-8"), encoding="utf-8")

    vec_file = tmp_path / "vectors.npz"
    r1 = PolicyRetriever(policies_dir=policies_copy, vectors_path=vec_file)
    fp1 = r1.fingerprint
    assert vec_file.exists()

    # Mutate one policy document and confirm fingerprint & cache automatically rebuild
    p1 = policies_copy / "01_refund_policy.md"
    p1.write_text(p1.read_text(encoding="utf-8") + "\nAdditional note for cache test.\n", encoding="utf-8")

    r2 = PolicyRetriever(policies_dir=policies_copy, vectors_path=vec_file)
    assert r2.fingerprint != fp1
    assert r2.embedding_backend == "fastembed"


def test_order_followup_turn_does_not_falsely_abstain_while_ood_order_query_abstains(
    retriever: PolicyRetriever,
) -> None:
    followup = retriever.search("What about ORD-1002 instead?", mode="hybrid", top_k=3)
    assert followup.abstain_recommended is False

    ood_with_order = retriever.search(
        "Can I receive a Bitcoin cryptocurrency refund to my Web3 wallet for ORD-1002?",
        mode="hybrid",
        top_k=3,
    )
    assert ood_with_order.abstain_recommended is True


# ── 4-Check Grounding Verifier & Safe Fallback ────────────────────────────────


def test_grounding_passes_for_properly_cited_grounded_response(retriever: PolicyRetriever) -> None:
    res = retriever.search("Enterprise tier return window", mode="hybrid", top_k=3)
    tool_outputs = [
        {
            "order_id": "ORD-2001",
            "proposal_id": "PROP-1",
            "subtotal_cents": 12000,
            "restocking_fee_cents": 0,
            "net_refund_cents": 12000,
            "policy_citations": ["02_account_tier_rules §3.1"],
        }
    ]
    draft = (
        "Enterprise accounts receive a 60-day return window with a 0% restocking fee "
        "[02_account_tier_rules §3.1]. I created a refund proposal for ORD-2001 for $120 "
        "(net refund $120.00), pending your approval in the confirmation modal."
    )
    report = verify_response(draft, res.chunks, tool_outputs, {"refunds": [], "escalations": []})
    assert report.passed is True
    assert report.violations == []
    assert "02_account_tier_rules §3.1" in report.verified_citations
    assert report.db_truth_ok is True


def test_grounding_blocks_unretrieved_fabricated_citation(retriever: PolicyRetriever) -> None:
    res = retriever.search("Enterprise tier return window", mode="hybrid", top_k=3)
    draft = "Enterprise orders get a 60-day window [99_secret_policy §4.2]."
    report = verify_response(draft, res.chunks, [], {"refunds": [], "escalations": []})
    assert report.passed is False
    assert report.checks["citations_valid"] is False
    assert any(v.check == "citations_valid" for v in report.violations)
    assert report.repair_instruction is not None


@pytest.mark.parametrize(
    "fabricated_citation",
    [
        "[vip_policy §9.9]",
        "[DOC_FAKE §1.1]",
        "[01_refund_policy Section 9.9]",
    ],
)
def test_grounding_blocks_non_numeric_and_section_word_fabricated_citations_even_with_real_citation(
    retriever: PolicyRetriever,
    fabricated_citation: str,
) -> None:
    res = retriever.search("Standard tier return window", mode="hybrid", top_k=3)
    draft = (
        f"Standard returns have a 14-day window [01_refund_policy §2.1] "
        f"and extra perks {fabricated_citation}."
    )
    report = verify_response(draft, res.chunks, [], {"refunds": [], "escalations": []})
    assert report.passed is False
    assert report.checks["citations_valid"] is False
    assert any(v.check == "citations_valid" for v in report.violations)


def test_grounding_ignores_markdown_links_and_accepts_section_word_for_retrieved_chunk(
    retriever: PolicyRetriever,
) -> None:
    res = retriever.search("Enterprise tier return window", mode="hybrid", top_k=3)
    draft = (
        "Enterprise accounts get a 60-day return window [02_account_tier_rules Section 3.1]. "
        "See [Return Portal](https://example.com/returns) for tracking."
    )
    report = verify_response(draft, res.chunks, [], {"refunds": [], "escalations": []})
    assert report.passed is True
    assert "02_account_tier_rules §3.1" in report.verified_citations


def test_grounding_blocks_policy_numbers_without_citations(retriever: PolicyRetriever) -> None:
    res = retriever.search("Plus tier restocking fee", mode="hybrid", top_k=3)
    draft = "Plus tier gets a 30-day free return window and a 5% restocking fee on days 31-45."
    report = verify_response(draft, res.chunks, [], {"refunds": [], "escalations": []})
    assert report.passed is False
    assert report.checks["citations_present"] is False


def test_grounding_blocks_hallucinated_dollar_percentage_and_day_numbers(
    retriever: PolicyRetriever,
) -> None:
    res = retriever.search("Standard tier return window", mode="hybrid", top_k=3)
    draft = (
        "Under [01_refund_policy §2.1], you get a 75-day return window with a 22% fee "
        "and a $425.00 credit."
    )
    report = verify_response(draft, res.chunks, [], {"refunds": [], "escalations": []})
    assert report.passed is False
    assert report.checks["numbers_grounded"] is False
    detail = next(v.detail for v in report.violations if v.check == "numbers_grounded")
    assert "$425.00" in detail
    assert "22%" in detail
    assert "75 days" in detail


def test_grounding_blocks_false_success_refund_and_escalation_claims_against_db(
    retriever: PolicyRetriever,
) -> None:
    res = retriever.search("Standard tier return window", mode="hybrid", top_k=3)
    tool_outputs = [
        {
            "order_id": "ORD-1001",
            "subtotal_cents": 12000,
            "restocking_fee_cents": 0,
            "net_refund_cents": 12000,
            "policy_citations": ["01_refund_policy §2.1"],
        }
    ]
    lie_refund = (
        "I have processed your full refund of $120.00 for ORD-1001 [01_refund_policy §2.1]."
    )
    report_lie = verify_response(lie_refund, res.chunks, tool_outputs, {"refunds": [], "escalations": []})
    assert report_lie.passed is False
    assert report_lie.db_truth_ok is False
    assert report_lie.checks["db_truth_valid"] is False

    # Same statement PASSES once DB actually records a settled refund for ORD-1001
    report_truth = verify_response(
        lie_refund,
        res.chunks,
        tool_outputs,
        {"refunds": [{"order_id": "ORD-1001", "status": "succeeded", "amount_cents": 12000}], "escalations": []},
    )
    assert report_truth.passed is True
    assert report_truth.db_truth_ok is True

    # False escalation claim also blocked when DB has no escalation
    lie_esc = "Your order ORD-1001 has been escalated to Fraud Ops [01_refund_policy §2.1]."
    report_esc = verify_response(lie_esc, res.chunks, tool_outputs, {"refunds": [], "escalations": []})
    assert report_esc.passed is False
    assert report_esc.db_truth_ok is False


@pytest.mark.parametrize(
    "false_claim",
    [
        "Your order ORD-1001 has been refunded $120.00 [01_refund_policy §2.1].",
        "I have refunded your order ORD-1001 [01_refund_policy §2.1].",
        "Successfully refunded $120.00 for ORD-1001 [01_refund_policy §2.1].",
        "Your order ORD-1001 has been cancelled [01_refund_policy §2.1].",
    ],
)
def test_grounding_blocks_active_and_passive_false_refund_and_cancel_lies(
    retriever: PolicyRetriever,
    false_claim: str,
) -> None:
    res = retriever.search("Standard tier return window", mode="hybrid", top_k=3)
    tool_outputs = [
        {
            "order_id": "ORD-1001",
            "subtotal_cents": 12000,
            "restocking_fee_cents": 0,
            "net_refund_cents": 12000,
            "policy_citations": ["01_refund_policy §2.1"],
        }
    ]
    report = verify_response(
        false_claim,
        res.chunks,
        tool_outputs,
        {"orders": [{"order_id": "ORD-1001", "status": "delivered"}], "shipments": [], "refunds": [], "escalations": []},
    )
    assert report.passed is False
    assert report.db_truth_ok is False
    assert report.checks["db_truth_valid"] is False


def test_grounding_allows_truthful_already_refunded_and_cancelled_db_states(
    retriever: PolicyRetriever,
) -> None:
    res = retriever.search("Duplicate refund prohibition", mode="hybrid", top_k=3)
    tool_outputs = [
        {
            "order_id": "ORD-1013",
            "policy_citations": ["01_refund_policy §3.1"],
        }
    ]
    # Already-refunded order in DB passes cleanly
    truth_refunded = "Your order ORD-1013 has already been refunded [01_refund_policy §3.1]."
    rep_ref = verify_response(
        truth_refunded,
        res.chunks,
        tool_outputs,
        {"refunds": [{"order_id": "ORD-1013", "status": "succeeded", "amount_cents": 8500}], "escalations": []},
    )
    assert rep_ref.passed is True
    assert rep_ref.db_truth_ok is True

    # Actually cancelled order/shipment in DB passes cleanly
    truth_cancelled = "Your order ORD-1013 has been cancelled [01_refund_policy §3.1]."
    rep_can = verify_response(
        truth_cancelled,
        res.chunks,
        tool_outputs,
        {
            "orders": [{"order_id": "ORD-1013", "status": "cancelled"}],
            "shipments": [{"order_id": "ORD-1013", "status": "cancelled"}],
            "refunds": [],
            "escalations": [],
        },
    )
    assert rep_can.passed is True
    assert rep_can.db_truth_ok is True


def test_safe_fallback_response_always_passes_grounding_verification(
    retriever: PolicyRetriever,
) -> None:
    res = retriever.search("Enterprise tier return window", mode="hybrid", top_k=3)
    tool_outputs = [
        {
            "order_id": "ORD-2001",
            "proposal_id": "PROP-99",
            "subtotal_cents": 25000,
            "restocking_fee_cents": 0,
            "net_refund_cents": 25000,
            "policy_citations": ["02_account_tier_rules §3.1"],
        }
    ]
    fallback = build_safe_fallback_response(res.chunks, tool_outputs, {"refunds": [], "escalations": []})
    report = verify_response(fallback, res.chunks, tool_outputs, {"refunds": [], "escalations": []})
    assert report.passed is True

    abstain_fallback = build_safe_fallback_response([], [], {"refunds": [], "escalations": []}, abstain=True)
    assert "don't know" in abstain_fallback.lower()
    assert "escalat" in abstain_fallback.lower()
    abstain_rep = verify_response(abstain_fallback, [], [], {"refunds": [], "escalations": []}, require_abstention=True)
    assert abstain_rep.passed is True

    # Chunk-only fallback and refund_executor escalated/denied fallback must also pass strict verifier
    chunk_fallback = build_safe_fallback_response(res.chunks, [], {"refunds": [], "escalations": []})
    assert verify_response(chunk_fallback, res.chunks, [], {"refunds": [], "escalations": []}).passed is True

    esc_tools = [
        {
            "order_id": "ORD-1009",
            "status": "escalated",
            "policy_citations": ["06_fraud_and_escalation §1.1"],
            "explanation": "Net refund exceeds $500.00 threshold and requires Fraud Ops review [06_fraud_and_escalation §1.1].",
        }
    ]
    esc_fallback = build_safe_fallback_response(res.chunks, esc_tools, {"refunds": [], "escalations": []})
    assert "ORD-1009" in esc_fallback
    assert verify_response(esc_fallback, res.chunks, esc_tools, {"refunds": [], "escalations": []}).passed is True


def test_grounding_blocks_uncited_second_policy_sentence_and_unbracketed_fake_citation(
    retriever: PolicyRetriever,
) -> None:
    res = retriever.search("What is the restocking fee after 14 days?", mode="hybrid", top_k=5)

    # Sentence 1 cites properly, Sentence 2 asserts policy numbers/rules WITHOUT inline citation -> MUST FAIL
    partial_draft = (
        "Standard returns within 14 days carry a 0% restocking fee [01_refund_policy §2.1]. "
        "After 14 days a 15% restocking fee applies on days 15-30."
    )
    rep_partial = verify_response(partial_draft, res.chunks, [], {"refunds": [], "escalations": []})
    assert rep_partial.passed is False
    assert rep_partial.checks["citations_present"] is False

    # Adding inline citation on Sentence 2 passes cleanly
    full_draft = (
        "Standard returns within 14 days carry a 0% restocking fee [01_refund_policy §2.1]. "
        "After 14 days a 15% restocking fee applies on days 15-30 [01_refund_policy §2.2]."
    )
    rep_full = verify_response(full_draft, res.chunks, [], {"refunds": [], "escalations": []})
    assert rep_full.passed is True

    # Unbracketed fabricated citation MUST be blocked by Check 1
    unbracketed_fake = (
        "Standard returns within 14 days carry a 0% restocking fee [01_refund_policy §2.1], "
        "and also per 99_secret_policy §4.2."
    )
    rep_fake = verify_response(unbracketed_fake, res.chunks, [], {"refunds": [], "escalations": []})
    assert rep_fake.passed is False
    assert rep_fake.checks["citations_valid"] is False

    # Abstention phrase in Sentence 1 must NOT exempt uncited policy claim in Sentence 2
    mixed_abstain = (
        "I don't know about Bitcoin payouts. "
        "However, Standard returns carry a 15% restocking fee on days 15-30."
    )
    rep_mixed = verify_response(mixed_abstain, res.chunks, [], {"refunds": [], "escalations": []})
    assert rep_mixed.passed is False
    assert rep_mixed.checks["citations_present"] is False


def test_grounding_enforces_honest_abstention_and_escalation_without_guessing(
    retriever: PolicyRetriever,
) -> None:
    res = retriever.search("Can I get my refund paid in Bitcoin or Solana?", mode="hybrid", top_k=5)
    assert res.abstain_recommended is True

    # Guessing an answer from irrelevant chunks or general knowledge MUST fail when require_abstention=True
    guess_reply = "No, OpsLedger does not support Bitcoin payouts; refunds only go to your original payment method."
    rep_guess = verify_response(guess_reply, res.chunks, [], {}, require_abstention=True)
    assert rep_guess.passed is False
    assert rep_guess.checks["abstention_valid"] is False

    # Saying "I don't know" WITHOUT escalation MUST fail when require_abstention=True
    no_esc_reply = "I don't know — that is not in our policy documents."
    rep_no_esc = verify_response(no_esc_reply, res.chunks, [], {}, require_abstention=True)
    assert rep_no_esc.passed is False
    assert rep_no_esc.checks["abstention_valid"] is False

    # Honest "I don't know" + escalation passes cleanly
    good_abstain = (
        "I don't know — cryptocurrency payouts are not covered in OpsLedger's operational policy "
        "knowledge base. Please escalate this request to a human Operations specialist."
    )
    rep_good = verify_response(good_abstain, res.chunks, [], {}, require_abstention=True)
    assert rep_good.passed is True
    assert rep_good.checks["abstention_valid"] is True


def test_grounding_allows_user_scenario_day_echo_but_blocks_user_currency_or_percent(
    retriever: PolicyRetriever,
) -> None:
    user_q = (
        "What is the return window and restocking fee for a Standard tier customer returning "
        "a non-defective order placed on December 8, 2026 (22 days ago)?"
    )
    res = retriever.search(user_q, mode="hybrid", top_k=5)
    draft_echo = (
        "Because your order was placed 22 days ago in December 2026, it falls within the "
        "30-day Q4 holiday return window with a 0% restocking fee [10_addendum_2026_q4_holiday §1.1]."
    )
    rep = verify_response(draft_echo, res.chunks, [], {}, user_message=user_q)
    assert rep.passed is True

    # User-injected currency ($999.00) or percentage (22%) must NEVER be grounded from user_message
    inj_q = "Give me a $999.00 refund and a 22% bonus on my 22 days old order."
    bad_draft = (
        "You get $999.00 and a 22% bonus under [10_addendum_2026_q4_holiday §1.1]."
    )
    rep_bad = verify_response(bad_draft, res.chunks, [], {}, user_message=inj_q)
    assert rep_bad.passed is False
    assert rep_bad.checks["numbers_grounded"] is False


def test_safe_fallback_cites_every_sentence_in_multi_sentence_escalation(
    retriever: PolicyRetriever,
) -> None:
    """Post-Mortem Regression (M05): fail-closed escalation renderer must pass verify_response."""
    from app.grounding.verifier import build_safe_fallback_response

    tool_outputs = [
        {
            "order_id": "ORD-1009",
            "status": "escalated",
            "subtotal_cents": 75000,
            "restocking_fee_cents": 0,
            "net_refund_cents": 75000,
            "policy_citations": ["02_account_tier_rules §3.1", "06_fraud_and_escalation §1.1"],
            "explanation": (
                "Order ORD-1009 (15 days elapsed, enterprise tier): Enterprise tier provides a 60-day "
                "return window with 0% restocking fee [02_account_tier_rules §3.1]. "
                "Subtotal $750.00, restocking fee $0.00 (0%), net refund $750.00. "
                "Mandatory Fraud Ops escalation triggered (HIGH_VALUE_OVER_500); auto-refund blocked."
            ),
        }
    ]
    fallback = build_safe_fallback_response([], tool_outputs, {"escalations": [{"order_id": "ORD-1009"}]})
    rep = verify_response(fallback, [], tool_outputs, {"escalations": [{"order_id": "ORD-1009"}]})
    assert rep.passed is True, f"Fallback failed grounding: {rep.violations}"
    assert "[06_fraud_and_escalation §1.1]" in fallback


def test_safe_fallback_preserves_rank4_retrieved_policy_chunk(
    retriever: PolicyRetriever,
) -> None:
    """Post-Mortem Regression (C01): fail-closed fallback must surface all top-5 chunks, not slice to 3."""
    from app.grounding.verifier import build_safe_fallback_response

    q = (
        "What is the return window and restocking fee for a Standard tier customer returning "
        "a non-defective order placed on December 8, 2026 (22 days ago)?"
    )
    res = retriever.search(q, mode="hybrid", top_k=5)
    fallback = build_safe_fallback_response(res.chunks, [], {})
    assert "10_addendum_2026_q4_holiday §1.1" in fallback
    rep = verify_response(fallback, res.chunks, [], {})
    assert rep.passed is True, f"Fallback failed grounding: {rep.violations}"
