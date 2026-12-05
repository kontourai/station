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
import type { ProviderConnection } from '../provider-settings/types';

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
  provider: Pick<ProviderConnection, 'type' | 'config' | 'readinessEvidence'>,
  engine: ProxyEngine,
  engineName: string,
  state: { failing: boolean },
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
  const answer = formatsOf(provider)?.[needs];
  if (answer === 'answers') {
    return {
      state: 'usable',
      note: `Answers in ${FORMAT_WORDS[needs].name}`,
    };
  }
  if (answer === 'does-not-answer') {
    return { state: 'blocked', reason: FORMAT_WORDS[needs].notAddress };
  }
  return {
    state: 'blocked',
    reason:
      answer === 'unknown'
        ? `Its ${FORMAT_WORDS[needs].name} could not be confirmed`
        : 'Its format has not been checked yet',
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
    return `That proxy does not answer ${format}, which ${engineName} needs. Station does not translate between formats. Nothing changed.`;
  }
  if (code === 'engine_proxy_format_unconfirmed') {
    return `Station could not confirm that proxy answers ${format}, which ${engineName} needs. Check its address and key on its provider page, then try again. Nothing changed.`;
  }
  return undefined;
}
