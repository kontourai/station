/**
 * Wire shapes for reviewing, recalling and briefing from a person's private
 * memory (`/api/knowledge/memory/*`, behind the default-off `privateMemory` setting).
 *
 * These are Station's projection of the Knowledge Kit's memory-claim, routing
 * and review contracts, flattened so a client needs none of the Kit's types.
 * The Kit and Survey own what the words mean; this module only fixes how the
 * host reports them.
 */

/** Controls private memory for one chat. The chat transcript is kept in all modes. */
export const CHAT_MEMORY_MODES = ['normal', 'read-only', 'temporary'] as const;
export type ChatMemoryMode = (typeof CHAT_MEMORY_MODES)[number];

/** Normal starts use the ordinary send route and carry no memory override. */
export type InitialChatMemoryMode = Exclude<ChatMemoryMode, 'normal'>;

/** Both the update body and the confirmed setting for a recorded chat. */
export interface ChatMemorySettings {
  mode: ChatMemoryMode;
}

/** An explicit statement for review. A correction inherits its subject and topic on the host. */
export interface MemoryDraftRequest {
  requestKey: string;
  draft: { topic: string; value: string } | { replaces: string; value: string };
}

/** Why a change needs a person. One entry per routing rule that fired. */
export type MemoryRoutingReason =
  | 'contested-by-accumulation'
  | 'contradicted-by-verification'
  | 'consequential-supersession'
  | 'entity-identity-change'
  | 'low-extraction-agreement'
  | 'visibility-widening';

/** `unreviewed` is the label a claim keeps until a person decides it. */
export type MemoryReviewLabel =
  | 'unreviewed'
  | 'in-review'
  | 'confirmed'
  | 'corrected';

export type MemoryPosture =
  | 'stated'
  | 'proposed'
  | 'hypothetical'
  | 'retracted';

/** One piece of evidence for a claim: the words it came from. */
export interface MemorySourceExcerpt {
  ref: string;
  excerpt: string;
  observedAt: string;
}

/** A claim as a reader sees it, in the Kit's own display wording. */
export interface MemoryClaimView {
  claimId: string;
  /** The review item a decision on this claim is recorded against. */
  itemId: string;
  /** The Corpus proposal that holds the claim. */
  proposalId: string;
  /** Display-ready, beginning with posture and review label. */
  text: string;
  subject: string;
  property: string;
  value: string;
  posture: MemoryPosture;
  speaker: string;
  source: MemorySourceExcerpt;
}

/** A routed change waiting for a person, with what they need to decide it. */
export interface MemoryQueueItem {
  /** Survey review item name; the decision route is keyed by it. */
  itemId: string;
  /** One short question in the owner's words. */
  question: string;
  reasons: { rule: MemoryRoutingReason; plain: string }[];
  /** The new claim. */
  proposed: MemoryClaimView;
  /** The claim it conflicts with or replaces, when there is one. */
  current: MemoryClaimView | null;
  /** `pending` until a human decides; agent decisions only annotate. */
  status: 'pending' | 'decided';
  /** The standing human decision, when there is one. */
  decision: {
    outcome: MemoryDecisionOutcome;
    reviewerKind: MemoryReviewerKind;
    reviewedAt: string;
  } | null;
  /** Decisions by an agent or rule: shown, never promoting. */
  annotations: number;
  /** The owner repeated this routine after reviewing it. Export still requires consent. */
  canDraftSkill?: true;
}

export interface MemoryQueue {
  items: MemoryQueueItem[];
  /** Claims no rule flagged: recallable as `proposed` without any review. */
  recallableWithoutReview: number;
}

export type MemoryDecisionOutcome = 'accept' | 'correct' | 'reject' | 'hold';

/** `human` is attested by the host from the authenticated request; never sent. */
export type MemoryReviewerKind = 'human' | 'agent';

export interface MemoryDecisionRequest {
  outcome: MemoryDecisionOutcome;
  /** Required with `correct`: the value the reviewer says is right. */
  correctedValue?: string;
  rationale?: string;
  /** Workspace-relative files to fingerprint when the owner confirms this memory. */
  fileAnchors?: { projectSlug: string; paths: string[] };
}

export interface MemoryDecisionResult {
  itemId: string;
  outcome: MemoryDecisionOutcome;
  reviewerKind: MemoryReviewerKind;
  /** True only when a human decision changed what recall and the brief show. */
  promoted: boolean;
  reviewSeconds: number | null;
}

/** A related claim, in plain words, with where its review stands. */
export interface MemoryClaimRef {
  claimId: string;
  text: string;
  label: MemoryReviewLabel;
}

export interface MemoryRecallEntry extends MemoryClaimView {
  /** This host can stage a correction to this current, reviewed claim. */
  canCorrect?: boolean;
  fileWarnings?: string[];
  review: {
    label: MemoryReviewLabel;
    routing: 'not-evaluated' | 'uncontested' | 'routed';
    reasons: MemoryRoutingReason[];
  };
  /** Claims this one replaces, in plain words. */
  replaces: MemoryClaimRef[];
  /** Claims that replace this one. */
  replacedBy: MemoryClaimRef[];
  /** Other claims in the same slot that disagree with it. */
  conflictsWith: MemoryClaimRef[];
}

export interface MemoryRecall {
  query: string;
  entries: MemoryRecallEntry[];
  /** Claims left out because review rejected them or they could not be read. */
  withheld: number;
  /** Notes in the memory root that are not structured claims. */
  notes: { proposalId: string; title: string }[];
}

/** What deleting a memory does, for the question before it. */
export interface MemoryDeletionPreview {
  title: string;
  /** Goes with the confirmation: nothing is deleted if anything changed since. */
  revision: string;
  /** Titles of memories that rest only on this one. */
  alsoDeleted: string[];
  /** Titles of memories that rest on it and on something else. */
  kept: string[];
}

/** The background block a new session starts with. */
export interface MemoryBrief {
  /** Null when nothing qualified; no block is injected then. */
  text: string | null;
  entries: string[];
  bytes: number;
  budgetBytes: number;
  /** Eligible claims that did not fit the budget. */
  omitted: number;
}

/**
 * One change's journey, in the form the evals lane scores. `escaped` is not
 * here: whether a defect escaped is the evals lane's judgement, not the host's.
 */
export interface MemoryLineageMeasurement {
  lineageId: string;
  /** The producer run (sitting) this change came from. */
  runId: string;
  routed: boolean;
  rules: MemoryRoutingReason[];
  outcome: MemoryDecisionOutcome | 'pending' | 'not-routed';
  reviewerKind: MemoryReviewerKind | null;
  firstReviewedAt: string | null;
  /** Seconds from opening the item to submitting; null when not measured. */
  reviewSeconds: number | null;
}

/** The figures for one set of claims: all of them, or one producer run. */
export interface MemoryRunFigures {
  runId: string;
  claimsProposed: number;
  uncontested: number;
  routed: number;
  /** Null when there are no claims. */
  routedShare: number | null;
  routedByRule: Record<string, number>;
  reviewer: {
    decisions: number;
    confirmed: number;
    corrected: number;
    rejected: number;
    held: number;
    pending: number;
    annotated: number;
    defectsCaught: number;
  };
  reviewSeconds: number | null;
  reviewTimedDecisions: number;
  reviewMinutes: number | null;
}

/**
 * The record the evals lane scores. The top level covers every claim in the
 * memory root; `runs` has one entry per producer run (sitting), so a run can be
 * compared with another.
 */
export interface MemoryMeasurement extends MemoryRunFigures {
  schema: 'station.memory-measurement/1';
  generatedAt: string;
  runs: (MemoryRunFigures & { firstProposedAt: string | null })[];
  lineages: MemoryLineageMeasurement[];
}
