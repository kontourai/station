import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { runCli } from '../cli.js';

const makeTempDir = trackTempDirs();
const example = resolve('examples/unblock-review/package');
const release = resolve('examples/unblock-review/bindings/release.json');
const research = resolve('examples/unblock-review/bindings/research.json');
const base = 'http://127.0.0.1:17456';
const live = ['--check-host', `--api-base=${base}`, '--credential=fixture'];

afterEach(() => vi.restoreAllMocks());

async function review(directory: string, ...options: string[]) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  log.mockClear();
  await runCli(['plugin', 'review', directory, ...options]);
  expect(log).toHaveBeenCalledTimes(1);
  return JSON.parse(log.mock.calls[0][0]);
}

test('an independent author round-trips plugin.json, then exports just a reviewer change without private settings or host requests', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected network'));
  const root = makeTempDir('station-cli-review-');
  const plugin = join(root, 'plugin');
  cpSync(example, plugin, { recursive: true });
  const file = join(plugin, 'plugin.json');
  const source = JSON.parse(readFileSync(file, 'utf8'));
  source.name = 'outside-team';
  source.author.name = 'Independent team';
  const definition = source.extensions['io.kontourai.station'].review;
  definition.question = 'Which claims need a citation?';
  definition.id = 'citations';
  writeFileSync(file, JSON.stringify(source));
  const original = readFileSync(file, 'utf8');
  expect(await review(plugin, '--manifest')).toEqual(source);
  const { source: identity } = await review(plugin);
  expect(identity).toMatchObject({
    author: source.author.name,
    name: source.name,
    id: definition.id,
    version: source.version,
  });
  const binding = join(root, 'local.json');
  writeFileSync(
    binding,
    JSON.stringify({
      ...JSON.parse(readFileSync(research, 'utf8')),
      packageDigest: identity.packageDigest,
      overrides: { reviewer: ['evidence-review'] },
    }),
  );
  const arg = `--binding=${binding}`;
  expect((await review(plugin, arg)).changes).toEqual([
    { key: 'reviewer', before: ['release-review'], after: ['evidence-review'] },
  ]);
  const next = await review(plugin, arg, '--manifest');
  definition.defaults.reviewer = ['evidence-review'];
  expect(next).toEqual(source);
  expect(readFileSync(file, 'utf8')).toBe(original);
  writeFileSync(file, JSON.stringify(next));
  expect(await review(plugin, '--manifest')).toEqual(next);
  await expect(review(plugin, arg)).rejects.toThrow(/source changed/);
  expect(fetch).not.toHaveBeenCalled();
});

function station(observation?: unknown) {
  const pane = 'pane:builtin:evidence:plan';
  const handshake = {
    schemaVersion: 1,
    environmentId: 'host-a',
    authentication: { scheme: 'bearer', protocolVersion: 1 },
    transports: { http: 1, sse: 1, websocket: 1 },
    compatibility: {
      serverVersion: '1',
      protocolVersion: 1,
      minClientProtocol: 1,
    },
    capabilities: { projectSchedules: true },
  };
  const agents = ['release-lead', 'maintainer', 'editor', 'fact-checker'].map(
    (slug) => ({
      slug,
      available: true,
      unsupportedProfileCapabilities: [] as string[],
    }),
  );
  const projects = ['release', 'research'].map((slug) => ({
    slug,
    id: `project-${slug}`,
    name: slug,
  }));
  const catalog = {
    projectSlug: 'release',
    projectId: 'project-release',
    version: '1.0',
    descriptors: [
      { id: pane, version: '1.0', provenance: { origin: 'builtin' } },
    ],
    availability: [
      { descriptorId: pane, availability: { state: 'available' } },
    ],
  };
  const reads = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (url, init) => {
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeFalsy();
      const path = String(url).slice(base.length);
      if (path === '/.well-known/station/v1') return Response.json(handshake);
      expect(new Headers(init?.headers).get('authorization')).toBe(
        'Bearer fixture',
      );
      if (
        path ===
          '/api/pull-request-feedback/work-map?projection=work-facts&projectId=project-release&limit=50' &&
        observation
      )
        return Response.json({ success: true, data: observation });
      if (path === '/api/projects')
        return Response.json({ success: true, data: projects });
      if (path === '/api/agents')
        return Response.json({ success: true, data: agents });
      if (path === '/api/projects/release/panes')
        return Response.json({ success: true, data: catalog });
      throw new Error(`Unexpected request: ${url}`);
    });
  return { handshake, projects, agents, catalog, reads };
}

test('two Projects on one host check different Agents and choices through read-only SDK catalogs', async () => {
  const { reads } = station();
  const a = await review(example, `--binding=${release}`, ...live);
  const b = await review(example, `--binding=${research}`, ...live);
  expect(a.host).toEqual({
    environmentId: 'host-a',
    projectId: 'project-release',
    warnings: [],
  });
  expect(b.host).toEqual({
    environmentId: 'host-a',
    projectId: 'project-research',
    warnings: [],
  });
  expect(a.source).toEqual(b.source);
  expect(a.changes).toEqual([]);
  expect(a.binding.agents.reviewer).toEqual('maintainer');
  expect(b.binding.agents.reviewer).toEqual('fact-checker');
  expect(b.effective).toMatchObject({
    order: 'oldest-first',
    reviewer: ['evidence-review'],
    view: null,
    routine: null,
  });
  expect(await review(example, `--binding=${release}`, ...live)).toEqual(a);
  expect(reads).toHaveBeenCalledTimes(11);
});

test('view-only replacement checks the selected descriptor and rule-only skips Agent and view reads', async () => {
  const { catalog, reads } = station();
  const path = join(makeTempDir('station-review-choices-'), 'binding.json');
  const local = JSON.parse(readFileSync(release, 'utf8'));
  const view = {
    version: '1.0',
    descriptorId: 'pane:builtin:evidence:readiness',
  };
  const arg = `--binding=${path}`;
  writeFileSync(path, JSON.stringify({ ...local, overrides: { view } }));
  catalog.descriptors[0].id = view.descriptorId;
  catalog.availability[0].descriptorId = view.descriptorId;
  const changed = await review(example, arg, ...live);
  expect(changed.host.warnings).toEqual([]);
  expect(changed.changes).toEqual([
    {
      key: 'view',
      before: { version: '1.0', descriptorId: 'pane:builtin:evidence:plan' },
      after: view,
    },
  ]);
  reads.mockClear();
  writeFileSync(
    path,
    JSON.stringify({
      ...local,
      agents: {},
      overrides: {
        coordinator: null,
        reviewer: null,
        view: null,
        routine: null,
      },
    }),
  );
  const rule = await review(example, arg, ...live);
  expect(rule.effective.order).toBe('downstream-impact');
  expect(reads.mock.calls.map(([url]) => String(url))).toEqual([
    `${base}/.well-known/station/v1`,
    `${base}/api/projects`,
  ]);
});

test('reports optional view and schedule gaps without silently replacing the requested view', async () => {
  const { handshake, catalog } = station();
  handshake.capabilities.projectSchedules = false;
  catalog.descriptors[0].version = '2.0';
  const check = () => review(example, `--binding=${release}`, ...live);
  const result = await check();
  expect(result.host.warnings).toEqual([
    expect.stringContaining('incompatible version 2.0'),
    expect.stringContaining('Project schedules'),
  ]);
  expect(result.effective.view.descriptorId).toBe(catalog.descriptors[0].id);
  catalog.descriptors.length = 0;
  expect((await check()).host.warnings[0]).toContain('Missing optional view');
});

test('fails closed on unknown Projects, missing Agents, unavailable Skills and unsupported hosts', async () => {
  const { handshake, projects, agents } = station();
  const check = () => review(example, `--binding=${release}`, ...live);
  agents[1].available = false;
  await expect(check()).rejects.toThrow(/Unavailable reviewer Agent/);
  agents[1].available = true;
  agents[1].unsupportedProfileCapabilities.push('skills');
  await expect(check()).rejects.toThrow(/reviewer Agent maintainer lacks/);
  agents.splice(1, 1);
  await expect(check()).rejects.toThrow(
    /Unresolved local reviewer Agent: maintainer/,
  );
  projects.shift();
  await expect(check()).rejects.toThrow(/Unresolved local Project/);
  handshake.compatibility.minClientProtocol = 999;
  await expect(check()).rejects.toThrow(/incompatible Station protocol/);
  handshake.schemaVersion = 2;
  await expect(check()).rejects.toThrow(/Unsupported host/);
});

test('refuses incompatible versions and attempted execution before any network request', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected network'));
  const plugin = makeTempDir('station-review-reader-');
  cpSync(example, plugin, { recursive: true });
  const file = join(plugin, 'plugin.json');
  const source = JSON.parse(readFileSync(file, 'utf8'));
  source.extensions['io.kontourai.station'].review.version = '2.0';
  writeFileSync(file, JSON.stringify(source));
  await expect(review(plugin, `--binding=${release}`, ...live)).rejects.toThrow(
    /review\/version/,
  );
  await expect(review(example, '--install')).rejects.toThrow(/Usage/);
  await expect(review(example, '--check-host')).rejects.toThrow(/Usage/);
  expect(fetch).not.toHaveBeenCalled();
});

test('the comparison explicitly reads one private page, never dispatches and cannot be exported as a manifest', async () => {
  const { reads } = station({
    projectId: 'project-release',
    projectSlug: 'release',
    audience: 'private',
    observedAt: '2026-12-20T10:00:00Z',
    revision: 'one',
    coverage: 'page',
    nextCursor: 'not-followed',
    taskDependencies: 'unknown',
    coordinatorSlots: null,
    claims: null,
    tasks: [
      {
        taskId: 'fix',
        taskCreatedAt: '2026-11-14T10:00:00Z',
        title: 'Fix',
        evidence: '/api/tasks/fix',
        status: 'blocked',
        blocker: { kind: 'pull-request-checks', at: '2026-12-10T10:00:00Z' },
      },
    ],
  });
  const arg = `--binding=${release}`;
  await expect(review(example, arg, '--compare=private')).rejects.toThrow(
    /Usage/,
  );
  await expect(review(example, arg, ...live, '--compare=all')).rejects.toThrow(
    /Usage/,
  );
  await expect(
    review(example, arg, ...live, '--compare=private', '--manifest'),
  ).rejects.toThrow(/Usage/);
  expect(reads).not.toHaveBeenCalled();
  const report = await review(example, arg, ...live, '--compare=private');
  expect(report.comparison).toMatchObject({
    revision: 'one',
    coverage: 'page',
    packageDigest: report.source.packageDigest,
    selected: {
      order: 'downstream-impact',
      proposed: null,
      deferred: [{ reason: 'unknown-impact' }],
    },
    alternative: {
      order: 'oldest-first',
      proposed: 'fix',
      ranked: [{ evidence: '/api/tasks/fix' }],
    },
  });
  expect(reads).toHaveBeenCalledTimes(5);
});
