/**
 * What a format check saw of an address, kept with the provider it was asked of.
 *
 * The answers describe one configuration: an address, the format the person
 * named for it, and the key that was sent. The record carries those three, so
 * a reader can tell whether it still describes the provider it sits on, and an
 * edit that changes any of them retires the answers without anyone having to
 * remember to clear them. The key is never stored, and neither is a hash a
 * reader could reuse: the marker is a keyed digest with a salt of its own,
 * cut short enough that it could not be worked back to the key, and good for
 * only one thing, telling "the same key" from "another key".
 *
 * The record is Station's own. A client never writes it: the provider routes
 * strip it from what they send and from what they accept, and the service puts
 * it back from what it observed.
 */
import { createHmac, randomBytes } from 'node:crypto';
import type {
  ProviderApiFormat,
  ProviderFormatAnswer,
} from '@kontourai/station-contracts/tool';

/** The key a provider's config keeps its stored answers under. */
export const FORMAT_EVIDENCE_FIELD = 'formatEvidence';

type Answers = Record<ProviderApiFormat, ProviderFormatAnswer>;

interface StoredFormatEvidence {
  formats: Answers;
  checkedAt: string;
  /** The address the answers were asked of, as the check normalised it. */
  address: string;
  /** What the person named: `detect`, `openai`, `anthropic`, or nothing. */
  apiFormat: string;
  keySalt: string;
  keyMarker: string;
}

const ANSWERS: readonly ProviderFormatAnswer[] = [
  'answers',
  'does-not-answer',
  'unknown',
];
const FORMATS: readonly ProviderApiFormat[] = [
  'openai-chat',
  'openai-responses',
  'anthropic-messages',
];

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

function markerFor(salt: string, key: string): string {
  return key
    ? createHmac('sha256', salt).update(key).digest('hex').slice(0, 16)
    : 'none';
}

/** The config a provider's answers were asked of, without its stored answers. */
export function withoutFormatEvidence(
  config: Record<string, unknown>,
): Record<string, unknown> {
  if (!(FORMAT_EVIDENCE_FIELD in config)) return config;
  const { [FORMAT_EVIDENCE_FIELD]: _evidence, ...rest } = config;
  return rest;
}

function parse(value: unknown): StoredFormatEvidence | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const formats = record.formats as Record<string, unknown> | undefined;
  if (!formats || typeof formats !== 'object') return undefined;
  for (const format of FORMATS) {
    if (!ANSWERS.includes(formats[format] as ProviderFormatAnswer))
      return undefined;
  }
  if (
    typeof record.checkedAt !== 'string' ||
    typeof record.address !== 'string' ||
    typeof record.apiFormat !== 'string' ||
    typeof record.keySalt !== 'string' ||
    typeof record.keyMarker !== 'string'
  )
    return undefined;
  return record as unknown as StoredFormatEvidence;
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
    stored.keyMarker !== markerFor(stored.keySalt, keyOf(config))
  )
    return undefined;
  return { formats: stored.formats, checkedAt: stored.checkedAt };
}

/** The record for answers asked of exactly this configuration. */
export function buildFormatEvidence(
  config: Record<string, unknown>,
  formats: Answers,
  checkedAt: string,
): StoredFormatEvidence {
  const keySalt = randomBytes(8).toString('hex');
  return {
    formats: {
      'openai-chat': formats['openai-chat'],
      'openai-responses': formats['openai-responses'],
      'anthropic-messages': formats['anthropic-messages'],
    },
    checkedAt,
    address: addressOf(config),
    apiFormat: apiFormatOf(config),
    keySalt,
    keyMarker: markerFor(keySalt, keyOf(config)),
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
