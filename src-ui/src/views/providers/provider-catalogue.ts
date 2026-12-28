/**
 * The services Add provider offers, grouped by who sells them. Auth is part of
 * the provider: a Claude subscription and a Claude API key are two providers
 * under one service. A way that is already added is marked, not offered again.
 */
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';

import type { ProviderConnection } from '../provider-settings/types';

/** How a way is set up: sign in through an engine, or a check of a key or address. */
export type CatalogueSetup =
  | { kind: 'engine'; engineId: 'claude' | 'codex' }
  | {
      kind: 'connection';
      type: 'openai-compat' | 'anthropic' | 'google' | 'ollama' | 'bedrock';
      /** What a person types in: a key, an address, or nothing but a region. */
      needs: 'key' | 'address' | 'region';
      baseUrl?: string;
      /** Station records this one as a proxy when it is added. */
      proxy?: boolean;
      /** The address is the person's own, so it is asked for up front. */
      askAddress?: boolean;
      /**
       * The key is asked for but not required: a local server may not want one.
       * Only these ways also ask which API format the server speaks.
       */
      keyOptional?: boolean;
      keyUrl?: string;
      keyWhere?: string;
      /** Said beside a refusal, when this service has a common mistake. */
      refusalHint?: string;
    };

export interface CatalogueWay {
  id: string;
  name: string;
  /** One line: what it is and how it signs in. */
  desc: string;
  /** Other names people search for; the page does not show them. */
  finds?: readonly string[];
  /** "New preset" and "Local". */
  tag?: 'New preset' | 'Local';
  setup: CatalogueSetup;
}

/** The services Station ships a brand mark for. Every other group draws the neutral tile. */
type CatalogueBrand = 'claude' | 'codex' | 'gemini';

export interface CatalogueGroup {
  id: string;
  service: string;
  /** The mark every way in this group wears, when its service has one. */
  brand?: CatalogueBrand;
  ways: CatalogueWay[];
  /** Ways folded behind "N more", named so a search can find them. */
  more?: CatalogueWay[];
}

function keyWay(
  id: string,
  name: string,
  desc: string,
  baseUrl: string,
  extra: Partial<Extract<CatalogueSetup, { kind: 'connection' }>> = {},
  tag?: CatalogueWay['tag'],
): CatalogueWay {
  return {
    id,
    name,
    desc,
    ...(tag ? { tag } : {}),
    setup: {
      kind: 'connection',
      type: 'openai-compat',
      needs: 'key',
      baseUrl,
      ...extra,
    },
  };
}

const MORE: CatalogueWay[] = [
  keyWay(
    'groq',
    'Groq',
    'Fast open models · paste an API key',
    'https://api.groq.com/openai/v1',
  ),
  keyWay(
    'mistral',
    'Mistral',
    'Mistral models · paste an API key',
    'https://api.mistral.ai/v1',
  ),
  keyWay(
    'deepseek',
    'DeepSeek',
    'DeepSeek models · paste an API key',
    'https://api.deepseek.com/v1',
  ),
  keyWay('xai', 'xAI', 'Grok models · paste an API key', 'https://api.x.ai/v1'),
  keyWay(
    'together',
    'Together AI',
    'Open models · paste an API key',
    'https://api.together.xyz/v1',
  ),
  keyWay(
    'fireworks',
    'Fireworks AI',
    'Open models · paste an API key',
    'https://api.fireworks.ai/inference/v1',
  ),
  keyWay(
    'cerebras',
    'Cerebras',
    'Fast open models · paste an API key',
    'https://api.cerebras.ai/v1',
  ),
  keyWay(
    'vercel-gateway',
    'Vercel AI Gateway',
    'Many models, one key · paste an API key',
    'https://ai-gateway.vercel.sh/v1',
  ),
  keyWay(
    'meta',
    'Meta',
    'Muse Spark models · paste an API key',
    'https://api.meta.ai/v1',
  ),
];

export const PROVIDER_CATALOGUE: CatalogueGroup[] = [
  {
    id: 'hub',
    service: 'One address for many models',
    ways: [
      {
        id: 'proxy',
        name: 'Hub or proxy',
        desc: 'CLIProxyAPI, LiteLLM or another gateway you run · for Station, Claude Code and Codex',
        finds: [
          'Hub',
          'Proxy',
          'Gateway',
          'Router',
          'CLIProxy',
          'CLIProxyAPI',
          'LiteLLM',
          'LM Studio',
        ],
        setup: {
          kind: 'connection',
          type: 'openai-compat',
          needs: 'key',
          proxy: true,
          askAddress: true,
          keyOptional: true,
        },
      },
    ],
  },
  {
    id: 'anthropic',
    service: 'Anthropic',
    brand: 'claude',
    ways: [
      {
        id: 'claude-subscription',
        name: 'Claude subscription',
        desc: 'Pro or Max · sign in through Claude Code',
        setup: { kind: 'engine', engineId: 'claude' },
      },
      {
        id: 'claude-api',
        name: 'Claude API',
        desc: 'Pay per use · paste an API key',
        setup: {
          kind: 'connection',
          type: 'anthropic',
          needs: 'key',
          keyUrl: 'https://console.anthropic.com/settings/keys',
          keyWhere: 'Open the Anthropic console, then API keys',
        },
      },
    ],
  },
  {
    id: 'openai',
    service: 'OpenAI',
    brand: 'codex',
    ways: [
      {
        id: 'chatgpt-subscription',
        name: 'ChatGPT subscription',
        desc: 'Plus or Pro · sign in through Codex',
        setup: { kind: 'engine', engineId: 'codex' },
      },
      keyWay(
        'openai-api',
        'OpenAI API',
        'Pay per use · paste an API key',
        'https://api.openai.com/v1',
        {
          keyUrl: 'https://platform.openai.com/api-keys',
          keyWhere: 'Open the OpenAI platform, then API keys',
        },
      ),
    ],
  },
  {
    id: 'zai',
    service: 'Z.AI',
    // Both addresses are Z.AI's published OpenAI-compatible base URLs:
    //   Coding Plan   https://api.z.ai/api/coding/paas/v4
    //     https://docs.z.ai/devpack/tool/others
    //   Pay per use   https://api.z.ai/api/paas/v4
    //     https://docs.z.ai/guides/overview/quick-start
    // Neither page documents a model-listing route, and the documentation
    // index has no list-models reference. A check of either therefore falls to
    // the one short test message, which needs a default model: the check says
    // so and opens Advanced when the catalogue is empty.
    ways: [
      keyWay(
        'zai-coding-plan',
        'Z.AI Coding Plan',
        'GLM models · paste your plan key',
        'https://api.z.ai/api/coding/paas/v4',
        {
          keyUrl: 'https://z.ai/manage-apikey/apikey-list',
          keyWhere: 'Open Z.AI, then API keys',
          refusalHint:
            'Check that it is a Coding Plan key, not a pay-per-use API key.',
        },
        'New preset',
      ),
      keyWay(
        'zai-api',
        'Z.AI API',
        'Pay per use · paste an API key',
        'https://api.z.ai/api/paas/v4',
        {
          keyUrl: 'https://z.ai/manage-apikey/apikey-list',
          keyWhere: 'Open Z.AI, then API keys',
          refusalHint:
            'Check that it is a pay-per-use API key, not a Coding Plan key.',
        },
        'New preset',
      ),
    ],
  },
  {
    id: 'google',
    service: 'Google',
    brand: 'gemini',
    ways: [
      {
        id: 'gemini-api',
        name: 'Gemini API',
        desc: 'Paste an API key',
        setup: {
          kind: 'connection',
          type: 'google',
          needs: 'key',
          keyUrl: 'https://aistudio.google.com/apikey',
          keyWhere: 'Open Google AI Studio, then Get API key',
        },
      },
    ],
  },
  {
    id: 'many',
    service: 'Many models, one bill',
    ways: [
      keyWay(
        'openrouter',
        'OpenRouter',
        'Paste an API key',
        'https://openrouter.ai/api/v1',
        {
          keyUrl: 'https://openrouter.ai/keys',
          keyWhere: 'Open OpenRouter, then Keys',
        },
      ),
      {
        id: 'bedrock',
        name: 'Amazon Bedrock',
        desc: 'Claude, Llama, Mistral · your AWS sign-in',
        setup: { kind: 'connection', type: 'bedrock', needs: 'region' },
      },
    ],
    more: MORE,
  },
  {
    id: 'own',
    service: 'Run your own',
    ways: [
      {
        id: 'ollama',
        name: 'Ollama',
        get desc() {
          return `Models ${currentDeviceNoun().onStationComputer} · no key needed`;
        },
        tag: 'Local',
        setup: {
          kind: 'connection',
          type: 'ollama',
          needs: 'address',
          baseUrl: 'http://localhost:11434',
        },
      },
    ],
  },
];

/** Something else: any address that speaks OpenAI or Anthropic format, with whatever key it wants. */
export const CUSTOM_ENDPOINT: CatalogueWay = {
  id: 'custom',
  name: 'Custom endpoint',
  desc: 'Any server that speaks OpenAI or Anthropic format · an address',
  setup: {
    kind: 'connection',
    type: 'openai-compat',
    needs: 'key',
    askAddress: true,
    keyOptional: true,
  },
};

/** The ways in a search's reach, with the group each belongs to. */
export function everyWay(): Array<{
  group: CatalogueGroup;
  way: CatalogueWay;
}> {
  return PROVIDER_CATALOGUE.flatMap((group) =>
    [...group.ways, ...(group.more ?? [])].map((way) => ({ group, way })),
  );
}

/**
 * Whether a connection setup is already among the providers: the same service
 * address for a hosted preset, the same type for a type that has one place to
 * go (Ollama, Bedrock, Claude API, Gemini API). A proxy or custom endpoint is
 * never "added": each address is its own.
 */
export function savedProviderFor(
  way: CatalogueWay,
  saved: readonly Pick<ProviderConnection, 'id' | 'type' | 'config'>[],
): Pick<ProviderConnection, 'id'> | undefined {
  if (way.setup.kind !== 'connection') return undefined;
  const { type, baseUrl, proxy, askAddress } = way.setup;
  if (proxy || askAddress) return undefined;
  return saved.find((provider) => {
    if (provider.type !== type) return false;
    if (type !== 'openai-compat') return true;
    return (
      typeof provider.config.baseUrl === 'string' &&
      provider.config.baseUrl.replace(/\/+$/, '') ===
        (baseUrl ?? '').replace(/\/+$/, '')
    );
  });
}
