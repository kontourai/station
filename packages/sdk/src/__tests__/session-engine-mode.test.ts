import { expect, test, vi } from 'vitest';

const transport = vi.hoisted(() => ({ mutateJson: vi.fn() }));
vi.mock('../client/http', async (original) => ({
  ...(await original<typeof import('../client/http')>()),
  ...transport,
}));

import { setSessionEngineMode } from '../client/session-engine-mode';

test('sets the mode on the exact session with captured request authority', async () => {
  const options = {
    requestScope: { apiBase: 'http://station.test', authorityKey: 'owner' },
  };
  transport.mutateJson.mockResolvedValueOnce(
    Response.json({
      success: true,
      data: { state: 'applied', modeId: 'plan' },
    }),
  );
  await expect(
    setSessionEngineMode('http://station.test', 'session:1/a', 'plan', options),
  ).resolves.toEqual({ state: 'applied', modeId: 'plan' });
  expect(transport.mutateJson).toHaveBeenLastCalledWith(
    'http://station.test/api/orchestration/sessions/session%3A1%2Fa/engine-mode',
    'POST',
    options,
    { modeId: 'plan' },
  );
});

test('older Stations and uncertain acknowledgements retain distinct outcomes', async () => {
  transport.mutateJson.mockResolvedValueOnce(
    new Response(null, { status: 404 }),
  );
  await expect(
    setSessionEngineMode('http://station.test', 'session', 'plan'),
  ).resolves.toEqual({ state: 'unsupported' });
  transport.mutateJson.mockResolvedValueOnce(
    Response.json({
      success: true,
      data: { state: 'applied', modeId: 'build' },
    }),
  );
  await expect(
    setSessionEngineMode('http://station.test', 'session', 'plan'),
  ).resolves.toEqual({ state: 'indeterminate' });
});

test('a Station session refusal does not suggest upgrading the host', async () => {
  transport.mutateJson.mockResolvedValueOnce(
    Response.json(
      {
        success: false,
        error: 'Engine mode unavailable',
        code: 'session-unavailable',
      },
      { status: 404 },
    ),
  );
  await expect(
    setSessionEngineMode('http://station.test', 'session', 'plan'),
  ).resolves.toEqual({ state: 'refused', reason: 'session-unavailable' });
});
