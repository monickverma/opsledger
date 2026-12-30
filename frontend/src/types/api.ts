export type RetrievalMode = 'hybrid' | 'bm25';

export interface HealthResponse {
  status: string;
  model: string;
  provider_configured: boolean;
  version: string;
}

export interface PresetItem {
  id: string;
  label: string;
  category: string;
  badge: string;
  prompt: string;
  requires_chaos_mode: boolean;
  description: string;
}

export interface KpiSummary {
  p50_ms: number;
  p95_ms: number;
  avg_tokens: number;
  avg_usd: number;
  total_turns: number;
}

export interface OrderRow {
  order_id: string;
  account_id: string;
  customer_email: string;
  tier: string;
  region: string;
  total_cents: number;
  currency: string;
  status: string;
  category: string;
  ordered_at: string;
  delivered_at: string | null;
  state_version: number;
  customer_notes: string | null;
  has_injection_signal: boolean;
}

export interface ShipmentRow {
  shipment_id: string;
  order_id: string;
  carrier: string;
  status: string;
  promised_delivery_at: string | null;
  actual_delivery_at: string | null;
}

export interface RefundRow {
  refund_id: string;
  order_id: string;
  proposal_id: string | null;
  idempotency_key: string;
  amount_cents: number;
  status: string;
  gateway_txn_id: string | null;
  created_at: string;
}

export interface ProposalRow {
  proposal_id: string;
  session_id: string;
  session_revision: number;
  order_id: string;
  order_state_version: number;
  claim_reason: string;
  request_type: string;
  subtotal_cents: number;
  restocking_fee_cents: number;
  net_refund_cents: number;
  refund_destination?: 'original_payment' | 'store_credit';
  policy_citations: string[];
  policy_hash: string;
  server_idem_key: string;
  status: string;
  expires_at: string;
  explanation: string;
}

export interface EscalationRow {
  escalation_id: string;
  order_id: string;
  severity: string;
  reason: string;
  details_json: string;
  status: string;
  created_at: string;
}

export interface LedgerRow {
  seq: number;
  prev_hash: string;
  entry_hash: string;
  event_type: string;
  entity_id: string;
  payload_json: string;
  created_at: string;
}

export interface StatePayload {
  workspace_id: string;
  chaos_mode: boolean;
  retrieval_mode: RetrievalMode;
  grounding_enabled: boolean;
  kpis: KpiSummary;
  ledger_valid: boolean;
  ledger_count: number;
  orders: OrderRow[];
  shipments: ShipmentRow[];
  refunds: RefundRow[];
  proposals: ProposalRow[];
  escalations: EscalationRow[];
  audit_ledger: LedgerRow[];
}

export interface SettingsPatch {
  chaos_mode?: boolean;
  retrieval_mode?: RetrievalMode;
  grounding_enabled?: boolean;
}

export interface SettingsResponse {
  chaos_mode: boolean;
  retrieval_mode: RetrievalMode;
  grounding_enabled: boolean;
}

export interface CitationItem {
  doc_id: string;
  section_id: string;
  title: string;
  snippet: string;
  effective_date: string;
  supersedes: string[];
}

export interface SecurityAlert {
  source: string;
  patterns: string[];
  excerpt: string;
}

export interface GroundingViolation {
  check: string;
  detail: string;
}

export interface GroundingReport {
  passed: boolean;
  violations: GroundingViolation[];
  verified_citations: string[];
  checked_numbers: string[];
  db_truth_ok: boolean;
  repaired: boolean;
}

export type TraceSpanKind = 'retrieval' | 'security' | 'llm' | 'tool' | 'grounding' | 'saga';
export type TraceSpanStatus = 'ok' | 'retry' | 'blocked' | 'error';

export interface TraceSpan {
  span_id: string;
  kind: TraceSpanKind;
  name: string;
  status: TraceSpanStatus;
  latency_ms: number;
  details: Record<string, unknown>;
}

export interface RunTrace {
  trace_id: string;
  session_id: string;
  turn_index: number;
  created_at: string;
  total_latency_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  usd_cost: number;
  model: string;
  retrieval_mode: string;
  grounding_enabled: boolean;
  spans: TraceSpan[];
}

export interface ChatResponse {
  session_id: string;
  session_revision: number;
  reply: string;
  citations: CitationItem[];
  pending_proposal: ProposalRow | null;
  security_alerts: SecurityAlert[];
  grounding_report: GroundingReport;
  trace: RunTrace;
  state_snapshot: StatePayload;
}

export interface RetryAttempt {
  attempt: number;
  status_code: number;
  outcome: string;
  backoff_ms: number;
}

export interface ConcurrentWorkerResult {
  worker: number;
  status: string;
  refund_id?: string;
  message?: string;
}

export type ConfirmStatus =
  | 'succeeded'
  | 'deduplicated'
  | 'compensated_and_escalated'
  | 'needs_ops_review'
  | 'stale_fence_rejected'
  | 'reconciled'
  | 'rejected'
  | 'conflict';

export interface ConfirmResponse {
  status: ConfirmStatus;
  message: string;
  receipt: Record<string, unknown> | null;
  attempts: RetryAttempt[];
  concurrent_results?: ConcurrentWorkerResult[];
  state_snapshot: StatePayload;
}

export interface RejectResponse {
  status: 'rejected';
  proposal_id: string;
  state_snapshot: StatePayload;
}

export interface LedgerVerifyResponse {
  valid: boolean;
  checked_entries: number;
  broken_seq: number | null;
  message: string;
}

export interface LedgerTamperResponse {
  tampered_seq: number;
  verify_result: {
    valid: boolean;
    broken_seq: number | null;
    message: string;
  };
  state_snapshot: StatePayload;
}

export interface ProofCategorySummary {
  name: string;
  passed: number;
  total: number;
}

export interface ProofSampleAttack {
  id: string;
  category: string;
  attack: string;
  blocked_by: string;
  passed: boolean;
}

export interface ProofRunResponse {
  passed: number;
  total: number;
  breaches: number;
  duration_ms: number;
  categories: ProofCategorySummary[];
  sample_attacks: ProofSampleAttack[];
  all_attacks?: ProofSampleAttack[];
}

export interface ChatTurnMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  presetLabel?: string;
  citations?: CitationItem[];
  pendingProposal?: ProposalRow | null;
  securityAlerts?: SecurityAlert[];
  groundingReport?: GroundingReport;
  traceId?: string;
  latencyMs?: number;
  tokens?: number;
  usdCost?: number;
  approvalResult?: ConfirmResponse | null;
  rejectedReason?: string | null;
}

export interface ChatSessionRecord {
  sessionId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatTurnMessage[];
}

export interface ConflictResolutionItem {
  winner_clause: string;
  overridden_clause: string;
  precedence_basis: string;
}

export interface DecisionProof {
  policy_version: string;
  policy_hash: string;
  kb_policy_digest: string;
  winning_rule: string;
  matched_rules: string[];
  overridden_rules: string[];
  conflict_resolutions: ConflictResolutionItem[];
}

export interface PolicyVerdict {
  eligible: boolean;
  decision: 'approved_for_proposal' | 'escalate' | 'denied';
  reason_code: string;
  subtotal_cents: number;
  restocking_fee_cents: number;
  net_refund_cents: number;
  fee_percent: number;
  refund_destination: 'original_payment' | 'store_credit';
  escalation_severity: string | null;
  applied_rules: string[];
  policy_citations: string[];
  policy_hash: string;
  decision_proof: DecisionProof | null;
  explanation: string;
}

export interface EvaluateDecisionResponse {
  decision_id: string;
  order_id: string;
  claim_reason: string;
  request_type: string;
  eval_latency_ms?: number;
  verdict: PolicyVerdict;
}

export interface DirectProposalResponse {
  status: string;
  verdict: PolicyVerdict | null;
  proposal: ProposalRow | null;
  escalation: EscalationRow | null;
  state_snapshot: StatePayload;
}

export interface LedgerAccountRow {
  account_code: string;
  account_type: string;
  currency: string;
  debits_pending: number;
  debits_posted: number;
  credits_pending: number;
  credits_posted: number;
  updated_at: string;
}

export interface DoubleEntryReport {
  valid: boolean;
  total_debits_pending: number;
  total_credits_pending: number;
  total_debits_posted: number;
  total_credits_posted: number;
  journal_entry_count: number;
  violations: string[];
  accounts: LedgerAccountRow[];
}

export interface ResolveEscalationResponse {
  escalation: EscalationRow;
  state_snapshot: StatePayload;
}
