import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { SETUP_BUNDLE_API_PATH } from '@kontourai/station-contracts/setup-bundle';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { bindOperatorPrincipal } from '../../../../src-server/__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../../src-server/domain/config-loader.js';
import { FileStorageAdapter } from '../../../../src-server/domain/file-storage-adapter.js';
import { createSkillRoutes } from '../../../../src-server/routes/agents/skills.js';
import { automationOperatorProof } from '../../../../src-server/routes/operations/automation-operator-proof.js';
import { createSetupBundleRoutes } from '../../../../src-server/runtime/routes/setup-bundle-routes.js';
import { AgentService } from '../../../../src-server/services/agents/agent-service.js';
import { SkillService } from '../../../../src-server/services/agents/skill-service.js';
import { FeaturePreviewRegistry } from '../../../../src-server/services/feature-previews/feature-preview-registry.js';
import { ProjectService } from '../../../../src-server/services/projects/project-service.js';
import { createSchedulerLedger } from '../../../../src-server/services/scheduling/scheduler-ledger.js';
import { SchedulerService } from '../../../../src-server/services/scheduling/scheduler-service.js';
import { SetupBundleService } from '../../../../src-server/services/setup-bundle/setup-bundle-service.js';
import { createLogger } from '../../../../src-server/utils/logger.js';
import { runCoreCommand } from '../commands/core.js';
import { runSurfaceCommand } from '../commands/surfaces.js';

const makeTempDir = trackTempDirs();
const hosts: { stop(): Promise<void> }[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  setClientCredentialResolver(undefined);
  vi.unstubAllEnvs();
  await Promise.all(hosts.splice(0).map((station) => station.stop()));
});

// Each loopback server supplies a test operator and its own storage.
// The CLI moves the same files that the two operators inspect.
function host(userId: string) {
  const homeDir = makeTempDir('station-bundle-');
  const logger = createLogger({ name: 'setup-transfer', level: 'error' });
  const loader = new ConfigLoader({
    projectHomeDir: homeDir,
    watchFiles: false,
  });
  const storage = new FileStorageAdapter(homeDir);
  const featurePreviews = new FeaturePreviewRegistry(homeDir, logger);
  const skills = new SkillService(loader, logger);
  const scheduler = new SchedulerService({
    logger,
    builtin: {
      ledger: createSchedulerLedger({ directory: join(homeDir, 'scheduler') }),
      turnAdapter: {
        invoke: async () => {
          throw new Error('Unexpected run');
        },
      },
    },
  });
  const service = new SetupBundleService({
    homeDir,
    logger,
    featurePreviews,
    skills,
    scheduler,
    layouts: storage,
    projects: new ProjectService(storage),
    agents: new AgentService(
      loader,
      storage,
      new Map(),
      new Map(),
      new Map(),
      logger,
    ),
    applyAgentConfigurationMutation: async () => {
      throw new Error('Unexpected Agent write');
    },
    dedicatedSchedulesAvailable: false,
  });
  const app = new Hono();
  const current = (request: Request) =>
    request.headers.get('authorization') === `Bearer fixture-${userId}`;
  app.use('*', async (c, next) => {
    if (!current(c.req.raw))
      return c.json({ success: false, error: 'Sign in' }, 403);
    return next();
  });
  bindOperatorPrincipal(app);
  app.route(
    '/api/skills',
    createSkillRoutes(skills, () => homeDir),
  );
  app.route(
    SETUP_BUNDLE_API_PATH,
    createSetupBundleRoutes({
      service,
      logger,
      operator: automationOperatorProof({
        hosted: () => false,
        principalCurrent: current,
        membershipOperator: async () => {},
        operatorId: () => userId,
      }),
      jobOwner: () => ({ userId }),
    }),
  );
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  const ready = new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const station = {
    skills,
    featurePreviews,
    async run(command: 'skills' | 'setup-bundle', ...args: string[]) {
      await ready;
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing HTTP listener');
      const dispatch =
        command === 'skills' ? runCoreCommand : runSurfaceCommand;
      await dispatch(command, [
        ...args,
        `--api-base=http://127.0.0.1:${address.port}`,
        `--credential=fixture-${userId}`,
      ]);
    },
    async stop() {
      loader.dispose();
      await Promise.all([
        scheduler.stop(),
        new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
      ]);
    },
  };
  hosts.push(station);
  return station;
}

test('a Skill crosses homes without its private sibling and a stale import plan cannot replace the remix', async () => {
  const exchange = makeTempDir('station-exchange-');
  vi.stubEnv('STATION_ROOT', makeTempDir('station-root-'));
  vi.stubEnv('STATION_HOME', makeTempDir('station-cli-'));
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  function receipt() {
    const line = output.mock.lastCall?.[0];
    if (typeof line !== 'string') throw new Error('Missing CLI result');
    output.mockClear();
    return JSON.parse(line);
  }
  const author = host('author');
  const recipient = host('recipient');
  const original = join(exchange, 'original.station-setup.json');
  const remix = join(exchange, 'remix.station-setup.json');
  const name = 'review-notes';
  const body = 'Hold the digest until every claim has a source.';
  const revision = 'Cite each source and flag conflicting dates.';
  await author.featurePreviews.setEnabled('setup-bundles', true);
  for (const skill of [
    { name, body },
    { name: 'internal-only', body: 'Private draft.' },
  ]) {
    await author.run('skills', 'create', `--data=${JSON.stringify(skill)}`);
  }
  await author.run(
    'setup-bundle',
    'export',
    original,
    '--name=Digest',
    `--skills=${name}`,
  );
  expect((await author.skills.getSkill('internal-only')).body).toBe(
    'Private draft.',
  );
  const serialized = await readFile(original, 'utf8');
  expect(serialized).not.toContain('Private draft.');
  const exported = JSON.parse(serialized);
  expect(exported).toMatchObject({
    projects: [],
    agents: [],
    schedules: [],
    skills: [{ name, body }],
  });
  await expect(
    recipient.run('setup-bundle', 'preview', original),
  ).rejects.toThrow(/Portable setup bundles/);
  await recipient.featurePreviews.setEnabled('setup-bundles', true);
  await recipient.run('setup-bundle', 'preview', original);
  const plan = receipt();
  expect(plan.entries).toEqual([{ kind: 'skill', name, action: 'create' }]);
  expect(recipient.skills.listSkills()).toEqual([]);
  await recipient.run(
    'setup-bundle',
    'import',
    original,
    `--expected-plan-digest=${plan.digest}`,
  );
  expect(receipt()).toMatchObject({ complete: true, completed: plan.entries });
  expect((await recipient.skills.getSkill(name)).body?.trim()).toBe(body);
  await recipient.run(
    'skills',
    'update',
    name,
    `--data=${JSON.stringify({ body: revision })}`,
  );
  await recipient.run(
    'setup-bundle',
    'export',
    remix,
    '--name=Revised',
    `--skills=${name}`,
  );
  expect(JSON.parse(await readFile(remix, 'utf8')).skills).toMatchObject([
    { name, body: revision },
  ]);
  await expect(
    recipient.run(
      'setup-bundle',
      'import',
      original,
      `--expected-plan-digest=${plan.digest}`,
    ),
  ).rejects.toThrow('incomplete');
  expect(receipt()).toMatchObject({
    complete: false,
    completed: [],
    warnings: [expect.stringContaining('plan changed')],
  });
  expect((await recipient.skills.getSkill(name)).body?.trim()).toBe(revision);
  await recipient.run('setup-bundle', 'import', original);
  expect(receipt()).toMatchObject({
    complete: true,
    completed: [],
    entries: [{ action: 'skip-existing' }],
  });
  expect((await recipient.skills.getSkill(name)).body?.trim()).toBe(revision);
  await author.run('setup-bundle', 'preview', remix);
  expect(receipt().entries).toEqual([
    { kind: 'skill', name, action: 'skip-existing' },
  ]);
  expect((await author.skills.getSkill(name)).body?.trim()).toBe(body);
});
