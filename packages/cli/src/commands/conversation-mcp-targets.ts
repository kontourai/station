import { PAIRING_SCOPE_ORCHESTRATION_OPERATE } from '@kontourai/station-contracts/environment-security';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import {
  cliRequestScope,
  optionalValueFlag,
  type ParsedCoreArgs,
  requestJson,
} from './core-api.js';
import {
  getProfileCredentialStore,
  isCredentialTransportAllowed,
} from './profile-credentials.js';
import { findProfile } from './profile-store.js';

export interface ConversationTarget {
  stationId: string;
  base: string;
  access: 'read-only' | 'control';
}

function invalid(): never {
  throw new Error(
    'Use serve --station=<paired profile> [--access=read-only|control] [--include=<profile>:read-only|control]. Pair a separate device first. Use up to eight distinct HTTPS or IP-literal loopback Stations.',
  );
}

export function bindConversationTargets(
  apiBase: string,
  parsed: ParsedCoreArgs,
): ConversationTarget[] {
  const first = optionalValueFlag(parsed, 'station');
  const access = optionalValueFlag(parsed, 'access') ?? 'read-only';
  const extra = parsed.repeatedFlags.include ?? [];
  if (
    !first ||
    parsed.positionals.length !== 1 ||
    extra.length > 7 ||
    Object.keys(parsed.flags).some((key) =>
      key === 'include'
        ? typeof parsed.flags.include !== 'string'
        : !['station', 'access'].includes(key) ||
          parsed.repeatedFlags[key]?.length !== 1,
    )
  )
    invalid();

  const origins = new Set<string>();
  const names = new Set<string>();
  const refs = new Set<string>();
  const profiles = [
    [first, access],
    ...extra.map((value) => value.split(':')),
  ].map((parts, index) => {
    const [stationId, mode] = parts;
    if (
      parts.length !== 2 ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(stationId) ||
      names.has(stationId.toLowerCase()) ||
      (mode !== 'read-only' && mode !== 'control')
    )
      invalid();
    const profile = findProfile(stationId);
    if (
      !profile ||
      profile.localService ||
      profile.relayRoute ||
      !profile.credentialRef?.id.startsWith('pairing:') ||
      refs.has(profile.credentialRef.id)
    )
      invalid();
    const base = profile.endpoint;
    if (
      (index === 0 && base !== apiBase) ||
      new URL(base).origin !== base ||
      !isCredentialTransportAllowed(base) ||
      origins.has(base)
    )
      invalid();
    names.add(stationId.toLowerCase());
    origins.add(base);
    refs.add(profile.credentialRef.id);
    return {
      target: { stationId, base, access: mode } satisfies ConversationTarget,
      ref: profile.credentialRef,
    };
  });

  // One immutable binding per origin, including during concurrent searches.
  const bindings = new Map(
    profiles.map(({ target, ref }) => {
      const credential = getProfileCredentialStore().get(ref);
      if (!credential)
        throw new Error(
          'Pair this device again. Its Station credential is missing.',
        );
      return [
        target.base,
        {
          credential,
          origin: target.base,
          requestAuthority: {
            ...cliRequestScope(target.base),
            isCurrent: () => true,
          },
        },
      ] as const;
    }),
  );
  setClientCredentialResolver((selector) => {
    const binding = selector && bindings.get(new URL(selector.url).origin);
    if (!binding) throw new Error('Unknown Station origin.');
    return binding;
  });
  return profiles.map(({ target }) => target);
}

/**
 * Current Stations omit the retired switch. An older Station can still
 * withdraw access between calls, including after stdio has opened.
 */
export async function conversationEnabled(base: string, signal: AbortSignal) {
  const previews = await requestJson<Array<{ id: string; enabled: boolean }>>(
    base,
    '/api/feature-previews',
    {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      redirect: 'error',
    },
  );
  if (!Array.isArray(previews)) return false;
  const legacyChoices = new Map(
    previews.map(({ id, enabled }) => [id, enabled === true]),
  );
  return legacyChoices.get('conversation-mcp') ?? true;
}

/** The launch option caps access. Only a current device observation can enable writes. */
export async function conversationAccess(
  target: ConversationTarget,
  signal: AbortSignal,
): Promise<ConversationTarget['access']> {
  if (target.access === 'read-only') return 'read-only';
  try {
    const { grant } = await getAuthorityObservation(target.base, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      redirect: 'error',
      maxResponseBytes: 64 * 1024,
      requestScope: cliRequestScope(target.base),
    });
    if (
      grant.kind === 'device' &&
      grant.grantedScopes.includes(PAIRING_SCOPE_ORCHESTRATION_OPERATE)
    )
      return 'control';
  } catch {
    signal.throwIfAborted();
    // Older hosts may still serve authorized history without an observation.
  }
  return 'read-only';
}
