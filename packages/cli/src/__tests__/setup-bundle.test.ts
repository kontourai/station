import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import {
  SETUP_BUNDLE_API_PATH,
  type SetupBundle,
} from '@kontourai/station-contracts/setup-bundle';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { runSurfaceCommand } from '../commands/surfaces.js';

const makeTempDir = trackTempDirs();
const bundle: SetupBundle = {
  schemaVersion: 1,
  kind: 'station.setup-bundle',
  metadata: { name: 'Starter', createdAt: '2026-01-01T00:00:00.000Z' },
  projects: [],
  agents: [],
  skills: [],
  schedules: [],
};
const digest = 'f'.repeat(64);
const incomplete = {
  digest,
  entries: [],
  warnings: ['The plan changed.'],
  completed: [],
  complete: false,
};
let host: ReturnType<typeof serve>;
let target: string;
let file: string;
let preview: 'disabled' | 'missing';
const imports: unknown[] = [];

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  file = join(
    makeTempDir('station-cli-setup-test-'),
    'team.station-setup.json',
  );
  await writeFile(file, JSON.stringify(bundle));
  imports.length = 0;
  const app = new Hono();
  app.use('*', async (c, next) => {
    if (c.req.header('authorization') !== 'Bearer fixture-operator')
      return c.json({ success: false, error: 'Sign in' }, 403);
    return next();
  });
  app.post(`${SETUP_BUNDLE_API_PATH}/export`, (c) =>
    c.json({
      success: true,
      data: {
        ...bundle,
        metadata: { ...bundle.metadata, name: 'Replacement' },
      },
    }),
  );
  app.post(`${SETUP_BUNDLE_API_PATH}/preview`, (c) =>
    preview === 'disabled'
      ? c.json(
          {
            success: false,
            code: 'feature_preview_disabled',
            error:
              'Enable Portable setup bundles in Settings → Advanced → Feature previews.',
          },
          404,
        )
      : c.notFound(),
  );
  app.post(`${SETUP_BUNDLE_API_PATH}/import`, async (c) => {
    imports.push(await c.req.json());
    return c.json({ success: true, data: incomplete });
  });
  target = await new Promise((resolve) => {
    host = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, (info) =>
      resolve(`http://127.0.0.1:${info.port}`),
    );
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  setClientCredentialResolver(undefined);
  await new Promise<void>((resolve) => host.close(() => resolve()));
});

function invoke(action: string, ...flags: string[]) {
  return runSurfaceCommand('setup-bundle', [
    action,
    file,
    ...flags,
    `--api-base=${target}`,
    '--credential=fixture-operator',
  ]);
}

test('an export refuses to replace an existing bundle file', async () => {
  await expect(invoke('export', '--name=Replacement')).rejects.toHaveProperty(
    'code',
    'EEXIST',
  );
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(bundle);
});

test.each([
  ['disabled', 'Enable Portable setup bundles in Settings'],
  ['missing', 'Update the target Station'],
] as const)(
  'preview reports a %s server route correctly',
  async (state, message) => {
    preview = state;
    await expect(invoke('preview')).rejects.toThrow(message);
  },
);

test('import sends the review digest and reports an incomplete result as failure', async () => {
  await expect(
    invoke(
      'import',
      '--conflict-policy=overwrite',
      `--expected-plan-digest=${digest}`,
    ),
  ).rejects.toThrow('Setup Bundle import is incomplete');
  expect(imports).toEqual([
    { bundle, conflictPolicy: 'overwrite', expectedPlanDigest: digest },
  ]);
  expect(console.log).toHaveBeenCalledWith(JSON.stringify(incomplete, null, 2));
});
