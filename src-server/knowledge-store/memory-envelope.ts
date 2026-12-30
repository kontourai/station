import {
  assertMemoryClaim,
  type MemoryAgreement,
  type MemoryClaim,
} from '@kontourai/flow-agents/memory-claims';

/**
 * Replacing something Station remembers is always a person's decision. The Kit
 * routes a replacement only for properties or subject types the host lists, and
 * lists none by default; `*` lists them all.
 */
export const ROUTING_POLICY = {
  consequential: { properties: ['*'], subjectTypes: [] },
};

/**
 * A distilled claim travels in a Corpus create proposal as one JSON envelope
 * (Flow Agents version 1.2). New operator drafts use the published encoder.
 * For compatibility with existing producers this reader requires only the
 * fields the host uses:
 *
 * - the claim must pass the Kit's own `assertMemoryClaim`, which recomputes the
 *   content-addressed id, so an edited body is refused;
 * - agreement must be absent or two non-negative integers.
 *
 * The routing decision stored in the envelope is not used at all. It was made
 * against whatever the store held at proposal time, so Station routes again
 * against the store as it is now. Nothing in the envelope says who could see the
 * source: that comes from the root's owner (see `MemoryReviewService`), because
 * a decision that recomputes proves only that it is self-consistent.
 */
export const MEMORY_CLAIM_CATEGORY = 'memory.claim';
const ENVELOPE_VERSION = '1.2';
/** Same ceiling as the Kit's writer, so an honest envelope always fits. */
const MAX_ENVELOPE_BYTES = 4 * 1024 * 1024;

export interface DecodedMemoryEnvelope {
  claim: MemoryClaim;
  agreement: MemoryAgreement | null;
  /** The producer's run: the sitting the claim was distilled from. */
  sittingId: string | null;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

export function decodeMemoryEnvelope(
  body: unknown,
): DecodedMemoryEnvelope | null {
  if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_ENVELOPE_BYTES)
    return null;
  try {
    const value = JSON.parse(body) as Record<string, unknown> | null;
    if (!value || typeof value !== 'object' || value.dream !== ENVELOPE_VERSION)
      return null;
    assertMemoryClaim(value.claim);
    const agreement = value.agreement as Record<string, unknown> | null;
    if (agreement !== null && agreement !== undefined) {
      if (!isCount(agreement.passes) || !isCount(agreement.agreeing))
        return null;
    }
    const claim = value.claim as MemoryClaim;
    const sitting = value.sitting as { id?: unknown } | null | undefined;
    return {
      claim,
      agreement: (agreement ?? null) as MemoryAgreement | null,
      sittingId:
        typeof sitting?.id === 'string' && sitting.id ? sitting.id : null,
    };
  } catch {
    return null;
  }
}

/** The claim a body names, also when this version can't read the rest of it. */
export function namedInEnvelope(body: unknown): string | undefined {
  if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_ENVELOPE_BYTES)
    return undefined;
  try {
    const id = (JSON.parse(body) as { claim?: { id?: unknown } } | null)?.claim
      ?.id;
    return typeof id === 'string' && id ? id : undefined;
  } catch {
    return undefined;
  }
}
