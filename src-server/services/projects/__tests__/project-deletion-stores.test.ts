import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { tracesInHome } from '../../../runtime/routes/__tests__/helpers/traces-in-home.js';
import { AgentStewardshipStore } from '../../agents/agent-stewardship-store.js';
import { DeviceShareStore } from '../../devices/device-shares.js';
import {
  PullRequestFeedbackStore,
  pullRequestFeedbackStorePath,
} from '../../pull-requests/pull-request-feedback-store.js';
import { projectStoreSteps } from '../project-deletion-stores.js';
import {
  fillProjectStores,
  writeSharedRecords,
} from './helpers/fill-project-stores.js';

const temp = trackTempDirs();

function setup() {
  const home = temp('project-deletion-stores-');
  const steps = () =>
    projectStoreSteps({
      home,
      storage: new FileStorageAdapter(home),
      deviceShares: () => undefined,
    });
  return {
    home,
    steps,
    /** The steps that didn't finish, by name. */
    async clean(note: { id: string; slug: string; at?: string }) {
      const open: string[] = [];
      for (const step of steps().steps)
        if ((await step.run(note)) === false) open.push(step.name);
      return open;
    },
  };
}

test('every store loses the names, addresses and texts of the deleted Project, and nothing of another', async () => {
  const f = setup();
  const pier = { id: randomUUID(), slug: 'xylopier' };
  const birch = { id: randomUUID(), slug: 'xylobirch' };
  await fillProjectStores(f.home, pier, 'qxzimtlaterne');
  await fillProjectStores(f.home, birch, 'qxwombatkanne');
  writeSharedRecords(f.home, [pier, birch]);
  const of = ({ id, slug }: typeof pier, word: string) =>
    tracesInHome(f.home, [id, slug, word]);
  const places = of(birch, 'qxwombatkanne');
  // The search sees every store: one place, or more, for each step.
  for (const place of [
    'config/project-bindings.json',
    'project-s3-sources.json',
    'devices/shares.json',
    'security/agent-stewardship.json',
    'security/tool-library.json',
    'project-chat-last-used.json',
    'open-factory/runs.json',
    'proposed-changes.json',
    'pull-request-feedback/pull-request-feedback.sqlite#head_reviews',
    'pull-request-feedback/pull-request-feedback.sqlite#project_defaults',
  ])
    expect(places).toContain(place);
  for (const folder of [
    'project-working-configuration/',
    'operator-setup/',
    'knowledge-document-imports/',
    'project-creation-requests/',
  ])
    expect(places.some((place) => place.startsWith(folder))).toBe(true);

  expect(await f.clean(pier)).toEqual([]);

  // Only the bare receipt: its ID keeps a late repeat from making it again.
  const left = of(pier, 'qxzimtlaterne');
  expect(left.length).toBeGreaterThan(0);
  for (const place of left) {
    expect(place).toMatch(/^project-creation-requests\//);
    const receipt = readFileSync(join(f.home, place), 'utf8');
    expect(receipt).not.toContain('qxzimtlaterne');
    expect(receipt).not.toContain(pier.slug);
  }
  // Without the earlier version that some stores keep beside the file.
  const current = (all: string[]) =>
    all.filter((place) => !place.endsWith('.previous'));
  expect(current(of(birch, 'qxwombatkanne'))).toEqual(current(places));
  // Once more is no harm, and the slow part finds a clean file.
  expect(await f.clean(pier)).toEqual([]);
  for (const step of f.steps().atNextStart)
    expect(await step.run(pier)).toBe(true);
});

test('makes no files where nothing was ever stored', async () => {
  const f = setup();
  const note = { id: randomUUID(), slug: 'xylopier' };
  await f.clean(note);
  for (const step of f.steps().atNextStart) await step.run(note);
  expect(tracesInHome(f.home, [note.id, note.slug])).toEqual([]);
});

test('an Agent that was held stays held, without the people of the Project', async () => {
  const f = setup();
  const store = new AgentStewardshipStore(f.home);
  const maintainer = { principalId: 'human:deployment:theo', display: 'Theo' };
  const admin = { principalId: 'human:deployment:mara', display: 'Mara' };
  const act = (slug: string, action: string, from: number, to?: object) =>
    store.apply(
      { slug, projectId: 'id-pier', action, from, actor: admin, to } as never,
      async () => {},
    );
  await act('scout', 'offer', 0, maintainer);
  await act('scout', 'suspend', 1);
  await act('free', 'offer', 0, maintainer);
  await store.forgetProject('id-pier');
  expect(() => store.assertMayWork('scout')).toThrow('suspended');
  expect(store.record('scout')).toMatchObject({ history: [] });
  expect(JSON.stringify(store.record('scout'))).not.toContain('Theo');
  expect(store.record('free')).toBeUndefined();
});

test('reviews of a new Project with the same name stay', async () => {
  const f = setup();
  const old = { id: randomUUID(), slug: 'xylopier' };
  await fillProjectStores(f.home, old, 'qxzimtlaterne');
  const path = pullRequestFeedbackStorePath(f.home);
  const review = (startedAt: string, prKey: string) => {
    const store = new PullRequestFeedbackStore(path);
    store.writeHeadReview({
      prKey,
      headSha: 'b'.repeat(40),
      projectSlug: old.slug,
      state: 'reviewed',
      requiredIds: [],
      findings: [],
      others: 0,
      startedAt,
      rerun: 0,
    });
    store.close();
  };
  review('2026-12-24T10:00:00.000Z', 'new');
  await f.clean({ ...old, at: '2026-12-24T09:00:00.000Z' });
  const store = new PullRequestFeedbackStore(path);
  expect(store.headReviews('new')).toHaveLength(1);
  expect(store.headReviews(`github.com/example/${old.slug}#1`)).toEqual([]);
  store.close();
});

test('uses the device shares that are kept in memory, so they are not written back', async () => {
  const f = setup();
  const live = new DeviceShareStore(f.home);
  const share = (projectId: string) =>
    live.add(
      projectId,
      {
        hostId: 'local',
        platform: 'ios',
        deviceId: randomUUID().toUpperCase(),
        label: 'Test phone',
      },
      'operator',
    );
  share('id-pier');
  const { steps } = projectStoreSteps({
    home: f.home,
    storage: new FileStorageAdapter(f.home),
    deviceShares: () => live,
  });
  for (const step of steps) await step.run({ id: 'id-pier', slug: 'pier' });
  share('id-birch');
  expect(
    readFileSync(join(f.home, 'devices', 'shares.json'), 'utf8'),
  ).not.toContain('id-pier');
});
