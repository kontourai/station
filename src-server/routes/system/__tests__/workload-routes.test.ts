import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { __workloadTestHooks } from '../../../services/infra/workload-resources.js';
import { createWorkloadRoutes } from '../workload-routes.js';

const MIB = 1024 * 1024;
const makeTempDir = trackTempDirs();

describe('workload budget routes', () => {
  const env = process.env;
  afterEach(() => {
    process.env = env;
    __workloadTestHooks.reset();
  });

  async function setup() {
    process.env = { ...env };
    delete process.env.STATION_WORKLOAD_MEMORY_MIB;
    delete process.env.STATION_WORKLOAD_TOTAL_MEMORY_MIB;
    const home = makeTempDir('workload-routes-');
    const calls: string[][] = [];
    await __workloadTestHooks.start({
      homeDir: home,
      cgroupRoot: join(home, 'cgroup'),
      run: async (args) => {
        calls.push(args);
        return '';
      },
    });
    const app = new Hono().route(
      '/api/system',
      createWorkloadRoutes({
        hostSettings: true,
        resolveCallerSession: () => null,
      }),
    );
    const put = (body: unknown) =>
      app.request('/api/system/workload/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    return {
      app,
      put,
      calls,
      file: join(home, 'config', 'workload-budgets.json'),
    };
  }

  test('a valid write persists and re-applies the slice, an invalid one preserves the saved budget', async () => {
    const { put, calls, file, app } = await setup();
    const response = await put({ memoryMiB: 600, totalMemoryMiB: 900 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: {
        settings: { memoryMiB: 600, totalMemoryMiB: 900 },
        limits: { memoryMaxBytes: 600 * MIB, totalMemoryMaxBytes: 900 * MIB },
        sources: { memory: 'settings', totalMemory: 'settings' },
        applies: 'new-scopes',
      },
    });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      memoryMiB: 600,
      totalMemoryMiB: 900,
    });
    expect(calls.at(-1)).toEqual(
      expect.arrayContaining(['set-property', `MemoryMax=${900 * MIB}`]),
    );

    const before = calls.length;
    const rejected = await put({ memoryMiB: 900, totalMemoryMiB: 600 });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({
      code: 'workload_settings_invalid',
    });
    expect((await put({ memoryMiB: 'lots' })).status).toBe(400);

    expect(calls.length).toBe(before);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      memoryMiB: 600,
      totalMemoryMiB: 900,
    });

    // null returns a value to its default.
    expect(
      await (await put({ memoryMiB: null, totalMemoryMiB: 900 })).json(),
    ).toMatchObject({
      data: {
        settings: { totalMemoryMiB: 900 },
        sources: { memory: 'default' },
      },
    });
    expect(
      await (await app.request('/api/system/workload')).json(),
    ).toMatchObject({
      success: true,
      data: { hostMemoryBytes: expect.any(Number) },
    });
  });

  test('hosted composition mounts no operator routes', async () => {
    const app = new Hono().route(
      '/api/system',
      createWorkloadRoutes({ resolveCallerSession: () => null }),
    );
    expect((await app.request('/api/system/workload')).status).toBe(404);
    expect(
      (
        await app.request('/api/system/workload/settings', {
          method: 'PUT',
          body: '{}',
        })
      ).status,
    ).toBe(404);
  });
});
