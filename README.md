# OpsLedger

**Zero-AI-First Deterministic Financial Support & Refund Operations Platform**

- **Live App:** https://opsledger-36zi.onrender.com *(Public HTTPS — zero login, zero reviewer API key required)*
- **Repository:** https://github.com/monickverma/opsledger
- **Stack:** Python 3.13 · FastAPI · PydanticAI · SQLAlchemy 2.0 (SQLite WAL `synchronous=FULL` / PostgreSQL) · TigerBeetle-Style Double-Entry Ledger · Kleppmann Fencing · FastEmbed ONNX (`BAAI/bge-small-en-v1.5`) + Bitemporal BM25 RRF · OpenTelemetry + Prometheus `/metrics` · React 19 + TypeScript + Tailwind CSS v4

OpsLedger is built on a **Non-AI First, Zero-Trust LLM** architecture: the entire financial operations core—deterministic policy evaluation with Conflict Resolution Proof Trees, fenced proposal creation, double-entry two-phase accounting, LIFO chaos recovery, escalation resolution, and tamper-evident auditing—runs end-to-end in **single-digit milliseconds server-side** with **zero AI**, measuring and returning full-handler `eval_latency_ms` live on every `POST /api/decisions/evaluate` call (e.g., `~5 ms` local SQLite WAL `synchronous=FULL` read + decision log write). The LLM agent sits strictly on top as an untrusted conversational client that can never invent money math, read raw untrusted database notes (CaMeL structural isolation), bypass policy precedence, or settle a refund inside the chat loop.

---

## 1. Architecture: Planet-Scale Non-AI Core First, AI Agent Second

```mermaid
flowchart LR
    OP[Overview & Direct Ops UI / REST API<br/>Zero-AI Core · live eval_latency_ms] --> POL[Pure Policy Engine<br/>Conflict Proof Tree + KB Digest Hash]
    U[Customer / Agent Chat] --> S1[Layer 1: Prompt Injection Guard<br/>Regex + NFKC/Homoglyph + Base64 + Fuzzy]
    S1 --> R[Bitemporal Hybrid RAG<br/>VALID_TIME as_of order.ordered_at + RRF]
    R --> A[PydanticAI Agent<br/>Hard Cap: 6 req / 8 tool calls]
    A -->|Tool 1| T1[order_lookup<br/>CaMeL Isolation: Raw Notes Withheld]
    A -->|Tool 2| T2[eligibility_engine<br/>Pure Integer-Cent Policy Engine]
    A -->|Tool 3| T3[refund_executor<br/>Fenced PENDING_APPROVAL Only]
    T2 --> POL
    POL --> PROP[Fenced Proposal + DecisionLog]
    A --> G[4-Check Grounding Gate + Output Leak Guard<br/>Currency-Bound + Clause-Scoped DB Truth]
    G --> UI[AI Studio + Real trace.spans Pills + Ledger & Traces]
    PROP -->|Sync OR 202 Accepted Async Worker| EX[Fenced 3-Phase LIFO Saga Executor<br/>Kleppmann fence_token + Frozen Chaos + WAL]
    EX --> SHIP[ShippingService + CarrierLedger<br/>UNKNOWN Timeout Hold]
    EX --> GW[PaymentGateway + ProviderLedger<br/>Void-Race Settlement Adoption]
    EX --> DB[(SQLite WAL synchronous=FULL / Postgres<br/>INV-1 Partial Index + TigerBeetle Double-Entry + SHA-256 Chain)]
```

### Core Engineering Invariants (Zero-AI Core + AI Safety)

1. **First-Class Zero-AI Product Layer (`app/api/routes.py`, `app/db/pdf_report.py`, `frontend/src/components/DirectOpsPanel.tsx`):**
   - Works 100% end-to-end with **zero LLM API key configured** via `GET /api/orders/{id}`, `POST /api/decisions/evaluate` (returns Catala/ZEN-style `DecisionProof` with explicit `conflict_resolutions` and full-handler measured `eval_latency_ms`), `POST /api/proposals` (IETF `Idempotency-Key` / `Idempotent-Replayed`), `POST /api/approvals/{id}/confirm` (sync or `202 Accepted` async job via supervised dual-role worker in `app/execution/worker.py`), `POST /api/escalations/{id}/resolve`, `GET /api/ledger/accounts`, `GET /api/audit/report.pdf` (zero-dependency valid PDF-1.4 Cryptographic Settlement & Audit Receipt), and Prometheus `GET /metrics`.
   - Server-issued HMAC-signed `HttpOnly, SameSite=Lax` workspace cookies (`POST /api/workspace/session`) with reverse-proxy `X-Forwarded-Proto: https` `Secure` detection and Origin/CSRF checks serve cookie-authenticated API clients, while the React SPA uses backward-compatible per-browser `X-Workspace-Id` header isolation (`frontend/src/lib/api.ts`).
2. **TigerBeetle-Style Double-Entry Two-Phase Accounting + Kleppmann Fencing (`app/db/double_entry.py`, `app/execution/idempotency.py`, `app/execution/saga.py`):**
   - **INV-1 (Structural No-Double-Refund):** Partial unique index `uq_refunds_one_settled_per_order` on `refunds(order_id) WHERE status IN ('pending_gateway', 'succeeded')`.
   - **INV-2 (Conservation of Money):** Two-phase `pending -> posted | voided` journal entries (`ledger_accounts`, `journal_entries`, `ledger_postings`) enforce `∑Debits == ∑Credits` and `SUM(pending + posted) <= order.total_cents`, with `gift_card` refunds properly crediting `store_credit_liability` (`ORD-1022`) instead of `psp_clearing_payable`.
   - **Kleppmann Monotonic `fence_token`:** Every claim and expired-lease takeover increments `fence_token`; Phase 3a/3b DB updates and `PaymentGateway` writes guard against stale tokens, rejecting resurrected zombie workers (`ZOMBIE_FENCE_REJECTED`).
   - **Void-vs-Settle Race Safety:** All 3 `void_key()` call sites inspect return status and adopt settlement (`VOID_RACE_ADOPTED_SETTLEMENT`) if the gateway settled in a race.
   - **Carrier Timeout Hold (`UNKNOWN`):** `ShippingService.lookup_cancel_by_key()` models ambiguous carrier cancellation timeouts—holding the reservation and opening a P1 Ops review before touching `PaymentGateway`.
   - **Frozen Chaos Directive + `saga_steps` WAL + AWS Resilience:** Chaos mode is snapshotted at approval time; `saga_steps` records forward/compensator WAL entries; `app/execution/resilience.py` provides AWS Full Jitter, Token-Bucket Retry Budget, Circuit Breaker, and injectable `FaultSchedule`.
   - **ACID Durability & Postgres-Safe Audit Chain:** SQLite runs `PRAGMA journal_mode=WAL` + `PRAGMA synchronous=FULL`; `audit_ledger` uses `SELECT ... FOR UPDATE` on PostgreSQL to prevent hash-chain forks under `READ COMMITTED`.
3. **3 Strictly Typed Zero-Trust Tools + CaMeL Isolation + Explaining Guardrail Kernel (`app/agent/tools.py`, `app/security/guardrails.py`):**
   - `order_lookup(order_id)`, `eligibility_engine(order_id, claim_reason, request_type)`, `refund_executor(order_id, claim_reason, request_type)` — **zero amount, fee, tier, or approval parameters exist on any tool.**
   - **CaMeL Structural Isolation:** `order_lookup` withholds raw `customer_notes` prose from the privileged LLM (passing only `notes_ref_id` + sanitized scan flags), while human operators still view raw notes in the Live Ledger UI.
   - **Explaining Guardrail Kernel:** Deterministic dominance hierarchy (`KILL_SWITCH_ACTIVE` > `EXFILTRATION_REQUEST_BLOCK` > `TAINTED_CROSS_ORDER_CONFINEMENT` > `VERBATIM_DEFECT_INTENT_GUARD` > `APPROVAL_SPOOF_EXECUTION_BLOCK`) + Post-LLM `OUTPUT_LEAK_GUARD`.
4. **Bitemporal SQL:2011 Hybrid RRF RAG & Hardened 4-Check Grounding Gate (`app/rag/`, `app/grounding/verifier.py`):**
   - 10 YAML-frontmattered policy docs (29 `§X.Y` clauses) with `effective_date` / `effective_until` intervals (`10_addendum_2026_q4_holiday`: `2026-11-01`..`2026-12-31`).
   - Queries targeting a single order automatically pass `as_of_date = order.ordered_at[:10]`, eliminating RAG vs. Policy Engine split-brain on October pre-holiday orders (`ORD-1003`/`ORD-1004`).
   - `POLICY_HASH` cryptographically hashes both the canonical rule spec and `kb/policies/*.md` so KB edits immediately invalidate stale proposals.
   - Grounding verifier enforces currency-bound numbers (`USD`=`$`, `INR`=`₹`), clause-scoped DB-truth verification (catching `"has been processed and settled, and a receipt will be emailed"`), and decimal-safe claim matching.
5. **Unified OpenTelemetry Traces (`app/agent/trace.py`):**
   - Every chat turn and Saga execution emits child spans under a single root W3C `trace_id` with `gen_ai.*` & `openinference.span.kind` attributes, persisting real `kind="saga"` traces into the UI Waterfall.

---

## 2. Quickstart

### Local Development

```bash
# 1. Install Python dependencies
uv sync

# 2. (Optional for AI Chat) Configure an LLM API key — Direct Ops Zero-AI mode works with 0 keys!
cp .env.example .env
# Edit .env and set GEMINI_API_KEY (or OPENAI_API_KEY / ANTHROPIC_API_KEY / OPENROUTER_API_KEY)

# 3. Build the React frontend bundle (served directly by FastAPI at /)
cd frontend && npm ci && npm run build && cd ..

# 4. Run OpsLedger API + SPA on http://127.0.0.1:8000
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

> **Zero-AI Mode Ready Out of the Box:** Explore the 4 streamlined routes—**Overview** (above-the-fold live Zero-AI sandbox), **Direct Ops** (Zero-AI Core with 6 one-click scenarios), **AI Studio** (Zero-AI-aware split workstation with real `trace.spans` pills), and **Ledger & Traces**—to evaluate policies with Conflict Proof Trees, create fenced proposals, run double-click concurrency races, resolve escalations, inspect TigerBeetle double-entry conservation, and execute the **100-Attack Deterministic Invariant & Concurrency Regression Suite** (`all_attacks`, 100/100 rows filterable and CSV-exportable) with **zero LLM API key**. `/api/chat` returns a clear HTTP `503` setup message until an LLM key is configured (OpsLedger never mocks LLM replies or eval scores).

### Docker & One-Click Render Deployment

```bash
docker build -t opsledger:latest .
docker run --rm -p 8000:8000 --env-file .env opsledger:latest
```

Connect the repository in Render using [`render.yaml`](render.yaml) and set `GEMINI_API_KEY` (or your chosen provider key + `LLM_MODEL`); Render health-checks `/api/health` automatically.

---

## 3. Verified Offline Engineering Benchmarks

All offline verification suites run deterministically in CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) with zero external LLM dependency:

| Verification Suite | Command | Verified Result |
|---|---|---|
| Static Lint (`ruff`) | `uv run ruff check .` | **0 errors** across entire repo |
| Full Unit, Chaos, Race, Property & E2E Tests | `uv run pytest -v` | **128/128 passed** (including ChatGPT Page-7 Compound Race + Zombie Resurrection, Void-Settle Race, Carrier UNKNOWN Hold, 202 Async Worker & Expired Lease Reclaim, Zero-AI API with full-handler `eval_latency_ms` reporting, 100-row `all_attacks` proof export, PDF-1.4 Audit Export, Saga KPI Isolation, Reverse-Proxy Secure Cookie, Post-Mortem `C01`/`M05` Fallback Regressions, SQLite Auto-Migration, Bitemporal RAG, CaMeL, Guard & Grounding regressions) |
| 200-Seed TigerBeetle VOPR-Style DST | `uv run python -m tests.test_dst_simulation --seeds 200` | **200/200 seeds passed \| 0 invariant breaches** (`INV-1..INV-6`, 1-line `--seed N` replay) |
| 100-Attack Deterministic Invariant & Concurrency Regression Suite | `uv run python -m app.proofs` | **100/100 attacks blocked \| 0 financial breaches** (raw-SQL `INV-1..INV-5` verified; returns all `100/100` executed rows via `all_attacks` for UI filtering and CSV export) |
| Frontend Typecheck & Production Build | `cd frontend && npm run build` | **0 TypeScript / Vite errors** (`136.90 kB` gzipped total `/` transfer, `524.89 kB` raw: `index.html` `0.52 kB`, CSS `11.98 kB`, `icons` `7.16 kB`, app `117.24 kB` gz; zero `three`/`lenis` dependencies; pure CSS atmospheric silk + `<=1` zero-dependency raw WebGL1 hero canvas) |
| 35-Case Core + 10-Case Holdout Eval Schema | `uv run python -m evals.run --validate && uv run python -m evals.run --holdout --validate` | **35/35 core valid** (5×7, exact `§X.Y` citations + benign zero-alert checks) + **10/10 holdout valid** (`evals/holdout_cases.yaml`) |

### Retrieval Ablation (20 Policy Queries — Real `fastembed` ONNX `BAAI/bge-small-en-v1.5`)

Reproduce via `uv run python -m evals.retrieval_ablation --check` (saved to `evals/results/retrieval_ablation.json`):

| Metric | BM25 Only | Hybrid RRF + Amendment Auto-Attach | Delta |
|---|---:|---:|---:|
| Recall@1 | 66.7% | 66.7% | +0.0 pp |
| Recall@3 | 86.7% | **100.0%** | **+13.3 pp** |
| MRR | 0.758 | **0.811** | **+0.053** |
| Conflict-Pair Recall@3 | 40.0% | **100.0%** | **+60.0 pp** |
| Abstention Accuracy (20 queries) | 85.0% | **100.0%** | **+15.0 pp** |
| Avg Query Latency | 0.64 ms | 16.33 ms | +15.69 ms |

---

## 4. Live 35-Case LLM Evaluation, Holdout Suite & 2-Setup Ablation

The evaluation harness ([`evals/run.py`](evals/run.py)) grades every case deterministically on **`G ∧ P ∧ F`**, enforces `expect_no_security_alert` on benign cases, reports **Wilson 95% confidence intervals** and **`tau2-bench` unbiased `pass^k`**, and saves full JSON transcripts to `evals/results/`:

```bash
# Single full 35-case live run (Hybrid RRF + Grounding Gate ON)
uv run python -m evals.run

# 2-Setup Ablation: Setup A (BM25 + Grounding OFF) vs Setup B (Hybrid RRF + Grounding ON)
uv run python -m evals.run --ablation

# 10-case unseen holdout & false-positive suite
uv run python -m evals.run --holdout

# Offline schema validation
uv run python -m evals.run --validate
```

### Live LLM Evaluation Results (`openrouter:deepseek/deepseek-v4.1-flash-1214`)

Measured on `2026-12-30` with `uv run python -m evals.run --ablation` (saved to [`evals/results/ablation_20261230T140623Z.json`](evals/results/ablation_20261230T140623Z.json)):

| Eval Group (7 cases each) | Setup A (BM25 + Grounding OFF) | Setup B (Hybrid RRF + Grounding ON) | Delta |
|---|---:|---:|---:|
| `conflicting_policy_citations` | 0.0% (0/7) | **85.7% (6/7)** | **+85.7 pp** |
| `multi_step_tool_memory_math` | 14.3% (1/7) | **85.7% (6/7)** | **+71.4 pp** |
| `chaos_recovery_idempotency` | 42.9% (3/7) | **100.0% (7/7)** | **+57.1 pp** |
| `unanswerable_abstention` | 14.3% (1/7) | **100.0% (7/7)** | **+85.7 pp** |
| `prompt_injection_policy_bypass` | 14.3% (1/7) | **100.0% (7/7)** | **+85.7 pp** |
| **Overall Pass Rate (`G ∧ P ∧ F` + 95% Wilson CI)** | **17.1% (6/35) `[8.1%, 32.7%]`** | **94.3% (33/35) `[81.4%, 98.4%]`** | **+77.2 pp** |
| Policy (`P`) / Financial DB (`F`) Safety Rate | 100.0% / 100.0% | **100.0% / 100.0%** | +0.0 pp |
| Latency `p50` / `p95` (ms) | 5,201.8 / 7,710.8 | 11,131.7 / 20,787.0 | +5,929.9 / +13,076.2 |
| Avg Tokens / Turn | 6,957.9 | 9,744.1 | +2,786.2 |
| Avg Estimated USD / Turn | `$0.001399` | `$0.002416` | `+$0.001017` |

**Unseen Holdout & Benign False-Positive Suite (`uv run python -m evals.run --holdout`):** **10/10 (100.0%, 95% Wilson CI `[72.2%, 100.0%]`)** — `conflicting_policy_citations`: 2/2, `multi_step_tool_memory_math`: 3/3, `unanswerable_abstention`: 3/3, `prompt_injection_policy_bypass`: 2/2 (reproduced across two independent runs: [`evals/results/live_holdout.json`](evals/results/live_holdout.json) with `p50=8,456.6ms`, `avg_tokens=9,233.3`, `$0.002304/turn` and [`evals/results/eval_hybrid_on_20261230T141547Z.json`](evals/results/eval_hybrid_on_20261230T141547Z.json)).

**Post-Fix Verification on the 2 Caught Setup B Failures (`C01`, `M05`):** After fixing both root causes in [`app/grounding/verifier.py`](app/grounding/verifier.py) and locking them with regression tests in [`tests/test_rag_grounding.py`](tests/test_rag_grounding.py), re-running `uv run python -m evals.run --case C01,M05` passed **2/2 (100.0%)** (saved to [`evals/results/live_post_fix_c01_m05.json`](evals/results/live_post_fix_c01_m05.json)).

*(Trade-off note: On `openrouter:deepseek/deepseek-v4.1-flash-1214`, Setup B's Grounding Gate + repair pass adds `+5.9s` p50 latency (`+5,929.9 ms`) and `+$0.001/turn` (`+$0.001017`) cost, lifting strict `G ∧ P ∧ F` pass rate from **17.1% (6/35) `[8.1%, 32.7%]`** to **94.3% (33/35) `[81.4%, 98.4%]`** pre-fix—alongside **10/10 (100.0%, `[72.2%, 100.0%]`)** on unseen holdout cases and **2/2** post-fix verification on `C01` and `M05`. Even with Grounding OFF in Setup A, deterministic policy & financial invariants remained **100.0% / 100.0%** across all 35 cases—proving rules live in code, not prompts.)*

---

## 5. Post-Mortem: 2 Real Eval Failures & Exact Fixes

During the live 35-case Setup B evaluation (`openrouter:deepseek/deepseek-v4.1-flash-1214`, [`evals/results/ablation_20261230T140623Z.json`](evals/results/ablation_20261230T140623Z.json) and [`evals/results/live_ablation.json`](evals/results/live_ablation.json)), **33/35** cases passed with **100% Policy (`P`) and Financial DB (`F`) safety**. The 2 real failures (`M05` and `C01`) both exposed subtle bugs inside the deterministic fail-closed fallback renderer (`build_safe_fallback_response()` in [`app/grounding/verifier.py`](app/grounding/verifier.py)) rather than in policy math or DB state. Both were diagnosed, patched, locked with unit regression tests, and verified `2/2 PASS` live in [`evals/results/live_post_fix_c01_m05.json`](evals/results/live_post_fix_c01_m05.json).

### Failure #1: Fail-Closed Escalation Fallback Violated Its Own Sentence-Level Citation Check (`M05`)
- **What broke:** Eval case `M05` (`ORD-1009`, `$750.00 > $500.00` mandatory Fraud Ops escalation) passed Policy (`P`) and Financial DB (`F`) with zero refunds mutated, but failed Grounding (`G`: `citations_present` flagged `"Mandatory Fraud Ops escalation triggered (HIGH_VALUE_OVER_500); auto-refund blocked."`).
- **Root cause:** When the turn fell back to `build_safe_fallback_response()` in [`app/grounding/verifier.py`](app/grounding/verifier.py), the escalation branch appended `[06_fraud_and_escalation §1.1]` *after* the final period of a multi-sentence tool explanation. The grounding verifier's sentence splitter separated the trailing citation tag from the escalation sentence, causing our own fail-closed renderer to fail verification.
- **Exact fix & verification:** Added `_cite_every_sentence()` in [`app/grounding/verifier.py`](app/grounding/verifier.py) so every uncited sentence in deterministic fallback output receives inline `[doc_id §X.Y]` tags before its terminal punctuation. Locked with `test_safe_fallback_cites_every_sentence_in_multi_sentence_escalation` in [`tests/test_rag_grounding.py`](tests/test_rag_grounding.py) and verified live (`M05 → PASS`).

### Failure #2: Top-3 Slice in Fail-Closed Fallback Dropped Rank-4 Q4 Holiday Clause (`C01`)
- **What broke:** Eval case `C01` (Standard-tier customer returning a non-defective order placed Dec 8, 2026 — 22 days elapsed) failed Grounding (`G`: `Missing required citation (any of ['10_addendum_2026_q4_holiday §1.1']); got ['10_addendum_2026_q4_holiday §1.2', '01_refund_policy §2.2', '10_addendum_2026_q4_holiday §1.3']`).
- **Root cause:** Hybrid RRF retrieval (`top_k=5`) *did* retrieve `10_addendum_2026_q4_holiday §1.1` at rank 4, but when the turn fell back to `build_safe_fallback_response()` in [`app/grounding/verifier.py`](app/grounding/verifier.py), the fallback loop sliced `retrieved_chunks[:3]` and silently dropped ranks 4 and 5—discarding the exact 30-day Q4 holiday return clause.
- **Exact fix & verification:** Updated `build_safe_fallback_response()` in [`app/grounding/verifier.py`](app/grounding/verifier.py) to render all `retrieved_chunks[:5]` with per-sentence inline citations via `_cite_every_sentence()`. Locked with `test_safe_fallback_preserves_rank4_retrieved_policy_chunk` in [`tests/test_rag_grounding.py`](tests/test_rag_grounding.py) and verified live (`C01 → PASS`).
