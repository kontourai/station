import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type {
  LayoutConfig,
  LayoutReadView,
} from '@kontourai/station-contracts/layout';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { expect, test } from 'vitest';
import { readJson } from '../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { createPersonalLayoutRoutes } from '../../routes/me/personal-layouts.js';
import { ownedLayoutStore } from '../../services/layouts/personal-layout-service.js';
import { FileStorageAdapter } from '../file-storage-adapter.js';
import { layoutOwnerDirectory } from '../layout-owner-storage.js';
import { runStartupMigrations } from '../migration.js';
import { stagePersonalBoardRecovery } from '../migrations/personal-board-recovery.js';

const temp = trackTempDirs();
const alice = humanPrincipal('oidc', 'alice', 'Alice');
const bob = humanPrincipal('oidc', 'bob', 'Bob');
const timestamp = '2026-11-11T10:00:00Z';
const age = { createdAt: timestamp, updatedAt: timestamp };
const dashboard = {
  version: 1,
  name: 'Review',
  description: '',
  sections: [
    {
      id: 'a',
      title: 'Next',
      kind: 'tasks',
      width: 'full',
      limit: 5,
      projectSlug: 'mobile',
    },
    {
      id: 'b',
      title: 'Check',
      kind: 'tasks',
      width: 'full',
      limit: 4,
      projectSlug: 'web',
    },
    {
      id: 'notes',
      title: 'Private',
      kind: 'note',
      width: 'half',
      body: 'Do not publish',
    },
    {
      id: 'urls',
      title: 'Docs',
      kind: 'links',
      width: 'half',
      links: [{ label: 'Web', href: '/projects/web' }],
    },
  ],
};
const dashboardProposal = { ...dashboard, name: 'Unpublished version' };
const tabs = [
  {
    id: 'chart',
    label: 'Chart',
    component: { kind: 'plugin-component', name: 'chart-pane' },
  },
];

function seed(
  home: string,
  slug: string,
  config: LayoutConfig['config'],
  principal = alice,
  subject?: LayoutConfig['subject'],
) {
  const owner = { kind: 'principal', principal } as const;
  const layout: LayoutConfig = {
    owner,
    id: slug,
    slug,
    name: slug,
    type: 'custom',
    config,
    subject,
    ...age,
  };
  const dir = layoutOwnerDirectory(home, owner);
  mkdirSync(dir, { recursive: true });
  const source = join(dir, `${slug}.json`);
  const bytes = `${JSON.stringify(layout, null, 2)}\n`;
  writeFileSync(source, bytes);
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  const tempBackupDir = join(
    home,
    'layouts',
    'personal-board-recovery',
    hash(principal.id),
  );
  const backup = join(tempBackupDir, `${hash(slug)}.${hash(bytes)}.json`);
  return { source, bytes, tempBackupDir, backup };
}

function routes(home: string, principal: typeof alice, member = true) {
  return createPersonalLayoutRoutes(
    ownedLayoutStore(new FileStorageAdapter(home)),
    {
      resolvePrincipal: () => principal,
      listAgents: async () => [],
      canSeePlugin: () => false,
      canUseProject: async () => member,
    },
  );
}

test('clean startup and repeat leave an empty library and no phantom Project', async () => {
  const home = temp('clean-layouts-');
  await runStartupMigrations(home);
  await runStartupMigrations(home);
  expect(existsSync(join(home, 'projects'))).toBe(false);
  expect(existsSync(join(home, 'layouts', 'personal-board-recovery'))).toBe(
    false,
  );
  for (const person of [alice, bob]) {
    const response = await routes(home, person).request('/layouts');
    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({ data: [] });
  }
});

test('upgrade preserves mixed and draft-only work per owner, ordinary tabs and Project scope', async () => {
  const home = temp('upgrade-layouts-');
  const storage = new FileStorageAdapter(home);
  await storage.createProject({
    slug: 'web',
    name: 'Web',
    id: 'web-id',
    ...age,
  });
  const project: LayoutConfig = {
    projectSlug: 'web',
    slug: 'shared',
    id: 'shared-id',
    name: 'Shared',
    type: 'custom',
    config: {
      dashboard,
      tabs: [
        {
          id: 'console',
          component: { kind: 'builtin-component', name: 'workspace-board' },
        },
      ],
    },
    ...age,
  };
  await storage.createLayout('web', project);
  const desk = seed(home, 'desk', {
    dashboard,
    dashboardProposal,
    tabs,
    plugin: 'charts',
  });
  const draft = seed(home, 'desk', { dashboardProposal }, bob);
  const plain = seed(home, 'app', { plugin: 'charts', tabs });
  const subject = seed(home, 'mine', {}, alice, {
    kind: 'project',
    projectSlug: 'web',
  });
  await storage.writeOwnedLayoutOrder({ kind: 'principal', principal: alice }, [
    'mine',
    'desk',
    'app',
  ]);
  await runStartupMigrations(home);
  const root = join(home, 'layouts', 'personal-board-recovery');
  expect(readdirSync(root).sort()).toEqual(
    [
      'complete.json',
      'inventory.json',
      ...[desk.tempBackupDir, draft.tempBackupDir].map((p) =>
        p.slice(root.length + 1),
      ),
    ].sort(),
  );
  const manifest = readFileSync(join(root, 'inventory.json'), 'utf8');
  for (const secret of [
    'Do not publish',
    'Unpublished version',
    'Alice',
    'Bob',
    'charts',
    'mobile',
    'web',
  ])
    expect(manifest).not.toContain(secret);
  expect(Object.values(JSON.parse(manifest).owners)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        layouts: 3,
        saved: 1,
        drafts: 1,
        subjects: 1,
        scope: 'principal',
        notes: 2,
        links: 2,
        filters: 4,
        pluginReferences: 2,
      }),
      expect.objectContaining({ layouts: 1, saved: 0, draftOnly: 1 }),
      expect.objectContaining({
        scope: 'project',
        layouts: 1,
        saved: 1,
        drafts: 0,
        tabs: 1,
      }),
    ]),
  );
  for (const item of [desk, draft]) {
    expect(JSON.parse(readFileSync(item.backup, 'utf8'))).toEqual({
      bytes: item.bytes,
    });
    expect(readdirSync(item.tempBackupDir)).toHaveLength(1);
    if (process.platform !== 'win32')
      expect(lstatSync(item.backup).mode & 0o077).toBe(0);
  }
  for (const item of [desk, draft, plain, subject])
    expect(readFileSync(item.source, 'utf8')).toBe(item.bytes);
  const fresh = new FileStorageAdapter(home);
  expect(fresh.getLayout('web', 'shared')).toEqual(project);
  expect(
    fresh.readOwnedLayoutOrder({ kind: 'principal', principal: alice }),
  ).toEqual(['mine', 'desk', 'app']);
  const reader = routes(home, alice);
  const response = await reader.request('/layouts/desk');
  expect(response.status).toBe(200);
  expect(
    (await readJson<{ data: LayoutReadView }>(response)).data,
  ).toMatchObject({
    id: 'desk',
    config: { dashboard, dashboardProposal, tabs },
    paneReferences: { unavailableTabIds: ['chart'] },
  });
  const other = routes(home, bob);
  const bobDesk = await other.request('/layouts/desk');
  expect(bobDesk.status).toBe(200);
  expect(
    (await readJson<{ data: LayoutReadView }>(bobDesk)).data.config,
  ).toEqual({ dashboardProposal });
  expect((await reader.request('/layouts/mine')).status).toBe(200);
  for (const denied of [other, routes(home, alice, false)]) {
    const hidden = await denied.request('/layouts/mine');
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).toEqual(
      await (await denied.request('/layouts/absent')).text(),
    );
  }
  const before = lstatSync(desk.backup).ino;
  await runStartupMigrations(home);
  expect(lstatSync(desk.backup).ino).toBe(before);
  expect(readdirSync(desk.tempBackupDir)).toHaveLength(1);
});

test('a revoked Project subject stays hidden and its owner can still erase the private copy', async () => {
  const home = temp('subject-recovery-');
  const storage = new FileStorageAdapter(home);
  await storage.createProject({
    slug: 'web',
    name: 'Web',
    id: 'web-id',
    ...age,
  });
  const subject = { kind: 'project', projectSlug: 'web' } as const;
  const item = seed(
    home,
    'mine',
    { dashboard, dashboardProposal },
    alice,
    subject,
  );
  const peer = seed(home, 'mine', { dashboardProposal }, bob);
  await runStartupMigrations(home);
  const allowed = await routes(home, alice).request('/layouts/mine');
  expect(allowed.status).toBe(200);
  expect((await readJson(allowed)).data).toMatchObject({
    subject,
    config: { dashboard, dashboardProposal },
  });
  const revoked = routes(home, alice, false);
  expect(existsSync(item.backup)).toBe(true);
  const denied = await revoked.request('/layouts/mine');
  expect(denied.status).toBe(404);
  expect(await denied.text()).toBe(
    await (await revoked.request('/layouts/absent')).text(),
  );
  const listing = await revoked.request('/layouts');
  expect(listing.status).toBe(200);
  expect((await readJson(listing)).data).toEqual([]);
  expect(
    (await revoked.request('/layouts/mine', { method: 'DELETE' })).status,
  ).toBe(200);
  await runStartupMigrations(home);
  expect(existsSync(item.source)).toBe(false);
  expect(existsSync(item.backup)).toBe(false);
  expect(JSON.parse(readFileSync(peer.backup, 'utf8')).bytes).toBe(peer.bytes);
  expect((await routes(home, alice).request('/layouts/mine')).status).toBe(404);
});

test.each([
  { dashboard },
  { dashboardProposal },
  { dashboard, dashboardProposal },
])(
  'private saved work survives rename and cannot be replaced, copied or published (case %#)',
  async (config) => {
    const home = temp('layout-recovery-');
    const storage = new FileStorageAdapter(home);
    await storage.createProject({
      slug: 'web',
      name: 'Web',
      id: 'web-id',
      ...age,
    });
    const item = seed(home, 'pending', config);
    await runStartupMigrations(home);
    const app = routes(home, alice);
    const write = (path: string, method: string, body: unknown) =>
      app.request(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const path = '/layouts/pending';
    expect((await write(path, 'PUT', { config: { tabs: [] } })).status).toBe(
      400,
    );
    expect(
      (await write(path + '/promote', 'POST', { projectSlug: 'web' })).status,
    ).toBe(409);
    expect(storage.listLayouts('web')).toEqual([]);
    expect(
      (await write(path + '/clone', 'POST', { slug: 'copy' })).status,
    ).toBe(409);
    expect(existsSync(item.backup)).toBe(true);
    expect((await write(path, 'PUT', { name: 'New name' })).status).toBe(200);
    await runStartupMigrations(home);
    expect(existsSync(item.backup)).toBe(false);
    const reopened = routes(home, alice);
    expect(
      (await readJson(await reopened.request('/layouts'))).data,
    ).toMatchObject([
      { slug: 'pending', name: 'New name', personalOnly: true },
    ]);
    expect((await readJson(await reopened.request(path))).data.config).toEqual(
      config,
    );
  },
);

test('interrupted staging resumes once without overwriting a verified copy', async () => {
  const home = temp('resume-layouts-');
  const first = seed(home, 'a', { dashboard });
  const second = seed(home, 'b', { dashboardProposal });
  const root = join(home, 'layouts', 'personal-board-recovery');
  mkdirSync(first.tempBackupDir, { recursive: true, mode: 0o700 });
  mkdirSync(second.backup);
  expect(await stagePersonalBoardRecovery(home)).toBe('refused');
  expect(existsSync(first.backup)).toBe(true);
  expect(existsSync(join(root, 'complete.json'))).toBe(false);
  const identity = lstatSync(first.backup).ino;
  renameSync(second.backup, join(home, 'obstruction'));
  const partial = `${second.backup}.123.${randomUUID()}.tmp`;
  writeFileSync(partial, second.bytes.slice(0, -8));
  await runStartupMigrations(home);
  expect(existsSync(partial)).toBe(false);
  expect(existsSync(join(root, 'complete.json'))).toBe(true);
  expect(lstatSync(first.backup).ino).toBe(identity);
  expect(JSON.parse(readFileSync(second.backup, 'utf8')).bytes).toBe(
    second.bytes,
  );
  expect(readdirSync(first.tempBackupDir)).toHaveLength(2);
});

test('deletion during interrupted recovery removes only this owner’s partial copy', async () => {
  const home = temp('partial-layouts-');
  const mine = seed(home, 'desk', { dashboardProposal });
  const peer = seed(home, 'desk', { dashboardProposal }, bob);
  const partial = (item: typeof mine) => {
    mkdirSync(item.tempBackupDir, { recursive: true, mode: 0o700 });
    const file = `${item.backup}.123.${randomUUID()}.tmp`;
    writeFileSync(file, item.bytes.slice(0, -8));
    return file;
  };
  const ownPartial = partial(mine);
  const otherPartial = partial(peer);
  const response = await routes(home, alice).request('/layouts/desk', {
    method: 'DELETE',
  });
  expect(response.status).toBe(200);
  expect(existsSync(mine.source)).toBe(false);
  expect(existsSync(ownPartial)).toBe(false);
  expect(readFileSync(otherPartial, 'utf8')).toBe(peer.bytes.slice(0, -8));
});

test.each(['source', 'copy', 'owner'] as const)(
  'refuses a changed %s during recovery without publishing over it',
  async (change) => {
    const home = temp('refuse-layouts-');
    const item = seed(home, 'desk', { dashboard });
    const receipt = join(
      home,
      'layouts',
      'personal-board-recovery',
      'complete.json',
    );
    expect(await stagePersonalBoardRecovery(home)).toBe('complete');
    unlinkSync(receipt);
    const path = change === 'copy' ? item.backup : item.source;
    const next =
      change === 'owner'
        ? item.bytes.replaceAll('alice', 'bob')
        : item.bytes.replace('Do not publish', 'Changed');
    writeFileSync(path, next);
    expect(await stagePersonalBoardRecovery(home)).toBe('refused');
    expect(readFileSync(path, 'utf8')).toBe(next);
    expect(existsSync(receipt)).toBe(false);
    expect(readdirSync(item.tempBackupDir)).toHaveLength(1);
  },
);

test('refuses linked recovery storage without writing outside the home', async () => {
  const home = temp('linked-layouts-');
  const elsewhere = temp('unrelated-');
  seed(home, 'desk', { dashboard });
  symlinkSync(
    elsewhere,
    join(home, 'layouts', 'personal-board-recovery'),
    'junction',
  );
  expect(await stagePersonalBoardRecovery(home)).toBe('refused');
  expect(readdirSync(elsewhere)).toEqual([]);
});
