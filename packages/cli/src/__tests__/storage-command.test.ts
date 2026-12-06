import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { afterEach, expect, test, vi } from 'vitest';
import { reportCliError, runCli } from '../cli.js';

const target = 'https://station-storage.test';
const args = [
  'storage',
  `--api-base=${target}`,
  '--credential=fixture-operator',
];

function stubStorageResponse(response: Response) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('station storage prints the report as JSON on stdout', async () => {
  const data = {
    sampledAt: 1795000000000,
    inventoryComplete: true,
    stores: [
      { path: 'data/orchestration.sqlite', fileBytes: 8192, walBytes: 0 },
    ],
    largestSessions: [],
  };
  const fetch = stubStorageResponse(Response.json({ success: true, data }));
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});

  await runCli(args);

  expect(fetch).toHaveBeenCalledOnce();
  const [input, init] = fetch.mock.calls[0]!;
  const request = new Request(input, init);
  expect(request.url).toBe(`${target}/api/diagnostics/storage`);
  expect(request.method).toBe('GET');
  expect(request.headers.get('Authorization')).toBe('Bearer fixture-operator');
  expect(stdout).toHaveBeenCalledOnce();
  expect(JSON.parse(stdout.mock.calls[0]![0])).toEqual(data);
});

test('station storage surfaces the disabled preview refusal on stderr', async () => {
  const error =
    'Enable Database storage report in Settings → Advanced → Feature previews.';
  stubStorageResponse(
    Response.json(
      {
        success: false,
        error,
        code: 'feature_preview_disabled',
        previewId: 'storage-report',
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
      },
      { status: 404 },
    ),
  );
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});

  await runCli(args).catch((refusal: unknown) => {
    expect(refusal).toMatchObject({
      status: 404,
      code: 'feature_preview_disabled',
      message: error,
    });
    reportCliError(refusal);
  });

  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).toHaveBeenCalledExactlyOnceWith('Error:', error);
});
