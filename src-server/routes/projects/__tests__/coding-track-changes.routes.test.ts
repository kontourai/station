/**
 * "Track changes" over HTTP: who may ask and start it, and for which folder.
 * What it does to a folder is `track-changes.process.test.ts`.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import type { FileTreeService } from '../../../services/projects/file-tree-service.js';
import {
  TrackChanges,
  type WorkInFolder,
} from '../../../services/projects/track-changes/track-changes.js';
import { createCodingRoutes } from '../coding.js';

const temp = trackTempDirs();
let folder: string;
beforeEach(() => {
  folder = realpathSync(temp('coding-track-changes-'));
  writeFileSync(join(folder, 'a.txt'), '1');
  writeFileSync(join(folder, '.env'), 'KEY=1');
});

function routes({
  principal = LOCAL_OPERATOR_PRINCIPAL_ID,
  who = { id: principal },
  onStep,
  work = 'nobody',
  without = false,
}: {
  principal?: string;
  /** Whom each request is from by now. */
  who?: { id: string };
  onStep?: (step: string) => void;
  work?: WorkInFolder;
  /** A Station that wired nothing for it. */
  without?: boolean;
} = {}) {
  return createCodingRoutes({} as unknown as FileTreeService, {
    memberCaller: async () => undefined,
    resolveProjectFolder: (slug) => (slug === 'acme' ? folder : undefined),
    visibility: {
      resolvePrincipal: () => ({
        id: who.id,
        kind: 'human',
        display: 'Fixture',
      }),
    },
    ...(without
      ? {}
      : {
          trackChanges: new TrackChanges({
            stationHome: temp('station-home-'),
            workIn: async () => work,
            ...(onStep ? { onStep } : {}),
          }),
        }),
  });
}
type App = ReturnType<typeof routes>;
const read = (app: App, path = folder) =>
  app.request(
    `/git/track-changes?${new URLSearchParams({ projectSlug: 'acme', path })}`,
  );
const send = (app: App, method: 'POST' | 'DELETE', body: object) =>
  app.request('/git/track-changes', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectSlug: 'acme', path: folder, ...body }),
  });
/** Looks first, as the card does, and presses for what it saw. */
async function start(app: App, path = folder) {
  const seen = (await data(await read(app, path))) as
    | { fingerprint?: string }
    | undefined;
  return send(app, 'POST', { path, fingerprint: seen?.fingerprint });
}
const undo = (app: App, path = folder) => send(app, 'DELETE', { path });
const saved = (app: App) =>
  vi.waitFor(
    async () =>
      expect(await data(await read(app))).not.toEqual({ state: 'saving' }),
    { timeout: 20_000, interval: 50 },
  );
const data = async (response: Response) =>
  ((await response.json()) as { data: unknown }).data;

test('the operator reads what would happen, starts it, and follows it', async () => {
  const app = routes();
  expect(await data(await read(app))).toEqual({
    state: 'offer',
    files: 1,
    fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    leavesOut: ['.env'],
  });
  expect(await data(await start(app))).toEqual({ state: 'saving' });
  await saved(app);
  expect(await data(await read(app))).toEqual({
    state: 'none',
    undo: true,
    leavesOut: ['.env'],
  });
  expect(existsSync(join(folder, '.git'))).toBe(true);
  expect(await data(await undo(app))).toMatchObject({ state: 'undone' });
  expect(existsSync(join(folder, '.git'))).toBe(false);
});

test('a press for another list, or for none, shows the folder again and saves nothing', async () => {
  const app = routes();
  const { fingerprint } = (await data(await read(app))) as {
    fingerprint: string;
  };
  writeFileSync(join(folder, 'credentials.json'), '{}');
  for (const body of [{ fingerprint }, {}])
    expect(await data(await send(app, 'POST', body))).toMatchObject({
      state: 'look-again',
      offer: { state: 'offer', leavesOut: ['.env', 'credentials.json'] },
    });
  expect(existsSync(join(folder, '.git'))).toBe(false);
});

test('rights and the Project’s folder are asked again before it is in place', async () => {
  for (const change of ['principal', 'folder'] as const) {
    const who = { id: LOCAL_OPERATOR_PRINCIPAL_ID };
    const original = folder;
    let changed = false;
    const app = routes({
      who,
      onStep: (step) => {
        if (step !== 'place') return;
        changed = true;
        if (change === 'principal') who.id = 'someone-else';
        else folder = realpathSync(temp('another-folder-'));
      },
    });
    expect(await data(await start(app))).toEqual({ state: 'saving' });
    await vi.waitFor(
      () => {
        expect(changed).toBe(true);
        expect(
          readdirSync(original).filter((name) => name.startsWith('.station')),
        ).toEqual([]);
      },
      { timeout: 20_000, interval: 50 },
    );
    folder = original;
    who.id = LOCAL_OPERATOR_PRINCIPAL_ID;
    await saved(app);
    expect(await data(await read(app))).toMatchObject({
      state: 'offer',
      failed: 'not-allowed',
    });
    expect(existsSync(join(original, '.git'))).toBe(false);
  }
});

test('nobody else reads the offer, starts it or undoes it', async () => {
  const app = routes({ principal: 'someone-else' });
  for (const response of [await read(app), await start(app), await undo(app)])
    expect(response.status).toBe(403);
  expect(existsSync(join(folder, '.git'))).toBe(false);
});

test('a view of a folder inside the Project starts nothing, there or for the whole of it', async () => {
  const site = join(folder, 'site');
  mkdirSync(site);
  expect(await data(await read(routes(), site))).toEqual({ state: 'none' });
  expect(await data(await start(routes(), site))).toMatchObject({
    state: 'look-again',
  });
  expect(existsSync(join(folder, '.git'))).toBe(false);
  expect(existsSync(join(site, '.git'))).toBe(false);
});

test('an agent in the folder: it says so, and the folder stays as it is', async () => {
  expect(await data(await start(routes({ work: 'somebody' })))).toEqual({
    state: 'busy',
  });
  expect(existsSync(join(folder, '.git'))).toBe(false);
});

test('a Station without it offers nothing', async () => {
  expect(await data(await read(routes({ without: true })))).toEqual({
    state: 'none',
  });
  expect(await data(await start(routes({ without: true })))).toMatchObject({
    state: 'look-again',
  });
});
