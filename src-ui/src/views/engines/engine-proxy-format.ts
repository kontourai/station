/**
 * Whether an engine can be routed through a provider, from the provider's own
 * request format.
 *
 * Station does no translation, so an engine can only run through an address
 * that answers the format the engine speaks: Claude Code speaks Anthropic
 * Messages and Codex speaks OpenAI Responses. What an address answers is what
 * the server found when it asked (`readinessEvidence.check.formats`); this only
 * turns that into the one sentence the person reads. The route picker on the
 * engine page and the engine table on a proxy's page both read it, so a proxy is
 * never offered in one and refused in the other.
 */
import {
  ENGINE_PROXY_FORMAT,
  type ProviderApiFormat,
  type ProviderFormatAnswer,
} from '@kontourai/station-contracts/tool';
import {
  ProviderFormatsUnsupportedError,
  useCheckProviderFormatsMutation,
  usePluginVisibilityQuery,
} from '@kontourai/station-sdk';
import { useCallback, useState } from 'react';
import { joinNames } from '../../utils/joinNames';
import type { ProviderConnection } from '../provider-settings/types';
import { addedByAddress } from '../providers/provider-rows';

export type ProxyEngine = keyof typeof ENGINE_PROXY_FORMAT;

export function isProxyEngine(type: string): type is ProxyEngine {
  return Object.hasOwn(ENGINE_PROXY_FORMAT, type);
}

/** What each format is called to a person, and why an address is not one. */
export const FORMAT_WORDS: Record<
  ProviderApiFormat,
  { name: string; notAddress: string }
> = {
  'openai-chat': {
    name: 'OpenAI format',
    notAddress: 'Not an OpenAI-format address',
  },
  'openai-responses': {
    name: 'OpenAI Responses format',
    notAddress: 'Not an OpenAI Responses-format address',
  },
  'anthropic-messages': {
    name: 'Anthropic format',
    notAddress: 'Not an Anthropic-format address',
  },
};

/** What the server last found of this provider's formats, when it has asked. */
export function formatsOf(
  provider: Pick<ProviderConnection, 'readinessEvidence'>,
): Record<ProviderApiFormat, ProviderFormatAnswer> | undefined {
  return provider.readinessEvidence?.check?.formats;
}

export type ProxyRoute =
  /** It answers the engine's format. */
  | { state: 'usable'; note: string }
  /** It cannot be used yet, and why, in a short phrase. */
  | { state: 'blocked'; reason: string };

/**
 * Whether `engine` can be routed through `provider`. `failing` is the
 * provider's own health: a provider whose last check failed cannot be used
 * whatever its format. A route is offered only once the server has found the
 * engine's format answered, so a provider not asked yet is blocked too.
 */
export function proxyRouteFor(
  provider: Pick<ProviderConnection, 'type' | 'config' | 'readinessEvidence'> &
    Partial<Pick<ProviderConnection, 'enabled'>>,
  engine: ProxyEngine,
  engineName: string,
  state: {
    failing: boolean;
    /**
     * The Station was found not to check formats at all (an older version).
     * Where nothing can be asked, a provider with no answers is offered as it
     * was before formats were checked, and the page says it cannot check.
     */
    formatsUnsupported?: boolean;
  },
  /** Answers to use in place of the provider's stored ones, such as a check's own. */
  formats:
    | Record<ProviderApiFormat, ProviderFormatAnswer>
    | undefined = formatsOf(provider),
): ProxyRoute {
  if (provider.type === 'ollama') {
    return {
      state: 'blocked',
      reason: `Station can't route ${engineName} to a local Ollama`,
    };
  }
  if (provider.type !== 'openai-compat') {
    return {
      state: 'blocked',
      reason: `Station routes ${engineName} only through a proxy address`,
    };
  }
  // A service preset's key goes only to the routes the preset uses, so it is
  // never asked for a format and never routed from here. A person who wants an
  // engine on a service's own address adds that address as a custom endpoint.
  if (!addedByAddress(provider)) {
    return {
      state: 'blocked',
      reason: `Station routes ${engineName} only through a proxy address`,
    };
  }
  if (provider.enabled === false) {
    return { state: 'blocked', reason: 'it is turned off' };
  }
  // Station refuses a keyless proxy when it is routed, so it says so first.
  if (provider.config.apiKeyConfigured !== true) {
    return {
      state: 'blocked',
      reason: 'Engines can only be routed through a proxy that has a key',
    };
  }
  if (state.failing) {
    return { state: 'blocked', reason: 'its last check failed' };
  }
  const needs = ENGINE_PROXY_FORMAT[engine];
  const answer = formats?.[needs];
  if (answer === 'answers') {
    return {
      state: 'usable',
      note: `Answers in ${FORMAT_WORDS[needs].name}`,
    };
  }
  if (answer === 'does-not-answer') {
    return { state: 'blocked', reason: FORMAT_WORDS[needs].notAddress };
  }
  if (answer === undefined && state.formatsUnsupported) {
    return { state: 'usable', note: '' };
  }
  return {
    state: 'blocked',
    reason:
      answer === 'unknown'
        ? `Its ${FORMAT_WORDS[needs].name} could not be confirmed`
        : 'Not checked yet',
  };
}

/**
 * What a refused route says, from the code the Station refused it with. The
 * Station refuses a route to a proxy that does not answer the engine's format,
 * or whose format it could not confirm, before it writes anything.
 */
export function proxyFormatRefusalWords(
  error: unknown,
  engine: ProxyEngine,
  engineName: string,
): string | undefined {
  const code =
    error instanceof Error && 'code' in error ? String(error.code) : '';
  const format = FORMAT_WORDS[ENGINE_PROXY_FORMAT[engine]].name;
  if (code === 'engine_proxy_format_unanswered') {
    return `That proxy does not answer ${format}, which ${engineName} needs. Nothing changed.`;
  }
  if (code === 'engine_proxy_format_unconfirmed') {
    return `Station could not confirm that proxy answers ${format}, which ${engineName} needs. Check it on its provider page.`;
  }
  return undefined;
}

/**
 * An engine's config routed through `proxyId`, or back to its own sign-in when
 * `proxyId` is empty. The old env, config home and default model belong to the
 * route being left, so they go with it. The engine page and the proxy page both
 * make this change, so it is built once.
 */
export function routeConfig(
  config: Record<string, unknown>,
  proxyId: string,
): Record<string, unknown> {
  const next = { ...config };
  delete next.env;
  delete next.envConfigured;
  delete next.configHome;
  delete next.proxyConnectionId;
  delete next.defaultModel;
  if (proxyId) next.proxyConnectionId = proxyId;
  return next;
}

/**
 * What changing an engine's route does, said before it is done: who it affects
 * and which of the engine's saved settings `routeConfig` clears.
 */
export function routeImpactWords(
  config: Record<string, unknown>,
  engineName: string,
  through: 'hub' | 'own',
): string {
  const env = config.envConfigured ?? config.env;
  const hasEnv = Array.isArray(env)
    ? env.length > 0
    : Boolean(env && Object.keys(env).length > 0);
  const cleared = [
    ...(hasEnv ? ['saved environment variables'] : []),
    ...(config.configHome ? ['config folder setting'] : []),
    ...(config.defaultModel ? ['default model'] : []),
  ];
  return [
    `This affects every ${engineName} chat on this Station, including ones already open.`,
    ...(through === 'hub' && !config.proxyConnectionId
      ? [`${engineName}'s own sign-in stops being used.`]
      : []),
    ...(cleared.length > 0
      ? [`It also clears ${engineName}'s ${joinNames(cleared)}.`]
      : []),
  ].join(' ');
}

/**
 * Whether a provider's formats can be asked for, and none are stored yet. Only a
 * provider added by its address can be asked (a service preset's key is never
 * sent to routes it does not use), it must be enabled and hold a key (an engine
 * is not routed through a keyless proxy), and a provider whose last check failed
 * has nothing to ask. The picker and the proxy page both offer the check by this
 * one rule.
 */
export function needsFormatAsk(
  provider: ProviderConnection,
  failing: boolean,
): boolean {
  return (
    provider.enabled &&
    addedByAddress(provider) &&
    provider.config.apiKeyConfigured === true &&
    !formatsOf(provider) &&
    !failing
  );
}

/**
 * Whether this person may ask a provider's formats: the Station operator in
 * person, the same authority as checking a provider before it is kept. Only a
 * successful read of the operator's own surface is proof, so anything else (a
 * paired device, a read that failed) is not allowed, and the page shows what is
 * stored instead of a button that would be refused.
 */
export function useMayCheckFormats(): boolean {
  return usePluginVisibilityQuery().isSuccess;
}

/** Why a format check did not give an answer, as the page words it. */
export type FormatCheckFailure = 'unsupported' | 'refused' | 'failed';

/**
 * Asks one provider's formats when the person presses Check, and keeps what
 * happened to each ask: which is running, and which could not be asked and why.
 * Nothing is asked on its own. The server keeps the answer with the provider, so
 * the next read of the provider carries it.
 */
export function useFormatCheck(): {
  ask: (id: string) => void;
  pendingId: string | undefined;
  failures: ReadonlyMap<string, FormatCheckFailure>;
} {
  const mutation = useCheckProviderFormatsMutation();
  const [pendingId, setPendingId] = useState<string>();
  const [failures, setFailures] = useState<
    ReadonlyMap<string, FormatCheckFailure>
  >(new Map());
  const { mutateAsync } = mutation;
  const ask = useCallback(
    (id: string) => {
      setPendingId(id);
      setFailures((previous) => {
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
      mutateAsync(id)
        .catch((error: unknown) => {
          const reason: FormatCheckFailure =
            error instanceof ProviderFormatsUnsupportedError
              ? 'unsupported'
              : error instanceof Error && /operator/i.test(error.message)
                ? 'refused'
                : 'failed';
          setFailures((previous) => new Map(previous).set(id, reason));
        })
        .finally(() => setPendingId(undefined));
    },
    [mutateAsync],
  );
  return { ask, pendingId, failures };
}

/** What a failed ask says, in one sentence. */
export const FORMAT_CHECK_FAILURE_WORDS: Record<FormatCheckFailure, string> = {
  unsupported:
    "This Station can't check formats. Update Station to check them.",
  refused: 'Checking formats is done from the Station operator’s device.',
  failed: "Station couldn't check this address. Try again.",
};
