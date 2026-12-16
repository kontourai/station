import { createHash } from 'node:crypto';
import {
  type MemoryClaim,
  memoryClaim,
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

export class MemoryDraftConflictError extends Error {}

/** Only a live, accepted, person-authored chat turn can supply this. */
export interface ChatDraftSource {
  sessionId: string;
  turnId: string;
  excerpt: string;
}

export function draftRef(owner: string, key: string) {
  return `station:memory:${createHash('sha256')
    .update(JSON.stringify([owner, key]))
    .digest('hex')}`;
}

/** The submitted statement itself is the evidence. There was no extraction run. */
export function draftClaim(
  owner: string,
  input: MemoryDraftRequest,
  observedAt: string,
  previous?: MemoryClaim,
  chat?: ChatDraftSource,
) {
  const { draft, requestKey } = input;
  const excerpt = chat?.excerpt ?? draft.value;
  const property = 'topic' in draft ? draft.topic : previous?.property;
  if (!property || ('replaces' in draft && previous?.id !== draft.replaces))
    throw new MemoryDraftConflictError();
  return memoryClaim({
    subject: previous?.subject ?? { type: 'person', id: 'self', label: 'Me' },
    property,
    claimType: previous?.claimType ?? 'fact',
    ...(previous?.qualifiers ? { qualifiers: previous.qualifiers } : {}),
    value: draft.value,
    speaker: 'user',
    source: {
      ref: draftRef(owner, requestKey),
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

export function draftCandidate(claim: MemoryClaim, chat?: ChatDraftSource) {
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
