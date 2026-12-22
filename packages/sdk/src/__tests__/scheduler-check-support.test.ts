/**
 * #6862: an older Station drops `check` and answers success, then starts the
 * agent on every run. The shared client asks first and sends nothing unless
 * the Station says it runs checks, for every caller (UI, CLI, plugins).
 */
import { PUBLIC_STATION_HANDSHAKE_PATH } from '@kontourai/station-contracts/environment-security';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createJob,
  SchedulerCheckUnsupportedError,
  updateJob,
} from '../client/scheduler';

const apiBase = 'https://station.example.test';
const check = { script: 'exit 42' };
const job = { name: 'digest', prompt: 'x', cron: '0 9 * * *' };

function station(answer: 'supports' | 'older' | 'unreadable' | 'down') {
  const sent: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith(PUBLIC_STATION_HANDSHAKE_PATH)) {
        if (answer === 'down') throw new TypeError('fetch failed');
        return Response.json(
          answer === 'unreadable'
            ? { hello: true }
            : {
                schemaVersion: 1,
                environmentId: 'env-1',
                authentication: { scheme: 'bearer', protocolVersion: 1 },
                transports: { http: 1, sse: 1, websocket: 1 },
                compatibility: {
                  serverVersion: '1.0.0',
                  protocolVersion: 1,
                  minClientProtocol: 1,
                },
                capabilities:
                  answer === 'supports' ? { scheduledCheckScripts: true } : {},
              },
        );
      }
      sent.push(`${init?.method} ${new URL(url).pathname}`);
      return Response.json({ success: true, data: { output: 'saved' } });
    }),
  );
  return sent;
}

afterEach(() => vi.unstubAllGlobals());

describe('a body that names a check', () => {
  it('is sent to a Station that runs checks', async () => {
    const sent = station('supports');
    await createJob(apiBase, { ...job, check });
    await updateJob(apiBase, 'digest', { check });
    await updateJob(apiBase, 'digest', { check: null });
    expect(sent).toEqual([
      'POST /scheduler/jobs',
      'PUT /scheduler/jobs/digest',
      'PUT /scheduler/jobs/digest',
    ]);
  });

  it.each([
    ['older', /cannot run check scripts/],
    ['unreadable', /Could not confirm/],
    ['down', /Could not confirm/],
  ] as const)('is not sent to one that is %s', async (answer, words) => {
    const sent = station(answer);
    for (const attempt of [
      createJob(apiBase, { ...job, check }),
      updateJob(apiBase, 'digest', { check }),
      updateJob(apiBase, 'digest', { check: null }),
    ]) {
      const error = await attempt.catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(SchedulerCheckUnsupportedError);
      expect((error as Error).message).toMatch(words);
      expect(error).toMatchObject({ persisted: false });
    }
    expect(sent).toEqual([]);
  });
});

it('a body without one asks nothing', async () => {
  const sent = station('older');
  await createJob(apiBase, job);
  await updateJob(apiBase, 'digest', { prompt: 'y' });
  expect(sent).toHaveLength(2);
  expect(fetch).toHaveBeenCalledTimes(2);
});
