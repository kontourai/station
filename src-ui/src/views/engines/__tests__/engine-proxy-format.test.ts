import { describe, expect, test, vi } from 'vitest';

vi.mock('@kontourai/station-sdk', () => ({
  ProviderFormatsUnsupportedError: class extends Error {},
  useCheckProviderFormatsMutation: () => ({ mutateAsync: vi.fn() }),
  usePluginVisibilityQuery: () => ({ isSuccess: true }),
}));

import type { ProviderConnection } from '../../provider-settings/types';
import { addedByAddress } from '../../providers/provider-rows';
import {
  needsFormatAsk,
  proxyRouteFor,
  routeConfig,
} from '../engine-proxy-format';

function provider(
  config: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  formats?: Record<string, string>,
): ProviderConnection {
  return {
    id: 'p',
    kind: 'model',
    type: 'openai-compat',
    name: 'P',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl: 'http://p.test', apiKeyConfigured: true, ...config },
    readinessEvidence: {
      check: { status: 'passed', ...(formats ? { formats } : {}) },
    },
    ...extra,
  } as unknown as ProviderConnection;
}

describe('routeConfig', () => {
  test('a route replaces the old env, config home and model, and names the proxy', () => {
    const next = routeConfig(
      {
        env: { A: '1' },
        envConfigured: ['OTHER_VARIABLE'],
        configHome: '/h',
        defaultModel: 'm',
        proxyConnectionId: 'old',
        provideSkills: ['x'],
      },
      'new',
    );

    expect(next).toEqual({ provideSkills: ['x'], proxyConnectionId: 'new' });
  });

  test('an empty proxy id puts the engine back on its own sign-in, and leaves the input alone', () => {
    const input = { proxyConnectionId: 'old', defaultModel: 'm' };

    expect(routeConfig(input, '')).toEqual({});
    expect(input).toEqual({ proxyConnectionId: 'old', defaultModel: 'm' });
  });
});

describe('addedByAddress', () => {
  test.each([
    ['a proxy', { isProxy: true }, true],
    ['a custom endpoint', { apiFormat: 'detect' }, true],
    ['a service preset', {}, false],
  ])('%s', (_label, config, expected) => {
    expect(addedByAddress(provider(config))).toBe(expected);
  });

  test('a provider of another kind is never added by address', () => {
    expect(
      addedByAddress(provider({ isProxy: true }, { type: 'ollama' })),
    ).toBe(false);
  });
});

describe('needsFormatAsk', () => {
  const stored = {
    'openai-chat': 'answers',
    'openai-responses': 'answers',
    'anthropic-messages': 'answers',
  };

  test('a keyed address with no stored answer can be asked', () => {
    expect(needsFormatAsk(provider({ isProxy: true }), false)).toBe(true);
  });

  test.each([
    [
      'one that already has answers',
      provider({ isProxy: true }, {}, stored),
      false,
    ],
    ['a service preset', provider({}), false],
    [
      'one with no key',
      provider({ isProxy: true, apiKeyConfigured: false }),
      false,
    ],
    [
      'one that is turned off',
      provider({ isProxy: true }, { enabled: false }),
      false,
    ],
  ])('%s is not asked', (_label, item, failing) => {
    expect(needsFormatAsk(item, failing)).toBe(false);
  });

  test('one whose last check failed is not asked', () => {
    expect(needsFormatAsk(provider({ isProxy: true }), true)).toBe(false);
  });
});

describe('proxyRouteFor with the answers a check just found', () => {
  test('uses the answers it is given in place of the stored ones, and still needs the key', () => {
    const found = {
      'openai-chat': 'answers',
      'openai-responses': 'answers',
      'anthropic-messages': 'answers',
    } as const;
    const keyed = provider({ apiFormat: 'detect' });
    const keyless = provider({ apiFormat: 'detect', apiKeyConfigured: false });

    expect(
      proxyRouteFor(keyed, 'claude', 'Claude Code', { failing: false }, found)
        .state,
    ).toBe('usable');
    expect(
      proxyRouteFor(keyed, 'claude', 'Claude Code', { failing: false }).state,
    ).toBe('blocked');
    expect(
      proxyRouteFor(
        keyless,
        'claude',
        'Claude Code',
        { failing: false },
        found,
      ),
    ).toEqual({
      state: 'blocked',
      reason: 'Engines can only be routed through a proxy that has a key',
    });
  });
});

describe('proxyRouteFor: a provider that was not added by address (R3)', () => {
  const REASON = 'Station routes Claude Code only through a proxy address';
  const answered = {
    'openai-chat': 'answers',
    'openai-responses': 'answers',
    'anthropic-messages': 'answers',
  };

  test('a keyed service preset with no `isProxy`, no named format and no answers is blocked with the proxy-address reason', () => {
    expect(
      proxyRouteFor(provider({}), 'claude', 'Claude Code', { failing: false }),
    ).toEqual({ state: 'blocked', reason: REASON });
  });

  test('the same preset with stored answers is still blocked: a preset is never routed from the UI', () => {
    expect(
      proxyRouteFor(provider({}, {}, answered), 'claude', 'Claude Code', {
        failing: false,
      }),
    ).toEqual({ state: 'blocked', reason: REASON });
  });

  test('the same preset is blocked for Codex too, in the engine’s own name', () => {
    expect(
      proxyRouteFor(provider({}, {}, answered), 'codex', 'Codex', {
        failing: false,
      }),
    ).toEqual({
      state: 'blocked',
      reason: 'Station routes Codex only through a proxy address',
    });
  });

  test('one added by address is not blocked by this rule', () => {
    expect(
      proxyRouteFor(
        provider({ isProxy: true }, {}, answered),
        'claude',
        'Claude Code',
        { failing: false },
      ).state,
    ).toBe('usable');
  });
});

describe('proxyRouteFor on a Station that cannot check formats (Sol 4)', () => {
  test('a keyed, healthy proxy with no answers is usable, as it was before formats were checked', () => {
    const legacy = provider({ isProxy: true });
    expect(
      proxyRouteFor(legacy, 'claude', 'Claude Code', {
        failing: false,
        formatsUnsupported: true,
      }).state,
    ).toBe('usable');
    expect(
      proxyRouteFor(legacy, 'claude', 'Claude Code', { failing: false }).state,
    ).toBe('blocked');
  });

  test('it still refuses what the legacy picker refused, and what a stored answer refuses', () => {
    const unsupported = { failing: false, formatsUnsupported: true };
    expect(
      proxyRouteFor(
        provider({ isProxy: true, apiKeyConfigured: false }),
        'claude',
        'Claude Code',
        unsupported,
      ).state,
    ).toBe('blocked');
    expect(
      proxyRouteFor(provider({}), 'claude', 'Claude Code', unsupported).state,
    ).toBe('blocked');
    expect(
      proxyRouteFor(provider({ isProxy: true }), 'claude', 'Claude Code', {
        failing: true,
        formatsUnsupported: true,
      }).state,
    ).toBe('blocked');
    expect(
      proxyRouteFor(
        provider(
          { isProxy: true },
          {},
          {
            'openai-chat': 'answers',
            'openai-responses': 'answers',
            'anthropic-messages': 'does-not-answer',
          },
        ),
        'claude',
        'Claude Code',
        unsupported,
      ).state,
    ).toBe('blocked');
  });
});
