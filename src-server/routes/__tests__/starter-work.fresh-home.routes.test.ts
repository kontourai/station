/**
 * Starter Work on a brand-new home, through the real route and the real
 * registry. A new home is written `firstRun: pending` and nothing in the app
 * completes that first run any more, so a launch must not wait on it. The
 * first-run record is read from the home on disk, to prove the state the
 * launch ran against; only the Agent's readiness gates the launch.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  forAnyAuthor,
  TEST_AUTHOR,
} from '../../__test-utils__/task-change-author.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { loadAppConfigFile } from '../../domain/config-loader-app.js';
import { StarterRegistry } from '../../services/starter-work/starter-registry.js';
import { StarterWorkModule } from '../../services/starter-work/starter-work-module.js';
import { createStarterWorkRoutes } from '../starter-work.js';

const makeTempDir = trackTempDirs();

function route(
  root: string,
  readiness: { state: 'ready' } | { state: 'deferred'; reason: string },
) {
  const registry = new StarterRegistry(
    new StarterWorkModule(join(root, 'starter-work.json')),
    forAnyAuthor({
      readTaskForOpen: async (id: string) =>
        id === 'task-1' ? { id, projectId: 'project-1' } : null,
      createTaskIdempotent: async () =>
        ({ id: 'task-1', projectId: 'project-1', agentId: 'station' }) as never,
      readTaskGraph: async () => ({ links: [] }),
    }) as never,
    {
      dispatch: vi.fn(async () => ({
        kind: 'dispatched',
        result: { session: { threadId: 'session-1' } },
      })),
    } as never,
    { check: async () => readiness, checkScheduled: async () => readiness },
    { read: async () => null, continue: vi.fn() } as never,
  );
  return createStarterWorkRoutes(registry, {
    ownerForRequest: () => ({ ownerUserId: 'owner-1' }),
    authorForRequest: () => TEST_AUTHOR,
  });
}

const launch = (app: ReturnType<typeof route>, operationId: string) =>
  app.request('/launch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      starterId: 'start-task',
      operationId,
      task: { projectId: 'project-1', title: 'First task' },
    }),
  });

describe('Starter Work on a fresh home', () => {
  it('launches on a home whose first run is pending', async () => {
    const root = makeTempDir('starter-fresh-home-');
    await loadAppConfigFile(root);
    const written = JSON.parse(
      readFileSync(join(root, 'config', 'app.json'), 'utf8'),
    );
    expect(written.firstRun).toEqual({ status: 'pending' });

    const response = await launch(route(root, { state: 'ready' }), 'launch-1');
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: {
        state: 'started',
        task: { kind: 'task', id: 'task-1', projectId: 'project-1' },
        correlation: { state: 'bound' },
      },
    });
  });

  it('launches on a home whose config has no first-run field', async () => {
    const root = makeTempDir('starter-existing-home-');
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(
      join(root, 'config', 'app.json'),
      JSON.stringify({ defaultModel: 'x' }),
    );
    await loadAppConfigFile(root);
    const written = JSON.parse(
      readFileSync(join(root, 'config', 'app.json'), 'utf8'),
    );
    expect(written.firstRun).toBeUndefined();

    const response = await launch(route(root, { state: 'ready' }), 'launch-2');
    expect(response.status).toBe(201);
  });

  it('still refuses with the Agent’s own readiness reason when it cannot run', async () => {
    const root = makeTempDir('starter-deferred-home-');
    await loadAppConfigFile(root);
    const response = await launch(
      route(root, { state: 'deferred', reason: 'Station Agent is starting.' }),
      'launch-3',
    );
    // A deferred Agent is answered with its own reason, not a setup refusal.
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { state: 'deferred', reason: 'Station Agent is starting.' },
    });
  });

  it('lists the catalog without a first-run prerequisite on any entry', async () => {
    const root = makeTempDir('starter-catalog-home-');
    await loadAppConfigFile(root);
    const response = await route(root, { state: 'ready' }).request('/');
    const body = (await response.json()) as { data: object[] };
    expect(body.data.length).toBeGreaterThan(0);
    for (const entry of body.data)
      expect(entry).not.toHaveProperty('prerequisite');
  });
});
