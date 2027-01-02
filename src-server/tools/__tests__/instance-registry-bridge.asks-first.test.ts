import type * as fs from 'node:fs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';

const { report, request, world } = vi.hoisted(() => ({
  report: vi.fn(),
  request: { value: '' },
  world: { yours: false, looks: 0, changedAtLook: 0 },
}));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof fs>();
  return {
    ...real,
    readFileSync: (...args: Parameters<typeof real.readFileSync>) =>
      args[0] === 0 ? request.value : real.readFileSync(...args),
  };
});
vi.mock('@kontourai/station-shared/data-folder-wait', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-shared/data-folder-wait')
  >()),
  reportDataFolderWaitOnStderr: report,
}));
vi.mock('@kontourai/station-shared/station-home-folder', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-shared/station-home-folder')
  >()),
  askWhoseDataFolder: () => {
    if (!world.yours) throw new Error('STATION_HOME_NOT_YOURS: made up');
  },
  changedOthersNotWrittenDown: () => {
    world.looks += 1;
    return world.looks === world.changedAtLook ? 'theirs' : undefined;
  },
}));

const makeTempDir = trackTempDirs();
const argv = process.argv;
afterEach(() => {
  process.argv = argv;
  report.mockClear();
  Object.assign(world, { yours: false, looks: 0, changedAtLook: 0 });
});

test.each([
  'ensureHomeSchema',
  'ensureHomeSchemaAndIdentity',
  'prepareRuntime',
])(
  "the app's helper asks whose folder it is before `%s` changes anything",
  async (operation) => {
    const home = join(makeTempDir('station-bridge-asks-first-'), 'home');
    request.value = JSON.stringify({ home });
    process.argv = [argv[0], 'bridge', operation];
    const { runInstanceRegistryBridge } = await import(
      '../instance-registry-bridge.js'
    );
    await expect(runInstanceRegistryBridge()).rejects.toThrow(
      'STATION_HOME_NOT_YOURS',
    );
    expect(existsSync(home)).toBe(false);
    expect(readdirSync(join(home, '..'))).toEqual([]);
  },
);

test.each([
  ['ensureHomeSchema', 1],
  ['ensureHomeSchemaAndIdentity', 1],
  ['prepareRuntime', 1],
  ['prepareDesktopRuntime', 1],
  ['read', 0],
])('tells the app when it takes long: `%s` %i', async (operation, times) => {
  const root = makeTempDir('station-bridge-tells-');
  request.value = JSON.stringify({
    home: join(root, 'home'),
    ...(operation === 'prepareDesktopRuntime' ? { root } : {}),
  });
  process.argv = [argv[0], 'bridge', operation];
  const { runInstanceRegistryBridge } = await import(
    '../instance-registry-bridge.js'
  );
  await expect(runInstanceRegistryBridge()).rejects.toThrow(
    'STATION_HOME_NOT_YOURS',
  );
  expect(report).toHaveBeenCalledTimes(times);
});

test.each([
  ['before', 1, false],
  ['after', 2, true],
])(
  'the app hears once what its helper could not write down, %s the home is made',
  async (_name, changedAtLook, made) => {
    const home = join(makeTempDir('station-bridge-changed-'), 'home');
    request.value = JSON.stringify({ home });
    process.argv = [argv[0], 'bridge', 'ensureHomeSchema'];
    Object.assign(world, { yours: true, changedAtLook });
    const { runInstanceRegistryBridge } = await import(
      '../instance-registry-bridge.js'
    );
    await expect(runInstanceRegistryBridge()).rejects.toMatchObject({
      code: 'STATION_OTHERS_FILES_CHANGED',
    });
    expect(existsSync(home)).toBe(made);
  },
);

test('the app waits longer for exactly the requests that close everything', () => {
  const root = join(import.meta.dirname, '../../..');
  const bridge = readFileSync(
    join(root, 'src-server/tools/instance-registry-bridge.ts'),
    'utf8',
  );
  const app = readFileSync(join(root, 'src-desktop/src/lib.rs'), 'utf8');
  const names = (text: string | undefined) =>
    [...(text ?? '').matchAll(/['"](\w+)['"]/g)].map(([, name]) => name).sort();
  const closing = names(/BEFORE_A_START[^[]*\[([^\]]*)\]/.exec(bridge)?.[1]);
  expect(closing).toHaveLength(4);
  expect(
    names(
      /let closes_data_folder = matches!\(\s*operation,([^)]*)\);/.exec(
        app,
      )?.[1],
    ),
  ).toEqual(closing);
  expect(app).toMatch(
    /target_os = "windows"\) && closes_data_folder \{[^}]*DATA_FOLDER_LOOK_LIMIT\s*\}/,
  );
});
