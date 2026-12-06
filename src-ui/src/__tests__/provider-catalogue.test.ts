import { describe, expect, test } from 'vitest';
import {
  CUSTOM_ENDPOINT,
  everyWay,
  PROVIDER_CATALOGUE,
  savedProviderFor,
} from '../views/providers/provider-catalogue';

const saved = (type: string, baseUrl?: string, id = 'p1') => ({
  id,
  type,
  config: baseUrl ? { baseUrl } : {},
});

describe('the provider catalogue', () => {
  test('every way has a unique id and a well-formed address, or none to start with', () => {
    const ways = [...everyWay().map(({ way }) => way), CUSTOM_ENDPOINT];
    const ids = ways.map((way) => way.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const way of ways) {
      if (way.setup.kind !== 'connection' || !way.setup.baseUrl) continue;
      expect(['http:', 'https:']).toContain(
        new URL(way.setup.baseUrl).protocol,
      );
    }
  });

  test('a subscription and an API key are two ways under one service', () => {
    const anthropic = PROVIDER_CATALOGUE.find(
      (group) => group.id === 'anthropic',
    );
    expect(anthropic?.ways.map((way) => way.name)).toEqual([
      'Claude subscription',
      'Claude API',
    ]);
  });

  test('both Z.AI plans are offered, each with its own address', () => {
    const zai = everyWay()
      .map(({ way }) => way)
      .filter((way) => way.id.startsWith('zai'));
    expect(zai.map((way) => way.name)).toEqual([
      'Z.AI Coding Plan',
      'Z.AI API',
    ]);
    const addresses = zai.map((way) =>
      way.setup.kind === 'connection' ? way.setup.baseUrl : undefined,
    );
    expect(new Set(addresses).size).toBe(2);
  });

  test('a hosted preset is added by its address, a type with one home by its type', () => {
    const find = (id: string) =>
      everyWay().find(({ way }) => way.id === id)!.way;
    expect(
      savedProviderFor(find('openrouter'), [
        saved('openai-compat', 'https://openrouter.ai/api/v1/'),
      ]),
    ).toEqual(expect.objectContaining({ id: 'p1' }));
    // Another OpenAI-compatible provider is not OpenRouter.
    expect(
      savedProviderFor(find('openrouter'), [
        saved('openai-compat', 'https://api.groq.com/openai/v1'),
      ]),
    ).toBeUndefined();
    expect(savedProviderFor(find('ollama'), [saved('ollama')])).toBeDefined();
    expect(
      savedProviderFor(find('claude-api'), [saved('anthropic')]),
    ).toBeDefined();
  });

  test('a proxy or custom endpoint is never marked added: each address is its own', () => {
    const proxy = everyWay().find(({ way }) => way.id === 'proxy')!.way;
    expect(
      savedProviderFor(proxy, [
        saved('openai-compat', 'http://localhost:8317/v1'),
      ]),
    ).toBeUndefined();
    expect(
      savedProviderFor(CUSTOM_ENDPOINT, [
        saved('openai-compat', 'http://x/v1'),
      ]),
    ).toBeUndefined();
  });

  test('only the proxy way is recorded as a proxy', () => {
    const proxies = everyWay()
      .map(({ way }) => way)
      .filter((way) => way.setup.kind === 'connection' && way.setup.proxy);
    expect(proxies.map((way) => way.id)).toEqual(['proxy']);
  });
});
