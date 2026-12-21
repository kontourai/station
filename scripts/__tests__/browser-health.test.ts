import { EventEmitter } from 'node:events';
import { expect, test, vi } from 'vitest';
import { monitorBrowserHealth } from '../../tests/helpers/browser-health';

vi.mock('@playwright/test', async () => ({
  expect: (await import('vitest')).expect,
}));

async function failedRequest(
  browser: string,
  method: string,
  type: string,
  errorText: string,
) {
  const events = new EventEmitter();
  const health = await monitorBrowserHealth({
    on: vi.fn().mockImplementation(events.on.bind(events)),
    context: vi.fn().mockReturnValue({
      browser: () => ({ browserType: () => ({ name: () => browser }) }),
    }),
    addInitScript: vi.fn(),
  });
  events.emit('requestfailed', {
    resourceType: () => type,
    method: () => method,
    failure: () => ({ errorText }),
    url: () => 'https://station.test/api/conversations',
  });
  return health.assertHealthy;
}

test('browser health recognizes a cancelled WebKit read and Chromium abort', async () => {
  (await failedRequest('webkit', 'GET', 'fetch', 'cancelled'))();
  (await failedRequest('webkit', 'GET', 'fetch', 'Load request cancelled'))();
  (await failedRequest('chromium', 'GET', 'fetch', 'net::ERR_ABORTED'))();
});

test.each([
  ['chromium', 'GET', 'fetch', 'cancelled'],
  ['chromium', 'GET', 'fetch', 'Load request cancelled'],
  ['webkit', 'POST', 'fetch', 'Load request cancelled'],
  ['webkit', 'GET', 'script', 'Load request cancelled'],
  ['webkit', 'GET', 'fetch', 'Connection terminated unexpectedly'],
  ['webkit', 'POST', 'fetch', 'cancelled'],
  ['webkit', 'GET', 'script', 'cancelled'],
  ['webkit', 'GET', 'fetch', 'connection refused'],
])('reports %s %s %s failures for %s', async (browser, method, type, error) => {
  expect(await failedRequest(browser, method, type, error)).toThrow(
    /unexpected browser/,
  );
});
