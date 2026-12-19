// @vitest-environment jsdom
import { setClientRawEgressPolicyResolver } from '@kontourai/station-sdk/client';
import { afterEach, expect, test, vi } from 'vitest';
import { SpeechEndpoint, speechOrigin } from '../EndpointSpeechProviders';

const scope = { apiBase: 'https://station.test', authorityKey: 'first' };
const address = 'http://localhost:8000';
const model = { id: 'org/voice', task: 'text-to-speech' } as const;

afterEach(() => {
  vi.unstubAllGlobals();
  setClientRawEgressPolicyResolver(undefined);
});

test.each([
  'http://remote.test',
  'https://name:password@voice.test',
  'https://voice.test/?key=abc',
  'file:///tmp',
  'https://voice.test/path',
])('rejects unsafe server origin %s', (value) => {
  expect(() => speechOrigin(value)).toThrow();
});

test('only explicit actions change a model, and server responses cannot select arbitrary routes', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        data: [
          model,
          { ...model, id: '../other' },
          { ...model, task: 'unknown' },
        ],
      }),
    )
    .mockResolvedValue(new Response());
  vi.stubGlobal('fetch', fetcher);
  const endpoint = new SpeechEndpoint(address, scope);
  const signal = new AbortController().signal;
  expect(fetcher).not.toHaveBeenCalled();
  expect(await endpoint.list(true, signal)).toEqual([model]);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    `${address}/v1/registry`,
    expect.objectContaining({
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    }),
  );
  await endpoint.change(model, 'POST', signal);
  await endpoint.change(model, 'DELETE', signal);
  expect(
    fetcher.mock.calls.slice(1).map(([url, init]) => [url, init.method]),
  ).toEqual([
    [`${address}/v1/models/org/voice`, 'POST'],
    [`${address}/v1/models/org/voice`, 'DELETE'],
  ]);
  await expect(
    endpoint.change({ ...model, id: '../unsafe' }, 'POST', signal),
  ).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test('a broker or stale Station cannot dispatch voice to a direct endpoint', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const endpoint = new SpeechEndpoint(address, scope);
  setClientRawEgressPolicyResolver(() => ({
    ...scope,
    connectionId: 'first',
    activationEpoch: 'one',
    kind: 'broker',
    isCurrent: () => true,
  }));
  await expect(
    endpoint.list(false, new AbortController().signal),
  ).rejects.toThrow(/broker/);
  setClientRawEgressPolicyResolver(undefined);
  const stale = new SpeechEndpoint(address, {
    ...scope,
    isCurrent: () => false,
  });
  await expect(
    stale.list(false, new AbortController().signal),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});

test('interrupting a pending synthesis aborts transport and late audio never plays', async () => {
  let finish!: (value: Response) => void;
  const fetcher = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal('fetch', fetcher);
  const createAudio = vi.fn();
  vi.stubGlobal('Audio', createAudio);
  const playback = new SpeechEndpoint(address, scope).output(
    model.id,
    'calm',
    'test',
  );
  playback.speak('Read me');
  expect(playback.speaking).toBe(true);
  expect(fetcher).toHaveBeenCalledWith(
    `${address}/v1/audio/speech`,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        model: model.id,
        voice: 'calm',
        input: 'Read me',
        response_format: 'mp3',
      }),
    }),
  );
  const signal = vi.mocked(fetch).mock.calls[0][1]?.signal;
  playback.cancel();
  expect(signal?.aborted).toBe(true);
  finish(new Response(new Blob(['late'])));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(playback.speaking).toBe(false);
  expect(createAudio).not.toHaveBeenCalled();
});
