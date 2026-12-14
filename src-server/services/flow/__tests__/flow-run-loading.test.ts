import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createFlowRunRoutes } from '../../../routes/evidence/flow-runs.js';
import { FlowRunService } from '../flow-run-service.js';

const makeTempDir = trackTempDirs();
const loadEngine = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/flow', () => {
  loadEngine();
  throw new Error('Flow engine unavailable');
});

test('definition discovery defers Flow and reports a load failure as a server error', async () => {
  const cwd = makeTempDir('flow-loading-');
  const routes = createFlowRunRoutes(new FlowRunService(), {
    getWorkspacePath: () => cwd,
  });
  const definitions = join(cwd, '.flow', 'definitions');
  mkdirSync(definitions, { recursive: true });
  const empty = await routes.request('/definitions');
  expect(await empty.json()).toEqual({
    success: true,
    data: { initialized: true, definitions: [] },
  });
  expect(loadEngine).not.toHaveBeenCalled();

  writeFileSync(join(definitions, 'example.json'), '{}');
  const failed = await routes.request('/definitions');
  expect(loadEngine).toHaveBeenCalledOnce();
  expect(failed.status).toBe(500);
  expect(await failed.json()).toMatchObject({ success: false });
});
