/**
 * A repair from a failed run on GitHub to its Task, with Docker, started by
 * hand:
 *
 *   npm run qualify:isolated-repair:journey -- --image sha256:<image-id>
 *
 * The controller, ledger, Task graph, Git source, broker, relay, container and
 * command line are the real ones. Only the provider is pretended, so no model
 * runs and no key is needed. Three journeys, in folders of their own:
 *
 * 1. Docker cannot be reached: the Task says that nothing ran, and the next
 *    failure starts a repair, which reaches a proposal.
 * 2. A person stops a repair while its model request is open.
 * 3. The Station that runs a repair is killed and another one starts: the Task
 *    says that the result is unknown, and no container is left.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isolatedRepairStopWords } from '@kontourai/station-contracts/isolated-repair';
import { recordAutomationEvent } from '../src-server/services/automation/automation-intake.js';
import { createAutomationLedger } from '../src-server/services/automation/automation-ledger.js';
import { AutomationStore } from '../src-server/services/automation/automation-store.js';
import { normalizeGitHubWorkflowRun } from '../src-server/services/automation/github-workflow-run.js';
import { IsolatedRepairController } from '../src-server/services/automation/repair-controller.js';
import { executeDockerRepair } from '../src-server/services/automation/repair-worker.mjs';
import { TaskGraphService } from '../src-server/services/projects/task-graph-service.js';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { PRETEND_MODEL, pretendProvider } from './lib/pretend-provider.mjs';

const REPOSITORY = 'kontourai/station';
const CREDENTIAL_ENV = 'STATION_PRETEND_PROVIDER_KEY';
const operator = { id: 'qualification', assertCurrent: async () => {} };
const command = (program: string, args: string[], cwd?: string): string =>
  execFileSyncBounded(program, args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
  }).trim();
const never = (signal: AbortSignal) =>
  new Promise<never>((_, reject) =>
    signal.addEventListener('abort', () => reject(new Error('stopped')), {
      once: true,
    }),
  );

const { values } = parseArgs({
  options: {
    image: { type: 'string' },
    // The Station of journey 3 that is killed; this script starts it itself.
    'doomed-station': { type: 'string' },
  },
});

function openStation(
  home: string,
  onRequest?: (number: number, signal: AbortSignal) => void | Promise<void>,
) {
  const repository = join(home, 'repository');
  const project = { id: 'website', slug: 'website', name: 'Website' };
  const at = '2026-12-28T00:00:00.000Z';
  const tasks = new TaskGraphService(join(home, 'graph'), {
    projectService: {
      getProject: () => ({
        ...project,
        workingDirectory: repository,
        createdAt: at,
        updatedAt: at,
      }),
    },
  });
  const projects = { listProjects: () => [project] };
  const policy = new AutomationStore(home, undefined, projects);
  const ledger = createAutomationLedger({
    directory: join(home, 'automation'),
  });
  const providerFetch = pretendProvider({
    credential: process.env[CREDENTIAL_ENV] ?? '',
    shell: 'echo after > repair.txt',
    say: 'Controlled repair completed.',
    onRequest,
  });
  const controller = new IsolatedRepairController({
    home,
    enabled: () => true,
    policy,
    ledger: () => ledger,
    tasks,
    projectRoot: () => repository,
    projects,
    isAgentCurrent: async () => true,
    logger: { warn: (message: string) => console.error(`  ${message}`) },
    worker: (input) => executeDockerRepair({ ...input, providerFetch }),
  });
  return { home, repository, controller, ledger, policy, tasks };
}
type Station = ReturnType<typeof openStation>;

async function setUp(home: string, image: string): Promise<Station> {
  const repository = join(home, 'repository');
  mkdirSync(repository);
  mkdirSync(join(home, 'graph'));
  const git = (...args: string[]) => command('git', args, repository);
  git('init', '-q');
  git('config', 'user.name', 'Qualification');
  git('config', 'user.email', 'qualification@example.invalid');
  writeFileSync(join(repository, 'repair.txt'), 'before\n');
  git('add', '.');
  git('commit', '-qm', 'qualification');
  git('remote', 'add', 'origin', `https://github.com/${REPOSITORY}.git`);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const station = openStation(home);
  const { controller, policy } = station;
  const profile = await controller.store.configure(
    {
      expectedRevision: 0,
      profile: {
        kind: 'execution',
        projectId: 'website',
        agentId: 'repairer',
        repository: REPOSITORY,
        repositoryId: 1,
        image,
        model: PRETEND_MODEL,
        reasoningEffort: 'medium',
        providerAuth: { env: CREDENTIAL_ENV },
      },
    },
    operator,
  );
  await controller.setProfileEnabled(profile.id, 1, true, operator);
  await controller.createSource(
    {
      kind: 'github-poll',
      name: 'qualification',
      repository: REPOSITORY,
      grants: [
        {
          projectId: 'website',
          agentId: 'repairer',
          actions: ['isolated-repair'],
        },
      ],
    },
    operator,
  );
  const where = {
    'workflow.path': '.github/workflows/qualification.yml',
    'run.head_branch': 'main',
    'run.head_repository': REPOSITORY,
  };
  await controller.createRule(
    {
      name: 'Repair a failed run',
      sourceId: policy.listSources()[0]!.id,
      match: {
        type: 'github.workflow_run.completed',
        where: { ...where, 'run.conclusion': ['failure'] },
      },
      episode: {
        keyFields: ['repository', 'workflow.path', 'run.head_branch'],
        closeOn: {
          type: 'github.workflow_run.completed',
          where: { ...where, 'run.conclusion': 'success' },
        },
        maxAttempts: 1,
      },
      rateLimit: { maxStartsPerHour: 10 },
      action: {
        kind: 'isolated-repair',
        projectId: 'website',
        agentId: 'repairer',
        profileId: profile.id,
        instructions: 'Repair the controlled fixture.',
        budget: { maxProviderRequests: 4, maxWallRuntimeMs: 300_000 },
      },
    },
    operator,
  );
  for (const [kind, id] of [
    ['source', policy.listSources()[0]!.id],
    ['rule', policy.read().rules[0]!.id],
  ] as const)
    await controller.enableAutomation(
      {
        kind,
        id,
        expectedFingerprint: controller.automationConfiguration().fingerprint,
        enabled: true,
      },
      operator,
    );
  return station;
}

/** A run of the watched workflow failed, as GitHub reports it. */
function runFailed(station: Station, id: number): void {
  const { policy, ledger, repository } = station;
  const source = policy.read().sources[0]!;
  const at = new Date(Date.now() - 1000).toISOString();
  const event = normalizeGitHubWorkflowRun(
    {
      id,
      run_attempt: 1,
      name: 'Qualification',
      path: '.github/workflows/qualification.yml',
      event: 'push',
      status: 'completed',
      conclusion: 'failure',
      head_branch: 'main',
      head_sha: command('git', ['rev-parse', 'HEAD'], repository),
      html_url: `https://github.com/${REPOSITORY}/actions/runs/${id}`,
      created_at: at,
      run_started_at: at,
      updated_at: at,
      repository: { id: 1, full_name: REPOSITORY },
      head_repository: { id: 1, full_name: REPOSITORY },
    },
    { source, receivedAt: Date.now() },
  );
  assert.equal(event.kind, 'event', JSON.stringify(event));
  if (event.kind !== 'event') return;
  recordAutomationEvent({
    ledger,
    source,
    rules: [policy.read().rules[0]!],
    event: event.event,
    transportId: event.event.semanticKey,
    now: Date.now(),
  });
}

async function tickUntil<T>(
  station: Station,
  what: string,
  read: () => T | undefined,
  limit = 300_000,
): Promise<T> {
  for (const deadline = Date.now() + limit; Date.now() < deadline; ) {
    await station.controller.tick();
    const found = read();
    if (found) return found;
    await pause(250);
  }
  throw new Error(
    `${what} did not happen: ${JSON.stringify(station.controller.list())}`,
  );
}
const blocked = (station: Station) =>
  tickUntil(station, 'A blocked Task', () =>
    station.tasks
      .listTasks()
      .find((task) => task.status === 'blocked' && task.repairStop),
  );
const containersOf = (station: Station): string[] =>
  station.controller.list().flatMap(({ runId }) =>
    command('docker', [
      'ps',
      '-aq',
      '--filter',
      `label=kontour.worker.run=${runId}`,
    ])
      .split('\n')
      .filter(Boolean),
  );
const said = (task: Awaited<ReturnType<typeof blocked>>) => {
  const { word, reason, nextStep } = isolatedRepairStopWords(task.repairStop!);
  console.log(`  ${word}: ${reason} ${nextStep}`);
  return task.repairStop!;
};
/** What the next failure of the same workflow is told. */
const nextFailure = (station: Station, id: number) => {
  runFailed(station, id);
  return station.ledger.listDeliveries()[0]?.decisions?.[0];
};

async function neverStarts(home: string, image: string): Promise<void> {
  const station = await setUp(home, image);
  const reachable = process.env.DOCKER_HOST;
  // Only for this process: the computer's own Docker keeps running.
  process.env.DOCKER_HOST = `unix://${join(home, 'no-docker.sock')}`;
  try {
    runFailed(station, 101);
    const stop = said(await blocked(station));
    assert.equal(stop.ran, false);
    assert.equal(stop.reason, 'docker');
  } finally {
    if (reachable === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = reachable;
  }
  if (!values.image) return;
  assert.equal(nextFailure(station, 102)?.outcome, 'intent-retained');
  const run = await tickUntil(station, 'A proposed repair', () =>
    station.controller.list().find(({ phase }) => phase === 'proposed'),
  );
  assert.equal(station.tasks.readTaskView(run.taskId)?.status, 'review');
  const { result } = await station.controller.artifact(run.runId, operator);
  assert.deepEqual(
    result?.files.map(({ path, contentBase64 }) => [
      path,
      Buffer.from(contentBase64 ?? '', 'base64').toString('utf8'),
    ]),
    [['repair.txt', 'after\n']],
  );
  assert.deepEqual(containersOf(station), []);
  await station.controller.close();
  station.ledger.close();
}

async function stoppedByAPerson(home: string, image: string): Promise<void> {
  const prepared = await setUp(home, image);
  prepared.ledger.close();
  let asked = false;
  const station = openStation(home, async (_number, signal) => {
    asked = true;
    await never(signal);
  });
  runFailed(station, 201);
  await tickUntil(station, 'A model request', () => asked);
  assert.equal(containersOf(station).length, 1);
  await station.controller.cancel(
    station.controller.list()[0]!.runId,
    operator,
  );
  const stop = said(await blocked(station));
  assert.equal(stop.ran, true);
  assert.equal(stop.reason, 'person');
  assert.deepEqual(containersOf(station), []);
  assert.equal(nextFailure(station, 202)?.reason, 'episode-indeterminate');
  await station.controller.close();
  station.ledger.close();
}

const askedFile = (home: string) => join(home, 'model-was-asked');
async function doomedStation(home: string): Promise<never> {
  const station = openStation(home, async (_number, signal) => {
    writeFileSync(askedFile(home), '');
    await never(signal);
  });
  return tickUntil(station, 'Its own end', () => undefined as never);
}

async function stationEnds(home: string, image: string): Promise<void> {
  const prepared = await setUp(home, image);
  runFailed(prepared, 301);
  prepared.ledger.close();
  const child = spawn(
    process.execPath,
    [
      ...process.execArgv,
      fileURLToPath(import.meta.url),
      '--doomed-station',
      home,
    ],
    { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true },
  );
  const ended = once(child, 'exit');
  for (const deadline = Date.now() + 300_000; !existsSync(askedFile(home)); ) {
    assert.ok(child.exitCode === null, 'The Station ended by itself');
    assert.ok(Date.now() < deadline, 'The Station never asked a model');
    await pause(250);
  }
  child.kill('SIGKILL');
  await ended;
  const station = openStation(home);
  assert.equal(containersOf(station).length, 1, 'Its container outlives it');
  const stop = said(await blocked(station));
  assert.equal(stop.ran, true);
  assert.equal(stop.reason, 'station-ended');
  assert.deepEqual(containersOf(station), []);
  assert.equal(nextFailure(station, 302)?.reason, 'episode-indeterminate');
  await station.controller.close();
  station.ledger.close();
}

process.env[CREDENTIAL_ENV] ??= `pretend-${randomUUID()}`;
if (values['doomed-station']) await doomedStation(values['doomed-station']);

const image = values.image ?? `sha256:${'0'.repeat(64)}`;
assert.match(image, /^sha256:[a-f0-9]{64}$/, 'Supply an immutable image ID');
const root = mkdtempSync(join(tmpdir(), 'station-repair-journey-'));
let failed = 0;
for (const [name, journey] of Object.entries({
  'Docker cannot be reached, then the next failure is repaired': neverStarts,
  // Without an image only the first half of the first journey can run.
  ...(values.image
    ? {
        'A person stops the repair': stoppedByAPerson,
        'The Station ends and another starts': stationEnds,
      }
    : {}),
})) {
  console.log(name);
  const home = mkdtempSync(join(root, 'home-'));
  const began = Date.now();
  try {
    await journey(home, image);
    console.log(`  PASS ${Math.round((Date.now() - began) / 1000)} s`);
  } catch (error) {
    failed += 1;
    console.error('  FAIL', error);
  }
}
rmSync(root, { recursive: true, force: true });
if (!values.image)
  console.log('No --image: the journeys with Docker were not run.');
process.exit(failed ? 1 : 0);
