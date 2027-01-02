/**
 * @vitest-environment jsdom
 *
 * Authority model E-7: plugin code runs here only with withdrawal tracking.
 * When Station's own tracking module cannot be fetched, every plugin fails
 * closed, named as a load failure (not an unreadable inventory), and a later
 * healthy probe tries again.
 */
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('../core/pluginTurnOff', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

import { PluginRegistry } from '../core/PluginRegistry';

const SAME_ORIGIN = 'http://localhost:3000';

afterEach(() => {
  vi.unstubAllGlobals();
  document.head
    .querySelectorAll('[data-station-plugin]')
    .forEach((node) => node.remove());
});

test('every plugin fails closed as a retryable load failure', async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
    String(input).endsWith('/api/plugins')
      ? Response.json({
          plugins: [{ name: 'drops', version: '1.0.0', hasBundle: true }],
        })
      : new Response('not found', { status: 404 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const registry = new PluginRegistry();
  registry.setApiBase(SAME_ORIGIN);

  expect(await registry.reload()).toBe('degraded');
  expect(registry.getLoadStatus()).toMatchObject({
    state: 'degraded',
    failure: 'bundle-load-failure',
    failedPluginNames: ['drops'],
  });
  // No plugin code was handed to the browser.
  expect(document.head.querySelector('script[data-station-plugin]')).toBeNull();

  // Retryable: the next healthy probe reads the inventory again.
  const reads = () =>
    fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith('/api/plugins'),
    ).length;
  const before = reads();
  registry.retryUnavailableInventory();
  await vi.waitFor(() => expect(reads()).toBe(before + 1));
});
