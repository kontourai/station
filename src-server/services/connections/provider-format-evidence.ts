/**
 * What a format check saw of an address, kept with the provider it was asked of.
 *
 * The answers describe one configuration: an address, the format the person
 * named for it, and the key that was sent. The record carries the first two and
 * the provider's credential revision, so a reader can tell whether it still
 * describes the provider it sits on, and an edit that changes any of them
 * retires the answers without anyone having to remember to clear them.
 *
 * The credential revision is a random id Station mints whenever a provider's
 * key changes ({@link settleCredentialRevision}). It is not computed from the
 * key, so nothing stored with the answers can be used to test a guess at it:
 * the record holds no key, no hash of one and no digest a reader could reuse.
 *
 * The record is Station's own. A client never writes it: the provider routes
 * strip it from what they send and from what they accept, and the service puts
 * it back from what it observed.
 */
import { randomUUID } from 'node:crypto';
import type {
  ProviderApiFormat,
  ProviderFormatAnswer,
} from '@kontourai/station-contracts/tool';

/** The key a provider's config keeps its stored answers under. */
export const FORMAT_EVIDENCE_FIELD = 'formatEvidence';

/** The key a provider's config keeps its credential revision under. */
const CREDENTIAL_REVISION_FIELD = 'credentialRevision';

type Answers = Record<ProviderApiFormat, ProviderFormatAnswer>;

interface StoredFormatEvidence {
  formats: Answers;
  checkedAt: string;
  /** The address the answers were asked of, as the check normalised it. */
  address: string;
  /** What the person named: `detect`, `openai`, `anthropic`, or nothing. */
  apiFormat: string;
  /** The provider's credential revision when the answers were taken. */
  credentialRevision: string;
}

function isAnswer(value: unknown): value is ProviderFormatAnswer {
  return (
    value === 'answers' || value === 'does-not-answer' || value === 'unknown'
  );
}

function addressOf(config: Record<string, unknown>): string {
  return typeof config.baseUrl === 'string'
    ? config.baseUrl.trim().replace(/\/+$/, '')
    : '';
}

function apiFormatOf(config: Record<string, unknown>): string {
  return typeof config.apiFormat === 'string' ? config.apiFormat : '';
}

function keyOf(config: Record<string, unknown>): string {
  return typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
}

/**
 * A provider's credential revision. A provider with no key has its own value,
 * so answers taken with a key never describe the same provider with it cleared.
 */
function revisionOf(config: Record<string, unknown>): string {
  if (!keyOf(config)) return 'none';
  const revision = config[CREDENTIAL_REVISION_FIELD];
  return typeof revision === 'string' ? revision : '';
}

/** The config a provider's answers were asked of, without its stored answers. */
export function withoutFormatEvidence(
  config: Record<string, unknown>,
): Record<string, unknown> {
  if (!(FORMAT_EVIDENCE_FIELD in config)) return config;
  const { [FORMAT_EVIDENCE_FIELD]: _evidence, ...rest } = config;
  return rest;
}

/**
 * The config as a client may see it: neither the stored answers nor the
 * credential revision, which are Station's own records about the provider.
 */
export function withoutStationRecords(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const {
    [FORMAT_EVIDENCE_FIELD]: _evidence,
    [CREDENTIAL_REVISION_FIELD]: _revision,
    ...rest
  } = config;
  return rest;
}

/**
 * The config with its credential revision settled against the config it
 * replaces. The revision moves exactly when the key does:
 *
 * - no key, no revision;
 * - the same key keeps the revision it had;
 * - a key that is new, or a key that has no revision yet, gets a revision
 *   Station has just minted, or the one Station minted for it earlier in the
 *   same write.
 *
 * A client never supplies one: the routes strip it from what they accept.
 */
export function settleCredentialRevision(
  previous: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const { [CREDENTIAL_REVISION_FIELD]: carried, ...rest } = next;
  if (!keyOf(next)) return rest;
  const before = previous?.[CREDENTIAL_REVISION_FIELD];
  if (
    previous &&
    keyOf(previous) === keyOf(next) &&
    typeof before === 'string' &&
    before
  )
    return { ...rest, [CREDENTIAL_REVISION_FIELD]: before };
  const minted =
    typeof carried === 'string' && carried && carried !== before
      ? carried
      : randomUUID();
  return { ...rest, [CREDENTIAL_REVISION_FIELD]: minted };
}

/** What a client sent as a revision never counts: the record's own is put back. */
export function withoutCredentialRevision(
  config: Record<string, unknown>,
): Record<string, unknown> {
  if (!(CREDENTIAL_REVISION_FIELD in config)) return config;
  const { [CREDENTIAL_REVISION_FIELD]: _revision, ...rest } = config;
  return rest;
}

function parse(value: unknown): StoredFormatEvidence | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { formats, checkedAt, address, apiFormat, credentialRevision } =
    value as Record<string, unknown>;
  if (!formats || typeof formats !== 'object') return undefined;
  const answers = formats as Record<string, unknown>;
  const chat = answers['openai-chat'];
  const responses = answers['openai-responses'];
  const messages = answers['anthropic-messages'];
  if (!isAnswer(chat) || !isAnswer(responses) || !isAnswer(messages))
    return undefined;
  if (
    typeof checkedAt !== 'string' ||
    typeof address !== 'string' ||
    typeof apiFormat !== 'string' ||
    typeof credentialRevision !== 'string'
  )
    return undefined;
  return {
    formats: {
      'openai-chat': chat,
      'openai-responses': responses,
      'anthropic-messages': messages,
    },
    checkedAt,
    address,
    apiFormat,
    credentialRevision,
  };
}

/** The answers a record holds, when it still describes this configuration. */
export function readFormatEvidence(
  config: Record<string, unknown>,
): { formats: Answers; checkedAt: string } | undefined {
  const stored = parse(config[FORMAT_EVIDENCE_FIELD]);
  if (
    !stored ||
    stored.address !== addressOf(config) ||
    stored.apiFormat !== apiFormatOf(config) ||
    stored.credentialRevision !== revisionOf(config)
  )
    return undefined;
  return { formats: stored.formats, checkedAt: stored.checkedAt };
}

/** Whether two configs are the same address, named format and key. */
export function sameFormatConfiguration(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): boolean {
  return (
    addressOf(left) === addressOf(right) &&
    apiFormatOf(left) === apiFormatOf(right) &&
    keyOf(left) === keyOf(right)
  );
}

/**
 * Whether a provider as stored now is still the one a check was asked of: the
 * same address, named format and key, and, when the asked copy carried a
 * credential revision, that same revision. A copy that carried none was read
 * before any revision was minted, so the one the stored record has since taken
 * is not a change of key.
 */
export function stillTheCheckedConfiguration(
  asked: Record<string, unknown>,
  stored: Record<string, unknown>,
): boolean {
  if (!sameFormatConfiguration(asked, stored)) return false;
  const askedRevision = revisionOf(asked);
  return askedRevision === '' || askedRevision === revisionOf(stored);
}

/** The record for answers asked of exactly this configuration. */
export function buildFormatEvidence(
  config: Record<string, unknown>,
  formats: Answers,
  checkedAt: string,
): StoredFormatEvidence {
  return {
    formats: {
      'openai-chat': formats['openai-chat'],
      'openai-responses': formats['openai-responses'],
      'anthropic-messages': formats['anthropic-messages'],
    },
    checkedAt,
    address: addressOf(config),
    apiFormat: apiFormatOf(config),
    credentialRevision: revisionOf(config),
  };
}

/**
 * The config with its stored answers kept only if they still describe it. Used
 * wherever a config is rebuilt from a client's edit, so a change to the address,
 * the named format or the key leaves no stale answers behind.
 */
export function retainFormatEvidence(
  config: Record<string, unknown>,
  stored: unknown,
): Record<string, unknown> {
  const own = withoutFormatEvidence(config);
  if (stored === undefined) return own;
  const candidate = { ...own, [FORMAT_EVIDENCE_FIELD]: stored };
  return readFormatEvidence(candidate) ? candidate : own;
}
