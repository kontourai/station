import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs';

/** The `station stop` commands, by instance; one in `stuck` does not stop. */
const cli = vi.hoisted(() => ({
  stopped: [] as string[],
  stuck: new Set<string>(),
}));
vi.mock('node:child_process', async (importOriginal) => {
  const { promisify } = await import('node:util');
  const execFile = Object.assign(vi.fn(), {
    [promisify.custom]: async (_file: string, args: string[]) => {
      const instance = args
        .find((arg) => arg.startsWith('--instance='))!
        .slice('--instance='.length);
      if (!args.includes('stop')) throw new Error(`Unexpected ${args}`);
      if (cli.stuck.has(instance)) throw new Error(`${instance} is stuck`);
      cli.stopped.push(instance);
      return { stdout: '', stderr: '' };
    },
  });
  return { ...(await importOriginal<object>()), execFile };
});

import {
  endLiveStations,
  type LiveStation,
} from '../../tests/helpers/live-station-task';

const makeTempDir = trackTempDirs();
let checkout: string;
beforeEach(() => {
  cli.stopped.length = 0;
  cli.stuck.clear();
  checkout = makeTempDir('live-station-end-');
  vi.spyOn(process, 'cwd').mockReturnValue(checkout);
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** A Station a test started, with the two folders its build leaves. */
function built(instance: string): { live: LiveStation } {
  for (const kind of ['server', 'ui']) {
    const folder = join(checkout, `dist-${kind}-${instance}`);
    mkdirSync(folder);
    writeFileSync(join(folder, 'index.js'), '');
  }
  return {
    live: {
      api: '',
      home: join(checkout, 'root', 'instances', 'e2e'),
      instance,
      serverPort: 4100,
      ui: '',
      uiPort: 4104,
    },
  };
}
const left = () => readdirSync(checkout).sort();

test('a test leaves no build behind, and no other build goes', async () => {
  const stations = [
    built('chat-source-1798418689574-p9kipl'),
    built('chat-receiver-1798418689575-4xpl9q'),
  ];
  mkdirSync(join(checkout, 'dist-ui'));
  built('e2e-product-1798418534925-kgsuze');

  expect(await endLiveStations(stations)).toEqual([]);

  // The last one started ends first.
  expect(cli.stopped).toEqual([
    'chat-receiver-1798418689575-4xpl9q',
    'chat-source-1798418689574-p9kipl',
  ]);
  expect(left()).toEqual([
    'dist-server-e2e-product-1798418534925-kgsuze',
    'dist-ui',
    'dist-ui-e2e-product-1798418534925-kgsuze',
  ]);
});

test('one that does not stop is reported and keeps its build, the other still goes', async () => {
  const stuck = 'chat-source-1798418689574-p9kipl';
  const stations = [built(stuck), built('chat-receiver-1798418689575-4xpl9q')];
  cli.stuck.add(stuck);

  const [failure, ...more] = await endLiveStations(stations);

  expect(more).toEqual([]);
  expect(String(failure)).toContain(`${stuck} is stuck`);
  expect(left()).toEqual([`dist-server-${stuck}`, `dist-ui-${stuck}`]);
});

test('a build that no test made is never removed', async () => {
  const [failure] = await endLiveStations([built('default')]);
  expect(String(failure)).toContain("Not a test's own Station: default");
  expect(existsSync(join(checkout, 'dist-ui-default'))).toBe(true);
});
