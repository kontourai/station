import type { MemoryClaim } from '@kontourai/flow-agents/memory-claims';
import {
  buildMemoryReviewItem,
  type MemoryRoutingDecision,
  memoryReviewerKind,
  memoryReviewOutcome,
  type presentMemoryClaims,
} from '@kontourai/flow-agents/memory-routing';
import type {
  MemoryClaimView,
  MemoryDecisionOutcome,
  MemoryQueue,
  MemoryQueueItem,
  MemoryRoutingReason,
} from '@kontourai/station-contracts/knowledge-memory';
import type { ReviewDecision } from '@kontourai/survey';

/** Words a person sees for each routing rule. The Kit owns the rule; the host owns the wording. */
const REASON_PLAIN: Record<MemoryRoutingReason, string> = {
  'contested-by-accumulation':
    'It disagrees with something already remembered.',
  'contradicted-by-verification': 'A check found it does not hold.',
  'consequential-supersession': 'It replaces something that matters.',
  'entity-identity-change': 'It may be about the same thing as another memory.',
  'low-extraction-agreement': 'Station wasn’t sure what was said.',
  'visibility-widening':
    'It would be shown to more people than its source was.',
};

/** One short question per leading reason, in the owner's words. */
const QUESTION: Record<MemoryRoutingReason, string> = {
  'contested-by-accumulation': 'Which version should Station remember?',
  'contradicted-by-verification': 'Is this still true?',
  'consequential-supersession': 'Should this replace what Station remembers?',
  'entity-identity-change': 'Are these the same thing?',
  'low-extraction-agreement': 'Did Station read this correctly?',
  'visibility-widening': 'Should more people see this?',
};

export interface LoadedClaim {
  proposalId: string;
  claim: MemoryClaim;
  agreement: { passes: number; agreeing: number } | null;
  proposedAt: string;
  itemName: string;
  sittingId: string | null;
  /** Every Session it was proposed from; one memory can come from several. */
  sessionIds: string[];
  decision: MemoryRoutingDecision | null;
}

export interface MemoryReviewProjection {
  claims: LoadedClaim[];
  decisions: ReviewDecision[];
  presented: Map<
    string,
    ReturnType<typeof presentMemoryClaims>['presented'][number]
  >;
}

const valueText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

export const instant = (text: string | undefined): number => {
  const ms = text === undefined ? Number.NaN : Date.parse(text);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
};

/** The latest human decision for an item, by instant; an agent's never stands. */
export function standingHumanDecision(
  decisions: readonly ReviewDecision[],
  itemName: string,
): ReviewDecision | undefined {
  let standing: ReviewDecision | undefined;
  for (const decision of decisions) {
    if (decision.spec.reviewItemName !== itemName) continue;
    if (memoryReviewerKind(decision) !== 'human') continue;
    if (
      !standing ||
      instant(decision.spec.reviewedAt) >= instant(standing.spec.reviewedAt)
    )
      standing = decision;
  }
  return standing;
}

export const OUTCOME_OF: Record<string, MemoryDecisionOutcome> = {
  confirmed: 'accept',
  corrected: 'correct',
  rejected: 'reject',
  held: 'hold',
};

export function memoryClaimView(
  snapshot: MemoryReviewProjection,
  entry: LoadedClaim,
): MemoryClaimView {
  const presented = snapshot.presented.get(entry.claim.id);
  return {
    claimId: entry.claim.id,
    itemId: entry.itemName,
    proposalId: entry.proposalId,
    text:
      presented?.text ??
      `[${entry.claim.posture}] ${valueText(entry.claim.value)}`,
    subject: entry.claim.subject.label ?? entry.claim.subject.id,
    property: entry.claim.property,
    value: valueText(presented?.value ?? entry.claim.value),
    posture: entry.claim.posture,
    speaker: entry.claim.speaker,
    source: {
      ref: entry.claim.source.ref,
      excerpt: entry.claim.source.excerpt,
      observedAt: entry.claim.source.observedAt,
    },
  };
}

export function memoryReviewQueue(
  snapshot: MemoryReviewProjection,
  skills?: {
    repeated: Readonly<Record<string, string>>;
    current: ReadonlySet<string>;
  },
): MemoryQueue {
  const byId = new Map(snapshot.claims.map((entry) => [entry.claim.id, entry]));
  const items: MemoryQueueItem[] = [];
  let recallableWithoutReview = 0;
  for (const entry of snapshot.claims) {
    const decision = entry.decision;
    if (decision?.outcome !== 'routed') {
      if (decision && !snapshot.presented.has(entry.claim.id)) continue;
      if (
        decision &&
        snapshot.presented.get(entry.claim.id)?.review.label === 'unreviewed'
      )
        recallableWithoutReview += 1;
      continue;
    }
    // The item is the Survey object a decision is recorded against; a decision that
    // cannot become one (the Kit refuses it) is not shown rather than shown half-built.
    let item: ReturnType<typeof buildMemoryReviewItem>;
    try {
      item = buildMemoryReviewItem(decision);
    } catch {
      continue;
    }
    if (!item) continue;
    const input = decision.input;
    if (input.type !== 'claim') continue;
    const against = new Set([
      // Surface's projection names `candidateClaimIds`. Without one (Station does not hold
      // the custody it needs, so the Kit reports "not-evaluated") the Kit names `peers`.
      ...decision.reasons.flatMap((reason) =>
        [
          ...((reason.detail.candidateClaimIds as string[] | undefined) ?? []),
          ...((reason.detail.peers as string[] | undefined) ?? []),
        ].filter((id) => id !== entry.claim.id),
      ),
      ...(entry.claim.supersedes ?? []).map((edge) => edge.claimId),
    ]);
    const rival =
      input.current.find((claim) =>
        entry.claim.supersedes?.some((edge) => edge.claimId === claim.id),
      ) ?? input.current.find((claim) => against.has(claim.id));
    const rivalEntry = rival ? byId.get(rival.id) : undefined;
    const standing = standingHumanDecision(snapshot.decisions, entry.itemName);
    const annotations = snapshot.decisions.filter(
      (candidate) =>
        candidate.spec.reviewItemName === entry.itemName &&
        memoryReviewerKind(candidate) !== 'human',
    ).length;
    const rules = decision.reasons.map(
      (reason) => reason.rule as MemoryRoutingReason,
    );
    const explicit = entry.claim.source.ref.startsWith('station:memory:');
    items.push({
      itemId: entry.itemName,
      question:
        explicit && rules[0] === 'low-extraction-agreement'
          ? 'Remember this for new chats?'
          : (QUESTION[rules[0] as MemoryRoutingReason] ??
            'Should Station remember this?'),
      reasons: rules.map((rule) => ({
        rule,
        plain:
          explicit && rule === 'low-extraction-agreement'
            ? 'Check the wording before adding it to new chats.'
            : REASON_PLAIN[rule],
      })),
      proposed: memoryClaimView(snapshot, entry),
      current: rivalEntry ? memoryClaimView(snapshot, rivalEntry) : null,
      // "Not sure" leaves the question open: the person can still decide it.
      status:
        standing && memoryReviewOutcome(standing, entry.itemName) !== 'held'
          ? 'decided'
          : 'pending',
      decision: standing
        ? {
            outcome: OUTCOME_OF[
              memoryReviewOutcome(standing, entry.itemName)
            ] as MemoryDecisionOutcome,
            reviewerKind: 'human',
            reviewedAt: standing.spec.reviewedAt ?? '',
          }
        : null,
      ...(standing &&
      skills &&
      skills.repeated[entry.itemName] === standing.metadata.name &&
      skills.current.has(entry.claim.id)
        ? { canDraftSkill: true as const }
        : {}),
      annotations,
    });
  }
  // Pending first, then newest decisions.
  items.sort(
    (a, b) =>
      Number(a.status === 'decided') - Number(b.status === 'decided') ||
      instant(b.proposed.source.observedAt) -
        instant(a.proposed.source.observedAt),
  );
  return { items, recallableWithoutReview };
}
