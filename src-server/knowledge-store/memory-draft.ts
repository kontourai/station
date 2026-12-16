import { createHash } from 'node:crypto';
import {
  foldMemoryText,
  type MemoryClaim,
  memoryClaim,
  memorySlotKey,
  memoryValuesEqual,
} from '@kontourai/flow-agents/memory-claims';
import {
  encodeEnvelope,
  MEMORY_CATEGORY,
  titleFor,
  visibilityKey,
} from '@kontourai/flow-agents/memory-envelope';
import { routeMemoryChange } from '@kontourai/flow-agents/memory-routing';
import type { MemoryDraftRequest } from '@kontourai/station-contracts/knowledge-memory';

import { ROUTING_POLICY } from './memory-envelope.js';
import {
  type LoadedClaim,
  type MemoryReviewProjection,
  standingHumanDecision,
} from './memory-review-queue.js';
import type { MemoryReviewState } from './memory-review-store.js';

export class MemoryDraftConflictError extends Error {}

/** Only a live, accepted, person-authored chat turn can supply this. */
export interface ChatDraftSource {
  kind: 'fact' | 'correction' | 'routine' | 'preference';
  sessionId: string;
  turnId: string;
  excerpt: string;
}

function draftRef(owner: string, key: string) {
  return `station:memory:${createHash('sha256')
    .update(JSON.stringify([owner, key]))
    .digest('hex')}`;
}

/** The submitted statement itself is the evidence. There was no extraction run. */
function draftClaim(
  owner: string,
  input: MemoryDraftRequest,
  observedAt: string,
  previous?: MemoryClaim,
  chat?: ChatDraftSource,
) {
  const { draft, requestKey } = input;
  const excerpt = chat?.excerpt ?? draft.value;
  const property =
    previous?.property ?? ('topic' in draft ? draft.topic : undefined);
  const ref = draftRef(owner, requestKey);
  // Each independent routine or preference has its own correction lineage.
  const qualifiers =
    previous?.qualifiers ??
    (chat?.kind === 'routine' || chat?.kind === 'preference'
      ? { entry: ref }
      : undefined);
  if (!property || ('replaces' in draft && previous?.id !== draft.replaces))
    throw new MemoryDraftConflictError();
  return memoryClaim({
    subject: previous?.subject ?? { type: 'person', id: 'self', label: 'Me' },
    property,
    claimType: previous?.claimType ?? 'fact',
    ...(qualifiers ? { qualifiers } : {}),
    value: draft.value,
    speaker: 'user',
    source: {
      ref,
      locator: `chars:0-${excerpt.length}`,
      excerpt,
      observedAt,
      role: 'user',
    },
    posture: 'stated',
    visibility: { kind: 'restricted', audiences: [owner] },
    ...(previous
      ? {
          supersedes: [
            {
              claimId: previous.id,
              kind: 'correction',
              reason: 'Owner submitted a correction.',
            },
          ],
        }
      : {}),
  });
}

function draftCandidate(claim: MemoryClaim, chat?: ChatDraftSource) {
  // Refer to the previous claim by id alone. Embedding its text in the new
  // proposal would leave a second copy behind when the original is erased.
  const decision = routeMemoryChange(
    {
      type: 'claim',
      claim,
      agreement: null,
      sourceVisibility: claim.visibility,
    },
    ROUTING_POLICY,
  );
  const body = encodeEnvelope({
    plan: [{ claim, agreement: null, project: null }],
    index: 0,
    decision,
    sitting: {
      id: claim.source.ref,
      contentHash: `sha256:${createHash('sha256').update(claim.source.excerpt).digest('hex')}`,
      visibilityKey: visibilityKey(claim.visibility),
    },
  });
  return {
    type: 'raw' as const,
    title: titleFor(claim),
    category: MEMORY_CATEGORY,
    body,
    provenance: {
      agent: 'station.private-memory',
      ...(chat
        ? {
            session_id: chat.sessionId,
            source_refs: [
              {
                kind: 'session-transcript' as const,
                harness: 'station',
                session_id: chat.sessionId,
                transcript_ref: chat.turnId,
                sitting_id: claim.source.ref,
              },
            ],
          }
        : {}),
    },
  };
}

interface DraftSnapshot extends MemoryReviewProjection {
  owner: string;
  state: MemoryReviewState;
}

function personalEntry(
  snapshot: DraftSnapshot,
  { claim, itemName }: LoadedClaim,
) {
  return (
    claim.subject.type === 'person' &&
    claim.subject.id === 'self' &&
    claim.speaker === 'user' &&
    claim.source.role === 'user' &&
    claim.claimType === 'fact' &&
    claim.source.ref.startsWith('station:memory:') &&
    claim.visibility?.kind === 'restricted' &&
    claim.visibility.audiences.length === 1 &&
    claim.visibility.audiences[0] === snapshot.owner &&
    !snapshot.state.projectIds?.[itemName] &&
    !snapshot.state.fileAnchors?.[itemName]
  );
}

function sameText(current: unknown, value: string) {
  return (
    typeof current === 'string' &&
    foldMemoryText(current) === foldMemoryText(value)
  );
}

/** Resolve against the owner's current choices under the same lock as a decision. */
export function resolveMemoryDraft(
  snapshot: DraftSnapshot,
  input: MemoryDraftRequest,
  now: () => Date,
  correctionTargets: () => ReadonlySet<string>,
  chat?: ChatDraftSource,
) {
  const { owner } = snapshot;
  const ref = draftRef(owner, input.requestKey);
  const replay = snapshot.claims.find(({ claim }) => claim.source.ref === ref);
  const { draft } = input;
  const replaces =
    'replaces' in draft
      ? draft.replaces
      : chat?.kind === 'correction'
        ? replay?.claim.supersedes?.[0]?.claimId
        : undefined;
  const targets =
    !replay && (replaces || chat?.kind === 'correction')
      ? correctionTargets()
      : undefined;
  let previous = replaces
    ? snapshot.claims.find(({ claim }) => claim.id === replaces)?.claim
    : undefined;
  if (!replay && chat?.kind === 'correction' && 'topic' in draft) {
    const matches = snapshot.claims.filter(
      (entry) =>
        targets?.has(entry.claim.id) &&
        personalEntry(snapshot, entry) &&
        !Object.keys(entry.claim.qualifiers ?? {}).length &&
        sameText(entry.claim.property, draft.topic),
    );
    previous = matches[0]?.claim;
    if (
      matches.length !== 1 ||
      !previous ||
      sameText(snapshot.presented.get(previous.id)?.value, draft.value)
    )
      throw new MemoryDraftConflictError();
  }
  if (
    !replay &&
    (chat?.kind === 'routine' || chat?.kind === 'preference') &&
    'topic' in draft
  ) {
    const duplicate = snapshot.claims.find(
      (entry) =>
        personalEntry(snapshot, entry) &&
        entry.claim.property === draft.topic &&
        entry.claim.qualifiers?.entry &&
        Object.keys(entry.claim.qualifiers).length === 1 &&
        sameText(snapshot.presented.get(entry.claim.id)?.value, draft.value),
    );
    if (duplicate) {
      const decision = standingHumanDecision(
        snapshot.decisions,
        duplicate.itemName,
      );
      if (
        chat.kind !== 'routine' ||
        !decision ||
        !correctionTargets().has(duplicate.claim.id)
      )
        throw new MemoryDraftConflictError();
      return {
        repeated: {
          itemName: duplicate.itemName,
          decisionId: decision.metadata.name,
          proposalId: duplicate.proposalId,
        },
      };
    }
  }
  // Rebuild with the original time, even after review or restart. Corpus
  // compares the entire candidate for a keyed retry and rejects edits.
  const claim = draftClaim(
    owner,
    input,
    replay?.claim.source.observedAt ?? now().toISOString(),
    previous,
    chat,
  );
  if (replay && replay.claim.id !== claim.id)
    throw new MemoryDraftConflictError();
  if (!replay) {
    if (previous) {
      if (
        !targets?.has(previous.id) ||
        memoryValuesEqual(
          snapshot.presented.get(previous.id)?.value,
          draft.value,
        )
      )
        throw new MemoryDraftConflictError();
    } else if (
      snapshot.claims.some(
        (entry) =>
          snapshot.presented.has(entry.claim.id) &&
          memorySlotKey(entry.claim) === memorySlotKey(claim),
      )
    ) {
      throw new MemoryDraftConflictError();
    }
  }
  return { candidate: draftCandidate(claim, chat), claim };
}
