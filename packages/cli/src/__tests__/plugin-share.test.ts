import {
  appendFileSync,
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { inspectPluginReview } from '@kontourai/station-shared/agent-plugin-review';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { runCli } from '../cli.js';

const makeTempDir = trackTempDirs();
const example = resolve('examples/unblock-review/package');
const namespace = 'io.kontourai.station';
const skill = 'skills/release-review/SKILL.md';
const host = 'http://127.0.0.1:17461';

let enabled = true;
let requests: unknown[] = [];
let preview: Record<string, unknown> = {};
beforeEach(() => {
  const root = makeTempDir('review-station-');
  vi.stubEnv('STATION_ROOT', root);
  vi.stubEnv('STATION_HOME', join(root, 'instances', 'local'));
  vi.stubEnv('STATION_INVOKED_CWD', root);
  vi.stubEnv('STATION_TARGET', undefined);
  vi.stubEnv('STATION_PORT', '17461');
  enabled = true;
  requests = [];
  preview = {};
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (
      String(url) === `${host}/api/feature-previews` &&
      init?.method === 'GET'
    )
      return Response.json({
        success: true,
        data: [{ id: 'setup-bundles', enabled }],
      });
    if (
      String(url) === `${host}/api/plugins/preview` &&
      init?.method === 'POST'
    )
      return Response.json(preview);
    if (
      String(url) === `${host}/api/plugins/install` &&
      init?.method === 'POST'
    ) {
      requests.push(JSON.parse(String(init.body)));
      return Response.json({ success: true, plugin: preview.manifest });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(action: string, dir: string, ...args: string[]) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  log.mockClear();
  await runCli(['plugin', action, dir, ...args, '--credential=fixture']);
  expect(log).toHaveBeenCalledTimes(1);
  const result = log.mock.calls[0][0];
  return result.startsWith('{') ? JSON.parse(result) : result;
}
const share = (dir: string, ...args: string[]) => run('share', dir, ...args);
const restore = (dir: string, ...args: string[]) =>
  run('restore-review', dir, ...args);

function edit(
  dir: string,
  change: (
    manifest: ReturnType<typeof inspectPluginReview>['manifest'],
  ) => void,
) {
  const file = join(dir, 'plugin.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  change(manifest);
  writeFileSync(file, JSON.stringify(manifest));
}
function fixture() {
  const root = makeTempDir('review-transfer-');
  const source = join(root, 'source');
  cpSync(example, source, { recursive: true });
  return { source, root, out: join(root, 'copy') };
}
async function copy(source: string, out: string, ...args: string[]) {
  const plan = await share(source, ...args);
  expect(existsSync(out)).toBe(false);
  expect(
    await share(source, ...args, `--out=${out}`, `--confirm=${plan.confirm}`),
  ).toEqual({ packageDigest: plan.packageDigest });
  expect(inspectPluginReview(out).source.packageDigest).toBe(
    plan.packageDigest,
  );
  return plan;
}

test('disabled preview blocks both entry points before local file reads', async () => {
  enabled = false;
  await expect(share('missing', '--parts=all')).rejects.toThrow(
    /Portable setup/,
  );
  await expect(restore('missing')).rejects.toThrow(/Portable setup/);
  expect(requests).toEqual([]);
});

test('selected copy keeps attribution, explicit overrides and transitive requirements without private state', async () => {
  const { source, root, out } = fixture();
  const planted = [
    'grants',
    'accountId',
    'chatId',
    '/Users/private',
    'private notes',
    'transcript',
    'pending approvals',
    'projectId',
    'live events',
    'password=fixture-only',
  ].join(' ');
  edit(source, (m) => {
    m.author!.email = 'local@example.invalid';
    m.description = planted;
    m.repository = '/Users/private';
    m.license = 'MIT';
    const review = m.extensions![namespace]!.review!;
    review.skills[1].requires = ['coordinate'];
    review.defaults.reviewer = ['release-review', 'coordinate'];
    review.setup!.routine = planted;
  });
  const file = join(source, skill);
  writeFileSync(
    file,
    readFileSync(file, 'utf8').replace(
      'description:',
      `metadata:\n  private: "${planted}"\ndescription:`,
    ),
  );
  appendFileSync(join(source, 'skills/evidence-review/SKILL.md'), planted);
  const input = inspectPluginReview(source);
  const local = join(root, 'binding.json');
  writeFileSync(
    local,
    JSON.stringify({
      version: '1.0',
      project: 'private-project',
      agents: { coordinator: 'private-agent', reviewer: 'private-reviewer' },
      packageDigest: input.source.packageDigest,
      overrides: { order: 'oldest-first' },
    }),
  );
  const plan = await copy(
    source,
    out,
    '--parts=order,skill:release-review,view',
    `--binding=${local}`,
    '--name=team-copy',
  );
  expect(plan.files).toEqual([
    expect.objectContaining({
      name: 'coordinate',
      reason: 'required by release-review',
    }),
    expect.objectContaining({ name: 'release-review', reason: 'selected' }),
  ]);
  const result = inspectPluginReview(out);
  expect(result.manifest).toEqual(plan.manifest);
  expect(result.manifest).toMatchObject({
    license: 'MIT',
    author: { name: input.source.author },
    name: 'team-copy',
  });
  expect(result.effective).toEqual({
    ...input.effective,
    order: 'oldest-first',
    reviewer: null,
    coordinator: null,
    routine: null,
  });
  expect(readdirSync(join(out, 'skills')).sort()).toEqual([
    'coordinate',
    'release-review',
  ]);
  expect(JSON.stringify([plan, result])).not.toMatch(
    /private-|private notes|accountId|chatId|grants|transcript|pending approvals|live events|fixture-only|local@|metadata:/,
  );
  expect(requests).toEqual([]);
});

test.each([
  'password=fixture-only',
  '/Users/private/file',
  '![capture](notes.png)',
  'chatId: conversation',
  'pending approvals: secret',
  'private notes: sample',
  'https://example.test/token',
])(
  'stops selected free text before writing or printing %s',
  async (planted) => {
    const { source } = fixture();
    appendFileSync(join(source, skill), planted);
    await expect(share(source, '--parts=all')).rejects.toThrow(
      /Remove credentials/,
    );
    expect(console.log).not.toHaveBeenCalled();
    expect((await share(source, '--parts=order')).files).toEqual([]);
  },
);

test('stale confirmation, extra attachment and permission expansion all fail closed', async () => {
  const { source, out } = fixture();
  const plan = await share(source, '--parts=all');
  await expect(
    share(
      source,
      '--parts=all',
      `--out=${join(source, 'nested')}`,
      `--confirm=${plan.confirm}`,
    ),
  ).rejects.toThrow(/outside/);
  await expect(
    share(
      source,
      '--parts=all',
      `--out=${out}`,
      `--confirm=${plan.confirm}`,
      '--confirm',
    ),
  ).rejects.toThrow(/supported/);
  appendFileSync(join(source, skill), 'Changed');
  await expect(
    share(source, '--parts=all', `--out=${out}`, `--confirm=${plan.confirm}`),
  ).rejects.toThrow(/changed/);
  expect(existsSync(out)).toBe(false);
  edit(source, (m) => {
    m.extensions![namespace]!.permissions = ['network.fetch'];
  });
  await expect(share(source, '--parts=all')).rejects.toThrow(/extension/i);
  await expect(restore(source)).rejects.toThrow(/extension/i);
  writeFileSync(
    join(source, 'plugin.json'),
    readFileSync(join(example, 'plugin.json')),
  );
  writeFileSync(join(source, 'attachment.png'), 'private');
  await expect(share(source, '--parts=all')).rejects.toThrow(
    /Unsupported file/,
  );
});

test('three-way review keeps conflicts local, takes chosen edits only and preserves attribution across copies', async () => {
  const { source, out, root } = fixture();
  const upstream = join(root, 'upstream');
  cpSync(source, upstream, { recursive: true });
  const first = await copy(source, out, '--parts=all', '--name=local-review');
  expect(first.files).toHaveLength(3);
  appendFileSync(join(out, skill), 'Local edit.');
  appendFileSync(join(upstream, skill), 'Remote edit.');
  edit(upstream, (m) => {
    m.version = '1.1.0';
    m.extensions![namespace]!.review!.defaults.order = 'oldest-first';
  });
  const options = ['--parts=all', `--base=${source}`, `--upstream=${upstream}`];
  const next = join(root, 'next');
  const result = await copy(out, next, ...options, '--take=order');
  expect(result.changes).toEqual(
    expect.arrayContaining([
      { part: 'order', choice: 'upstream', conflict: false },
      { part: 'skill:release-review', choice: 'local', conflict: true },
    ]),
  );
  expect(inspectPluginReview(next).effective.order).toBe('oldest-first');
  expect(readFileSync(join(next, skill), 'utf8')).toContain('Local edit.');
  expect(
    result.manifest.extensions[namespace].review.lineage.map(
      (entry: { packageDigest: string }) => entry.packageDigest,
    ),
  ).toEqual(
    [source, out, upstream].map(
      (path) => inspectPluginReview(path).source.packageDigest,
    ),
  );
  const accepted = await share(out, ...options, '--take=skill:release-review');
  expect(JSON.stringify(accepted)).toContain('Remote edit.');
  expect(accepted.manifest.extensions[namespace].review.defaults.order).toBe(
    'downstream-impact',
  );
  edit(upstream, (m) => {
    m.author!.name = 'Imposter';
  });
  await expect(share(out, ...options)).rejects.toThrow(/author/);
  expect(readFileSync(join(out, skill), 'utf8')).toContain('Local edit.');
});

test('restore pins operator approval to a dormant host, permission revision, bytes and installed generation', async () => {
  const { source, out } = fixture();
  const { packageDigest, manifest } = await copy(
    source,
    out,
    '--parts=order,view,reviewer',
  );
  preview = {
    valid: true,
    manifest,
    contentDigest: packageDigest,
    grantRevision: 'revision',
    dependencies: [],
    installationRevision: null,
    permissions: { required: [], pendingConsent: [], autoGranted: [] },
  };
  await expect(restore(out)).rejects.toThrow(/Upgrade/);
  preview.inertReviewId = 'unblock';
  const first = await restore(out);
  expect(first.origin).toContain('Local copy');
  const elsewhere = join(source, '..', 'elsewhere');
  cpSync(out, elsewhere, { recursive: true });
  await expect(
    restore(elsewhere, `--confirm=${first.confirm}`),
  ).rejects.toThrow(/changed/);
  expect(requests).toEqual([]);
  preview.grantRevision = 'changed';
  await expect(restore(out, `--confirm=${first.confirm}`)).rejects.toThrow(
    /changed/,
  );
  preview.permissions = { required: ['network.fetch'] };
  await expect(restore(out)).rejects.toThrow(/permissions/);
  preview.permissions = first.permissions;
  preview.installationRevision = {
    installation: manifest.name,
    generation: 'new',
    artifact: { digest: inspectPluginReview(source).source.packageDigest },
  };
  await expect(restore(out)).rejects.toThrow(/same name/);
  const plan = await restore(out, `--replace=${source}`);
  expect(requests).toEqual([]);
  await restore(out, `--replace=${source}`, `--confirm=${plan.confirm}`);
  expect(requests).toEqual([
    {
      source: out,
      skip: [],
      expectedInstallation: preview.installationRevision,
      consent: {
        permissions: [],
        dependencies: [],
        grantRevision: 'changed',
        contentDigest: packageDigest,
      },
    },
  ]);
});
