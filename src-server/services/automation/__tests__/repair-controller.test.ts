import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DOCKER_REPAIRS_ON_WINDOWS,
  isolatedRepairStopWords,
} from '@kontourai/station-contracts/isolated-repair';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { createIsolatedRepairRoutes } from '../../../routes/operations/repairs.js';
import {
  MANAGED_REPAIR_RELAY_REFUSED,
  type ManagedListenerAdmission,
} from '../../../security/managed-network-exposure.js';
import { execGitSync } from '../../../utils/git-exec.js';
import { createLogger } from '../../../utils/logger.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { ProjectService } from '../../projects/project-service.js';
import { TaskGraphService } from '../../projects/task-graph-service.js';
import {
  automationEpisodeKey,
  recordAutomationEvent,
} from '../automation-intake.js';
import {
  automationIntentId,
  automationPolicyFingerprint,
} from '../automation-intent.js';
import { createAutomationLedger } from '../automation-ledger.js';
import { AutomationStore } from '../automation-store.js';
import { normalizeGitHubWorkflowRun } from '../github-workflow-run.js';
import { IsolatedRepairController } from '../repair-controller.js';
import type {
  RepairWorkerEvidence,
  RepairWorkerInput,
} from '../repair-worker.mjs';
import {
  QUALIFICATION_RULE,
  workflowRun,
} from './fixtures/workflow-run-fixture.js';

const temporary = trackTempDirs();
const closes: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closes.splice(0)) await close();
  vi.unstubAllEnvs();
});
const operator = { id: 'fixture-operator', assertCurrent: async () => {} };
const image = `sha256:${'a'.repeat(64)}`;
const gitHash = (type: string, value: Buffer) =>
  createHash('sha1')
    .update(`${type} ${value.length}\0`)
    .update(value)
    .digest('hex');

const REPAIR_PREVIEW = 'isolated-github-repairs';
const REPAIR_PROJECT = {
  id: '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f',
  slug: 'station',
};

async function fixture(
  options: {
    failure?: 'protected' | 'authority' | 'stopped' | 'case';
    repository?: string;
    publishBranch?: boolean;
    /** #4519: the runtime's listener admission. */
    listenerAdmission?: ManagedListenerAdmission;
    /** The run is expected to end indeterminate without a `failure`. */
    expectIndeterminate?: boolean;
    /**
     * Real Project files read by the real ProjectService (by slug only, as
     * production's), and every rule, grant and profile naming the Project
     * by this reference.
     */
    projectRef?: string;
    /** Replace the Project with a same-slug one before the repair tick. */
    replaceProject?: boolean;
    /** The worker's failure, instead of a repair. */
    workerFails?: (
      input: RepairWorkerInput,
      controller: IsolatedRepairController,
    ) => Promise<never>;
    /** The computer Station believes it runs on, once all is set up. */
    platformAtStart?: NodeJS.Platform;
    /** The run ends before anything ran. */
    expectCanceled?: boolean;
  } = {},
) {
  const home = temporary('isolated-repair-caller-');
  const repository = options.repository ?? 'kontourai/station';
  const repo = join(home, 'repository');
  mkdirSync(repo);
  const git = (...args: string[]) =>
    String(
      execGitSync(args, {
        cwd: repo,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      }),
    ).trim();
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(repo, 'repair.txt'), '\uFEFFbefore\n');
  writeFileSync(join(repo, 'remove.txt'), 'remove without newline');
  writeFileSync(join(repo, 'empty-remove.txt'), '');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  git('remote', 'add', 'origin', `https://github.com/${repository}.git`);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const baseSha = git('rev-parse', 'HEAD');
  const baseTree = git('rev-parse', 'HEAD^{tree}');
  const graphHome = join(home, 'graph');
  mkdirSync(graphHome);
  const storage = options.projectRef
    ? new FileStorageAdapter(join(home, 'station'))
    : undefined;
  await storage?.createProject({
    id: REPAIR_PROJECT.id,
    slug: REPAIR_PROJECT.slug,
    name: 'Station',
    workingDirectory: repo,
    createdAt: '2026-10-30T10:00:00.000Z',
    updatedAt: '2026-10-30T10:00:00.000Z',
  });
  const real = storage ? new ProjectService(storage) : undefined;
  const projectRef = options.projectRef ?? 'project';
  const projects = real ?? {
    listProjects: () => [{ id: 'project', slug: 'project' }],
  };
  const tasks = new TaskGraphService(graphHome, {
    projectService: real ?? {
      getProject: (slug) => ({
        id: slug,
        slug,
        name: slug,
        workingDirectory: repo,
        createdAt: '2026-10-30T10:00:00.000Z',
        updatedAt: '2026-10-30T10:00:00.000Z',
      }),
    },
  });
  const policy = new AutomationStore(home, undefined, projects);
  const ledger = createAutomationLedger({
    directory: join(home, 'automation'),
  });
  // The real preview switch, as runtime support binds it.
  const previews = new FeaturePreviewRegistry(
    home,
    createLogger({ name: 'repair-test' }),
  );
  const preview = previews.bind({
    id: REPAIR_PREVIEW,
    label: 'Isolated GitHub repairs',
    description: 'Fixture',
  });
  await previews.setEnabled(REPAIR_PREVIEW, true);
  const worker = vi.fn(
    async (input: RepairWorkerInput): Promise<RepairWorkerEvidence> => {
      await input.assertCurrent();
      if (options.workerFails) return options.workerFails(input, controller);
      input.onModelRequest?.();
      expect(readFileSync(join(input.workspace, 'repair.txt'), 'utf8')).toBe(
        '\uFEFFbefore\n',
      );
      expect(input.observation['run.run_attempt']).toBe('2');
      if (options.failure === 'case')
        await writeFile(join(input.workspace, 'REPAIR.txt'), 'case collision');
      else
        await writeFile(
          join(input.workspace, 'repair.txt'),
          '\uFEFFafter without newline',
        );
      await writeFile(join(input.workspace, 'added.txt'), '\uFEFFadded\n');
      await writeFile(join(input.workspace, 'empty-added.txt'), '');
      await rm(join(input.workspace, 'remove.txt'));
      await rm(join(input.workspace, 'empty-remove.txt'));
      // A hostile Git config must remain inert when the host captures this result.
      await mkdir(join(input.workspace, '.git'));
      await writeFile(
        join(input.workspace, '.git', 'config'),
        '[core]\n\thooksPath = /untrusted-repair-hooks\n',
      );
      if (options.failure === 'protected') {
        await mkdir(join(input.workspace, '.github'));
        await writeFile(
          join(input.workspace, '.github', 'bypass.yml'),
          'malicious',
        );
      }
      if (options.failure === 'authority')
        await previews.setEnabled(REPAIR_PREVIEW, false);
      return {
        receipt: {
          container_removed: true,
          storage_violation: null,
          terminal: { status: 0, timeout: false, overflow: false },
          provider_thread_id: 'synthetic-turn',
          observed: {
            execution_owner: input.ownerId,
            invocation_id: input.runId,
            image: input.profile.image,
            argv_model: input.profile.model,
            host_setup: { station_repair_binding: input.bindingDigest },
          },
        },
        provider: {
          transportMode: 'fixture',
          counters: {
            forwarded: 1,
            total_forwarded: 1,
            max_requests: input.budget.maxProviderRequests,
          },
          evidence: [],
        },
        outboundConfinement: 'not-established',
        hostUidMapping: 'not-verified',
      };
    },
  );
  const observeWorker = vi.fn(async () => {
    if (options.failure === 'stopped' && worker.mock.calls.length)
      throw new Error('worker still present');
  });
  const calls: {
    path: string;
    method: string;
    body: Record<string, unknown>;
  }[] = [];
  let expectedTree = '';
  let branch = '';
  let commitSha = '';
  const publisherFetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice('https://api.github.com'.length);
    const method = init.method ?? 'GET';
    const body = init.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : {};
    calls.push({ path, method, body });
    if (path === '/app') return Response.json({ id: 7 });
    if (path === '/app/installations/8')
      return Response.json({
        id: 8,
        app_id: 7,
        account: { login: 'kontourai' },
      });
    if (path.endsWith('/access_tokens'))
      return Response.json({
        token: 'synthetic-installation-token',
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        permissions: {
          contents: 'write',
          pull_requests: 'write',
          metadata: 'read',
        },
        repositories: [{ id: 19, full_name: 'kontourai/station' }],
      });
    if (path.startsWith('/installation/repositories'))
      return Response.json({
        total_count: 1,
        repositories: [{ id: 19, full_name: 'kontourai/station' }],
      });
    if (path === '/repos/kontourai/station')
      return Response.json({
        id: 19,
        full_name: 'kontourai/station',
        default_branch: 'main',
      });
    if (path.endsWith('/git/ref/heads/main'))
      return Response.json({ object: { type: 'commit', sha: baseSha } });
    if (path.endsWith(`/git/commits/${baseSha}`))
      return Response.json({ sha: baseSha, tree: { sha: baseTree } });
    if (path.includes('/git/ref/heads/'))
      return Response.json({}, { status: 404 });
    if (path.endsWith('/git/blobs'))
      return Response.json(
        { sha: gitHash('blob', Buffer.from(String(body.content), 'base64')) },
        { status: 201 },
      );
    if (path.endsWith('/git/trees'))
      return Response.json({ sha: expectedTree }, { status: 201 });
    if (path.endsWith('/git/commits')) {
      const author = body.author as {
        name: string;
        email: string;
        date: string;
      };
      const raw = `tree ${expectedTree}\nparent ${baseSha}\nauthor ${author.name} <${author.email}> ${Date.parse(author.date) / 1000} +0000\ncommitter ${author.name} <${author.email}> ${Date.parse(author.date) / 1000} +0000\n\n${body.message}`;
      commitSha = String(
        execGitSync(['hash-object', '-t', 'commit', '--stdin'], {
          cwd: repo,
          input: raw,
          encoding: 'utf8',
        }),
      ).trim();
      return Response.json(
        {
          sha: commitSha,
          tree: { sha: expectedTree },
          parents: [{ sha: baseSha }],
          message: body.message,
          author,
          committer: author,
        },
        { status: 201 },
      );
    }
    if (path.endsWith('/git/refs')) {
      branch = String(body.ref).replace('refs/heads/', '');
      return Response.json(
        { ref: body.ref, object: { type: 'commit', sha: commitSha } },
        { status: 201 },
      );
    }
    if (path.includes('/pulls?')) return Response.json([]);
    if (path.endsWith('/pulls'))
      return Response.json(
        {
          number: 23,
          html_url: 'https://github.com/kontourai/station/pull/23',
          state: 'open',
          draft: body.draft,
          title: body.title,
          body: body.body,
          head: { ref: branch, sha: commitSha, repo: { id: 19 } },
          base: { ref: 'main', sha: baseSha, repo: { id: 19 } },
        },
        { status: 201 },
      );
    throw new Error(`Unexpected publication request ${path}`);
  });
  let platform: NodeJS.Platform = 'linux';
  const controller = new IsolatedRepairController({
    home,
    platform: () => platform,
    enabled: () =>
      preview.select({ enabled: () => true, disabled: () => false }),
    generation: () => previews.generation(REPAIR_PREVIEW),
    policy,
    ledger: () => ledger,
    tasks,
    projectRoot: () => repo,
    projects,
    isAgentCurrent: async () => true,
    logger: { warn: vi.fn() },
    worker,
    observeWorker,
    publisher: { fetch: publisherFetch },
    ...(options.listenerAdmission
      ? { listenerAdmission: options.listenerAdmission }
      : {}),
  });
  closes.push(async () => {
    await controller.close();
    for (const [input] of worker.mock.calls)
      await rm(input.directory, { recursive: true, force: true });
    ledger.close();
  });
  const execution = await controller.store.configure(
    {
      expectedRevision: 0,
      profile: {
        kind: 'execution',
        projectId: projectRef,
        agentId: 'repairer',
        repository,
        repositoryId: 19,
        image,
        model: 'synthetic-model',
        reasoningEffort: 'medium',
        providerAuth: { env: 'STATION_SYNTHETIC_PROVIDER' },
      },
    },
    operator,
  );
  expect(execution.enabled).toBe(false);
  await controller.store.setEnabled(execution.id, 1, true, operator);
  const publisher = await controller.store.configure(
    {
      expectedRevision: 0,
      profile: {
        kind: 'publisher',
        repository: 'kontourai/station',
        repositoryId: 19,
        appId: 7,
        installationId: 8,
        privateKeyAuth: { env: 'STATION_SYNTHETIC_APP_KEY' },
      },
    },
    operator,
  );
  await controller.store.setEnabled(publisher.id, 1, true, operator);
  const app = createIsolatedRepairRoutes({
    controller,
    operator: async () => operator,
  });
  const request = async (path: string, value: unknown) =>
    app.request(`http://fixture.test/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(value),
    });
  const sourceInput = {
    kind: 'github-poll',
    name: 'fixture',
    repository,
    grants: [
      {
        projectId: projectRef,
        agentId: 'repairer',
        actions:
          options.publishBranch === false
            ? ['isolated-repair']
            : ['isolated-repair', 'publish-branch'],
      },
    ],
  };
  expect((await request('sources', sourceInput)).status).toBe(200);
  const source = policy.listSources()[0]!;
  expect(source.enabled).toBe(false);
  expect(
    (
      await request('rules', {
        name: QUALIFICATION_RULE.name,
        sourceId: source.id,
        match: QUALIFICATION_RULE.match,
        episode: QUALIFICATION_RULE.episode,
        rateLimit: QUALIFICATION_RULE.rateLimit,
        action: {
          kind: 'isolated-repair',
          projectId: projectRef,
          agentId: 'repairer',
          profileId: execution.id,
          instructions: 'Repair the failing fixture.',
          budget: { maxProviderRequests: 2, maxWallRuntimeMs: 60_000 },
        },
      })
    ).status,
  ).toBe(200);
  const before = controller.automationConfiguration();
  expect(
    (
      await request('configuration/enable', {
        kind: 'source',
        id: source.id,
        expectedFingerprint: before.fingerprint,
        enabled: true,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await request('configuration/enable', {
        kind: 'rule',
        id: policy.read().rules[0]!.id,
        expectedFingerprint: before.fingerprint,
        enabled: true,
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await request('configuration/enable', {
        kind: 'rule',
        id: policy.read().rules[0]!.id,
        expectedFingerprint: controller.automationConfiguration().fingerprint,
        enabled: true,
      })
    ).status,
  ).toBe(200);
  const config = policy.read();
  const run = workflowRun({
    conclusion: 'failure',
    runAttempt: 2,
    updatedAt: new Date(Date.now() - 1000).toISOString(),
  });
  run.head_sha = baseSha;
  const event = normalizeGitHubWorkflowRun(run, {
    source: config.sources[0]!,
    receivedAt: Date.now(),
  });
  if (event.kind !== 'event') throw new Error(event.reason);
  const intake = () =>
    recordAutomationEvent({
      ledger,
      source: config.sources[0],
      rules: [config.rules[0]!],
      event: event.event,
      transportId: event.event.semanticKey,
      now: Date.now(),
    });
  expect(intake().outcome).toBe('matched');
  if (options.replaceProject) {
    await storage!.deleteProject(REPAIR_PROJECT.slug);
    await storage!.createProject({
      id: 'a-replacement-project',
      slug: REPAIR_PROJECT.slug,
      name: 'Station',
      workingDirectory: repo,
      createdAt: '2026-10-30T10:00:00.000Z',
      updatedAt: '2026-10-30T10:00:00.000Z',
    });
    await controller.tick();
    await controller.tick();
    // Only these fields are read when the Project was replaced.
    return { controller, tasks, ledger, worker } as never;
  }
  // The same fault again, as a later run of the workflow.
  const nextEvent = async (runId: number) => {
    const again = workflowRun({
      id: runId,
      conclusion: 'failure',
      runAttempt: 2,
      updatedAt: new Date(Date.now() - 1000).toISOString(),
    });
    again.head_sha = baseSha;
    const next = normalizeGitHubWorkflowRun(again, {
      source: config.sources[0]!,
      receivedAt: Date.now(),
    });
    if (next.kind !== 'event') throw new Error(next.reason);
    recordAutomationEvent({
      ledger,
      source: config.sources[0],
      rules: [config.rules[0]!],
      event: next.event,
      transportId: next.event.semanticKey,
      now: Date.now(),
    });
    return ledger
      .listDeliveries()
      .find(({ semanticKey }) => semanticKey === next.event.semanticKey);
  };
  if (options.platformAtStart) {
    platform = options.platformAtStart;
    await controller.tick();
    // No run exists: only these fields are read.
    return { controller, tasks, ledger, worker, nextEvent } as never;
  }
  await controller.tick();
  await vi.waitFor(() =>
    expect(controller.list()[0]?.phase, controller.list()[0]?.reasonCode).toBe(
      options.expectCanceled
        ? 'canceled'
        : options.failure || options.expectIndeterminate
          ? 'indeterminate'
          : 'proposed',
    ),
  );
  const retained = controller.store.read(controller.list()[0]!.runId)!;
  const artifact = await controller.artifact(retained.runId, operator);
  const applyPatch = () => {
    execGitSync(['apply', '--index', '--whitespace=nowarn', '-'], {
      cwd: repo,
      input: artifact.result!.patch,
      encoding: 'utf8',
    });
    expectedTree = git('write-tree');
    expect(expectedTree).toBe(artifact.result!.expectedTreeSha);
  };
  return {
    home,
    repo,
    controller,
    tasks,
    ledger,
    policy,
    worker,
    calls,
    retained,
    artifact,
    publisher,
    publisherFetch,
    execution,
    intake,
    nextEvent,
    request,
    app,
    onPlatform: (next: NodeJS.Platform) => {
      platform = next;
    },
    applyPatch,
    previews,
    disable: () => previews.setEnabled(REPAIR_PREVIEW, false),
  };
}

async function reviewedPublicationInput(
  context: Awaited<ReturnType<typeof fixture>>,
) {
  const binding = {
    bindingDigest: context.artifact.bindingDigest,
    resultDigest: context.artifact.result!.digest,
  };
  expect(
    (
      await context.request(`${context.retained.runId}/review`, {
        ...binding,
        verdict: 'approve',
        rationale: 'Reviewed exact fixture patch and native receipt limits.',
      })
    ).status,
  ).toBe(200);
  const reviewed = context.controller.store.read(context.retained.runId)!;
  return {
    ...binding,
    reviewId: reviewed.review!.id,
    publisherId: context.publisher.id,
  };
}
async function approve(context: Awaited<ReturnType<typeof fixture>>) {
  const input = await reviewedPublicationInput(context);
  const response = await context.request(
    `${context.retained.runId}/grant`,
    input,
  );
  expect(response.status).toBe(200);
  const currentGrant = context.controller.store.read(context.retained.runId)!
    .grant!;
  expect(await response.json()).toMatchObject({
    data: { id: currentGrant.id },
  });
  return currentGrant;
}

test('normalized observation creates one real Task and exact source proposal; a distinct operator review and consumed grant publish only a draft', async () => {
  const context = await fixture();
  context.applyPatch();
  expect(readFileSync(join(context.repo, 'repair.txt'), 'utf8')).toBe(
    '\uFEFFafter without newline',
  );
  expect(context.intake().outcome).toBe('duplicate');
  await context.controller.tick();
  expect(context.worker).toHaveBeenCalledTimes(1);
  expect(context.tasks.readTaskView(context.retained.taskId)?.status).toBe(
    'review',
  );
  expect(context.calls).toHaveLength(0);
  expect(
    (
      await context.request(`${context.retained.runId}/publish`, {
        grantId: '12345678-1234-4123-8123-123456789abc',
      })
    ).status,
  ).toBe(409);
  const key = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  vi.stubEnv('STATION_SYNTHETIC_APP_KEY', String(key));
  const grant = await approve(context);
  expect(context.calls).toHaveLength(0);
  const responses = await Promise.all([
    context.request(`${context.retained.runId}/publish`, { grantId: grant.id }),
    context.request(`${context.retained.runId}/publish`, { grantId: grant.id }),
  ]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(await responses.find((r) => r.status === 200)!.json()).toMatchObject({
    data: { outcome: 'published' },
  });
  expect(context.controller.store.read(context.retained.runId)?.phase).toBe(
    'published',
  );
  expect(
    context.calls.filter((c) => c.path.endsWith('/access_tokens')),
  ).toHaveLength(1);
  expect(
    context.calls.find((c) => c.path.endsWith('/pulls'))?.body,
  ).toMatchObject({ draft: true, maintainer_can_modify: false });
  expect(context.calls.some((c) => /merge|labels|automerge/.test(c.path))).toBe(
    false,
  );
  expect(context.tasks.readTaskView(context.retained.taskId)?.status).toBe(
    'done',
  );
  expect(
    (await context.request(`${context.retained.runId}/archive`, {})).status,
  ).toBe(200);
  expect(context.controller.list()).toHaveLength(0);
  expect(
    (await context.controller.artifact(context.retained.runId, operator))
      .publication?.outcome,
  ).toBe('published');
});

test('a repair reaches a proposal when the event repository differs from its source only in letter case', async () => {
  const context = await fixture({ repository: 'KontourAI/Station' });
  expect(context.retained.intent.event.fields.repository).toBe(
    'kontourai/station',
  );
  expect(context.worker).toHaveBeenCalledOnce();
  expect(context.controller.list()[0]?.phase).toBe('proposed');
});

test.each(['protected', 'authority', 'stopped'] as const)(
  'refuses %s result before a proposal or publication credential can exist',
  async (failure) => {
    const context = await fixture({ failure });
    expect(context.retained.result).toBeUndefined();
    expect(context.calls).toHaveLength(0);
    await context.controller.tick();
    expect(context.worker).toHaveBeenCalledTimes(1);
    expect(
      (
        await context.request(`${context.retained.runId}/grant`, {
          bindingDigest: 'a'.repeat(64),
          resultDigest: 'b'.repeat(64),
          reviewId: crypto.randomUUID(),
          publisherId: context.publisher.id,
        })
      ).status,
    ).toBe(failure === 'authority' ? 404 : 409);
  },
);

test('revocation preserves operator inspection and historical repository attribution; unresolved publication cannot consume its grant again', async () => {
  const context = await fixture();
  context.applyPatch();
  const grant = await approve(context);
  vi.stubEnv('STATION_SYNTHETIC_APP_KEY', 'not-a-private-key');
  const receipt = await context.controller.publish(
    context.retained.runId,
    grant.id,
    operator,
  );
  expect(receipt.outcome).toBe('indeterminate');
  expect(
    context.controller.store.read(context.retained.runId)?.grant?.consumedAt,
  ).toBeTruthy();
  await expect(
    context.controller.publish(context.retained.runId, grant.id, operator),
  ).rejects.toThrow();
  await context.disable();
  await context.controller.store.configure(
    {
      expectedRevision: 2,
      profile: {
        ...context.controller.store.execution(context.execution.id)!,
        repository: 'other/repository',
      },
    },
    operator,
  );
  expect(context.controller.list()[0]?.repository).toBe('kontourai/station');
  expect(
    (await context.controller.artifact(context.retained.runId, operator)).result
      ?.patch,
  ).toContain('repair.txt');
  expect(
    (
      await context.request(`${context.retained.runId}/followup`, {
        rationale:
          'Inspect the immutable branch/checkpoints manually before any new event.',
      })
    ).status,
  ).toBe(200);
  expect(context.controller.store.read(context.retained.runId)?.phase).toBe(
    'indeterminate',
  );
  const denied = createIsolatedRepairRoutes({
    controller: context.controller,
    operator: async () => {
      throw new Error('agent');
    },
  });
  expect((await denied.request('http://fixture.test/profiles')).status).toBe(
    403,
  );
  expect(
    (
      await denied.request('http://fixture.test/profiles', {
        method: 'POST',
        body: '{}',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await createIsolatedRepairRoutes({
        operator: async () => operator,
      }).request('http://fixture.test/')
    ).status,
  ).toBe(404);
});

test('turning the preview off ends an unconsumed publication grant; turning it back on publishes nothing until the operator grants again', async () => {
  const context = await fixture();
  context.applyPatch();
  const key = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  vi.stubEnv('STATION_SYNTHETIC_APP_KEY', String(key));
  const input = await reviewedPublicationInput(context);
  const granted = await context.request(
    `${context.retained.runId}/grant`,
    input,
  );
  expect(granted.status).toBe(200);
  const held = context.controller.store.read(context.retained.runId)!.grant!;
  // Off and on again with no tick in between.
  await context.previews.setEnabled(REPAIR_PREVIEW, false);
  await context.previews.setEnabled(REPAIR_PREVIEW, true);
  expect(
    (
      await context.request(`${context.retained.runId}/publish`, {
        grantId: held.id,
      })
    ).status,
  ).toBe(409);
  expect(context.calls).toHaveLength(0);
  expect(
    context.controller.store.read(context.retained.runId)?.grant?.consumedAt,
  ).toBeUndefined();
  // The next tick revokes it durably and returns the run to review.
  await context.controller.tick();
  const revoked = context.controller.store.read(context.retained.runId)!;
  expect(revoked.phase).toBe('reviewed');
  expect(revoked.grant).toMatchObject({ id: held.id });
  expect(revoked.grant?.revokedAt).toBeTruthy();
  // A grant given after the choice change publishes as before.
  const regranted = await context.request(
    `${context.retained.runId}/grant`,
    input,
  );
  expect(regranted.status).toBe(200);
  const fresh = context.controller.store.read(context.retained.runId)!.grant!;
  expect(fresh.id).not.toBe(held.id);
  const published = await context.request(`${context.retained.runId}/publish`, {
    grantId: fresh.id,
  });
  expect(published.status).toBe(200);
  expect(await published.json()).toMatchObject({
    data: { outcome: 'published' },
  });
});

test('a grant held while the preview is off is revoked by the next tick, before it is turned back on', async () => {
  const context = await fixture();
  const input = await reviewedPublicationInput(context);
  expect(
    (await context.request(`${context.retained.runId}/grant`, input)).status,
  ).toBe(200);
  const held = context.controller.store.read(context.retained.runId)!.grant!;
  await context.disable();
  await context.controller.tick();
  const revoked = context.controller.store.read(context.retained.runId)!;
  expect(revoked.phase).toBe('reviewed');
  expect(revoked.grant).toMatchObject({ id: held.id });
  expect(revoked.grant?.revokedAt).toBeTruthy();
  await context.previews.setEnabled(REPAIR_PREVIEW, true);
  expect(
    (
      await context.request(`${context.retained.runId}/publish`, {
        grantId: held.id,
      })
    ).status,
  ).toBe(409);
  expect(context.calls).toHaveLength(0);
});

test('publication cancellation revokes authority while an unknown HTTP effect settles; it never reports that a remote effect was undone', async () => {
  const context = await fixture();
  context.applyPatch();
  const key = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  vi.stubEnv('STATION_SYNTHETIC_APP_KEY', String(key));
  const grant = await approve(context);
  let announce: () => void = () => {};
  let release: () => void = () => {};
  const reached = new Promise<void>((resolve) => {
    announce = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetch = context.publisherFetch.getMockImplementation()!;
  context.publisherFetch.mockImplementation(async (url, init) => {
    if (url.endsWith('/access_tokens')) {
      announce();
      await released;
    }
    return fetch(url, init);
  });
  const publication = context.controller.publish(
    context.retained.runId,
    grant.id,
    operator,
  );
  await reached;
  const cancellation = context.controller.cancel(
    context.retained.runId,
    operator,
  );
  await vi.waitFor(() =>
    expect(
      context.controller.store.read(context.retained.runId)?.grant?.revokedAt,
    ).toBeTruthy(),
  );
  release();
  expect((await publication).outcome).toBe('indeterminate');
  expect((await cancellation)?.phase).toBe('indeterminate');
  await context.controller.cancel(context.retained.runId, operator);
  expect(context.controller.store.read(context.retained.runId)?.phase).toBe(
    'indeterminate',
  );
  expect(context.calls.some((call) => call.path.endsWith('/git/refs'))).toBe(
    false,
  );
});

test('result census rejects a case-fold collision against an unchanged source path on a case-sensitive filesystem', async (testContext) => {
  const root = temporary('repair-case-sensitivity-');
  writeFileSync(join(root, 'a'), 'a');
  try {
    writeFileSync(join(root, 'A'), 'A', { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      testContext.skip('Case-sensitive filesystem required');
    throw error;
  }
  const context = await fixture({ failure: 'case' });
  expect(context.worker).toHaveBeenCalledTimes(1);
  expect(context.retained.reasonCode).toBe('repair-source-case-collision');
  expect(context.retained.result).toBeUndefined();
});

test('operator resolution releases global admission after stopped unknown repairs while retaining unknown-effect evidence and refusing replay', async () => {
  const context = await fixture({ failure: 'protected' });
  const config = context.policy.read();
  const original = config.rules[0]!;
  const second = await context.policy.createRule({
    ...original,
    name: 'second failed repair',
  });
  await context.policy.setEnabled({
    kind: 'rule',
    id: second.id,
    expectedFingerprint:
      context.controller.automationConfiguration().fingerprint,
    enabled: true,
  });
  const source = context.policy.read().sources[0]!;
  const normalized = normalizeGitHubWorkflowRun(
    workflowRun({
      id: 55555555,
      runAttempt: 2,
      conclusion: 'failure',
      updatedAt: new Date(Date.now() - 1000).toISOString(),
    }),
    { source, receivedAt: Date.now() },
  );
  if (normalized.kind !== 'event') throw new Error(normalized.reason);
  recordAutomationEvent({
    ledger: context.ledger,
    source,
    rules: context.policy
      .actionableRules(source.id)
      .filter((r) => r.id === second.id),
    event: normalized.event,
    transportId: normalized.event.semanticKey,
    now: Date.now(),
  });
  await context.controller.tick();
  await vi.waitFor(() =>
    expect(
      context.controller.list().filter((r) => r.phase === 'indeterminate'),
    ).toHaveLength(2),
  );
  context.ledger.openEpisode({
    ruleId: 'capacity-probe',
    episodeKey: 'capacity-probe',
    episodeId: '1',
    maxAttempts: 1,
    now: Date.now(),
  });
  const admission = {
    episodeKey: 'capacity-probe',
    expectedEpisodeId: '1',
    deliveryKey: 'a'.repeat(64),
    now: Date.now(),
    maxStartsPerHour: 2,
    maxConcurrentActions: 2,
  };
  expect(context.ledger.claimAction(admission).kind).not.toBe('claimed');
  vi.spyOn(context.ledger, 'updateIntent').mockImplementationOnce(() => {
    throw new Error('synthetic SQLite release failure');
  });
  expect(
    (
      await context.request(`${context.retained.runId}/resolve`, {
        acknowledgeUnknownEffects: true,
        rationale:
          'Acknowledge unknown effects; try durable admission release.',
      })
    ).status,
  ).toBe(409);
  expect(
    context.controller.store.read(context.retained.runId)?.admissionReleasedAt,
  ).toBeUndefined();
  expect(
    (await context.request(`${context.retained.runId}/archive`, {})).status,
  ).toBe(409);
  expect(context.ledger.claimAction(admission).kind).not.toBe('claimed');
  expect(
    (
      await context.request(`${context.retained.runId}/resolve`, {
        acknowledgeUnknownEffects: true,
        rationale:
          'Worker stopped; acknowledge unknown effects and release admission without retry.',
      })
    ).status,
  ).toBe(200);
  expect(
    context.ledger.readIntent(context.retained.intent.intentId)?.state,
  ).toBe('failed');
  expect(context.controller.store.read(context.retained.runId)?.phase).toBe(
    'indeterminate',
  );
  const claim = context.ledger.claimAction(admission);
  expect(claim.kind).toBe('claimed');
  if (claim.kind === 'claimed') claim.receipt.release();
  expect(
    (await context.request(`${context.retained.runId}/archive`, {})).status,
  ).toBe(200);
  expect(
    (await context.controller.artifact(context.retained.runId, operator)).phase,
  ).toBe('indeterminate');
});

test('a source that grants isolated execution only cannot grant publication after a valid exact-result review', async () => {
  const context = await fixture({ publishBranch: false });
  const input = await reviewedPublicationInput(context);
  expect(context.tasks.readTaskView(context.retained.taskId)?.status).toBe(
    'done',
  );
  expect(context.controller.store.read(context.retained.runId)?.phase).toBe(
    'reviewed',
  );
  expect(
    (await context.request(`${context.retained.runId}/grant`, input)).status,
  ).toBe(409);
  expect(
    context.controller.store.read(context.retained.runId)?.grant,
  ).toBeUndefined();
  expect(context.calls).toHaveLength(0);
  expect(context.worker).toHaveBeenCalledTimes(1);
});

test('#4519: under the managed limit the worker relay binds loopback and passes listener admission, or the repair is refused on Linux', async () => {
  const admitted: number[] = [];
  const listenerAdmission: ManagedListenerAdmission = {
    localClientsOnly: true,
    admit: async ({ port }) => {
      admitted.push(port);
      throw new Error('Tailscale Serve forwards port to it');
    },
  };
  const linux = process.platform === 'linux';
  const context = await fixture({
    listenerAdmission,
    expectCanceled: linux,
  });
  if (linux) {
    expect(context.worker).not.toHaveBeenCalled();
    expect(context.retained.reasonCode).toBe(MANAGED_REPAIR_RELAY_REFUSED);
    return;
  }
  expect(context.worker).toHaveBeenCalledTimes(1);
  const relay = context.worker.mock.calls[0]![0].relay!;
  expect(relay.host).toBe('127.0.0.1');
  await expect(relay.admit(43191)).rejects.toThrow(
    MANAGED_REPAIR_RELAY_REFUSED,
  );
  expect(admitted).toEqual([43191]);
});

test('an observe isolated-repair rule records would-start and starts no intent or repair run (#4509)', async () => {
  const context = await fixture();
  const original = context.policy.read().rules[0]!;
  const observed = await context.policy.createRule({
    ...original,
    name: 'observed repair',
  });
  expect(observed.mode).toBe('observe');
  const source = context.policy.read().sources[0]!;
  const normalized = normalizeGitHubWorkflowRun(
    workflowRun({
      id: 55555556,
      runAttempt: 2,
      conclusion: 'failure',
      updatedAt: new Date(Date.now() - 1000).toISOString(),
    }),
    { source, receivedAt: Date.now() },
  );
  if (normalized.kind !== 'event') throw new Error(normalized.reason);
  const intentsBefore = context.ledger.listActionIntents().length;
  expect(
    recordAutomationEvent({
      ledger: context.ledger,
      source,
      rules: context.policy
        .actionableRules(source.id)
        .filter((rule) => rule.id === observed.id),
      event: normalized.event,
      transportId: normalized.event.semanticKey,
      now: Date.now(),
    }).outcome,
  ).toBe('matched');
  expect(context.ledger.listDeliveries()[0]?.decisions).toEqual([
    expect.objectContaining({
      ruleId: observed.id,
      mode: 'observe',
      outcome: 'would-start',
      actionKind: 'isolated-repair',
      projectId: 'project',
      agentId: 'repairer',
    }),
  ]);
  expect(
    context.ledger
      .listActionIntents()
      .filter((intent) => intent.ruleId === observed.id),
  ).toEqual([]);
  await context.controller.tick();
  await context.controller.tick();
  expect(context.ledger.listActionIntents()).toHaveLength(intentsBefore);
  expect(
    context.controller.store.list().map((run) => run.intent.ruleId),
  ).toEqual([original.id]);
  expect(context.worker).toHaveBeenCalledTimes(1);
});

test('a retained live repair intent is refused when its rule is switched off and never dispatches after it returns to live (#4509)', async () => {
  const context = await fixture();
  const original = context.policy.read().rules[0]!;
  const second = await context.policy.createRule({
    ...original,
    name: 'second repair',
  });
  const setMode = (mode: 'off' | 'observe' | 'live') =>
    context.policy.setEnabled({
      kind: 'rule',
      id: second.id,
      expectedFingerprint:
        context.controller.automationConfiguration().fingerprint,
      mode,
    });
  await setMode('live');
  const source = context.policy.read().sources[0]!;
  const normalized = normalizeGitHubWorkflowRun(
    workflowRun({
      id: 55555557,
      runAttempt: 2,
      conclusion: 'failure',
      updatedAt: new Date(Date.now() - 1000).toISOString(),
    }),
    { source, receivedAt: Date.now() },
  );
  if (normalized.kind !== 'event') throw new Error(normalized.reason);
  recordAutomationEvent({
    ledger: context.ledger,
    source,
    rules: context.policy
      .actionableRules(source.id)
      .filter((rule) => rule.id === second.id),
    event: normalized.event,
    transportId: normalized.event.semanticKey,
    now: Date.now(),
  });
  const intent = context.ledger
    .listActionIntents()
    .find((candidate) => candidate.ruleId === second.id);
  expect(intent?.state).toBe('pending');
  await setMode('off');
  await context.controller.tick();
  expect(context.ledger.readIntent(intent!.intentId)).toMatchObject({
    state: 'refused',
    reason: 'policy_changed',
  });
  await setMode('live');
  await context.controller.tick();
  await context.controller.tick();
  expect(
    context.controller.store.list().map((run) => run.intent.ruleId),
  ).toEqual([original.id]);
  expect(context.worker).toHaveBeenCalledTimes(1);
});

test('the repair mode check alone refuses an intent whose fingerprint matches the rule as it is now in observe (#4509)', async () => {
  const context = await fixture();
  const original = context.policy.read().rules[0]!;
  const created = await context.policy.createRule({
    ...original,
    name: 'observed repair',
  });
  const config = context.policy.read();
  const source = config.sources[0]!;
  const rule = config.rules.find((candidate) => candidate.id === created.id)!;
  expect(rule.mode).toBe('observe');
  const normalized = normalizeGitHubWorkflowRun(
    workflowRun({
      id: 55555558,
      runAttempt: 2,
      conclusion: 'failure',
      updatedAt: new Date(Date.now() - 1000).toISOString(),
    }),
    { source, receivedAt: Date.now() },
  );
  if (normalized.kind !== 'event') throw new Error(normalized.reason);
  const event = normalized.event;
  const episodeKey = automationEpisodeKey(rule, event)!;
  const episodeId = '55555558.2';
  // Intake never retains an intent for an observe rule, so write one through
  // the ledger's intake transaction with the current observe rule's
  // fingerprint: only the controller's mode checks can refuse it.
  context.ledger.recordIntake({
    delivery: {
      sourceId: source.id,
      transportId: event.semanticKey,
      semanticKey: event.semanticKey,
      eventType: event.type,
      receivedAt: Date.now(),
      outcome: 'matched',
      ruleId: rule.id,
    },
    openings: [
      {
        ruleId: rule.id,
        episodeKey,
        episodeId,
        maxAttempts: 1,
        now: Date.now(),
      },
    ],
    closings: [],
    intents: [
      {
        intentId: automationIntentId(rule.id, episodeKey, episodeId),
        sourceId: source.id,
        ruleId: rule.id,
        episodeKey,
        episodeId,
        policyFingerprint: automationPolicyFingerprint(source, rule),
        event,
        action: rule.action as Extract<
          typeof rule.action,
          { kind: 'isolated-repair' }
        >,
      },
    ],
    now: Date.now(),
  });
  const intent = context.ledger
    .listActionIntents()
    .find((candidate) => candidate.ruleId === rule.id);
  expect(intent?.state).toBe('pending');
  await context.controller.tick();
  await context.controller.tick();
  expect(context.ledger.readIntent(intent!.intentId)).toMatchObject({
    state: 'refused',
    reason: 'policy_changed',
  });
  expect(
    context.controller.store.list().map((run) => run.intent.ruleId),
  ).toEqual([original.id]);
  expect(context.worker).toHaveBeenCalledTimes(1);
});

/**
 * #4575: a pending repair intent whose rule disappears (deleted) or stops
 * being an isolated-repair rule (kind changed) is refused on the next tick,
 * so restoring the identical rule inside the 72-hour event window, after an
 * intervening tick, can never dispatch the stale repair.
 */
test.each([
  ['deleted', 'delete'],
  ['changed to dispatch-task', 'change-kind'],
] as const)(
  'a pending repair intent whose rule was %s is refused and never dispatches after the rule is restored (#4575)',
  async (_label, change) => {
    const context = await fixture();
    const original = context.policy.read().rules[0]!;
    const second = await context.policy.createRule({
      ...original,
      name: 'second repair',
    });
    await context.policy.setEnabled({
      kind: 'rule',
      id: second.id,
      expectedFingerprint:
        context.controller.automationConfiguration().fingerprint,
      mode: 'live',
    });
    const source = context.policy.read().sources[0]!;
    const normalized = normalizeGitHubWorkflowRun(
      workflowRun({
        id: 55555559,
        runAttempt: 2,
        conclusion: 'failure',
        updatedAt: new Date(Date.now() - 1000).toISOString(),
      }),
      { source, receivedAt: Date.now() },
    );
    if (normalized.kind !== 'event') throw new Error(normalized.reason);
    recordAutomationEvent({
      ledger: context.ledger,
      source,
      rules: context.policy
        .actionableRules(source.id)
        .filter((rule) => rule.id === second.id),
      event: normalized.event,
      transportId: normalized.event.semanticKey,
      now: Date.now(),
    });
    const intent = context.ledger
      .listActionIntents()
      .find((candidate) => candidate.ruleId === second.id);
    expect(intent?.state).toBe('pending');

    // Hand edits, as an operator restoring a backup would make them.
    const live = JSON.parse(readFileSync(context.policy.path, 'utf8'));
    const write = (configuration: unknown) =>
      writeFileSync(context.policy.path, JSON.stringify(configuration), {
        mode: 0o600,
      });
    if (change === 'delete') {
      write({
        ...live,
        rules: live.rules.filter(
          (rule: { id: string }) => rule.id !== second.id,
        ),
      });
    } else {
      // The source must also grant dispatch-task, or the edited file would
      // be unreadable and the tick would refuse nothing at all.
      write({
        ...live,
        sources: live.sources.map((s: { grants: { actions: string[] }[] }) => ({
          ...s,
          grants: s.grants.map((grant) => ({
            ...grant,
            actions: [...grant.actions, 'dispatch-task'],
          })),
        })),
        rules: live.rules.map(
          (rule: { id: string; action: Record<string, unknown> }) =>
            rule.id === second.id
              ? {
                  ...rule,
                  action: {
                    kind: 'dispatch-task',
                    projectId: rule.action.projectId,
                    agentId: rule.action.agentId,
                    instructions: rule.action.instructions,
                    budget: {
                      maxTurns: 2,
                      maxTokens: 10_000,
                      maxWallRuntimeMs: 60_000,
                    },
                  },
                }
              : rule,
        ),
      });
      expect(context.policy.read().rules.length).toBe(live.rules.length);
    }
    // The intervening tick: the intent is refused, not skipped.
    await context.controller.tick();
    expect(context.ledger.readIntent(intent!.intentId)).toMatchObject({
      state: 'refused',
      reason: 'policy_changed',
    });
    // Restore the identical configuration within the event window: the
    // fingerprint matches again, but the refused intent stays refused.
    write(live);
    await context.controller.tick();
    await context.controller.tick();
    expect(context.ledger.readIntent(intent!.intentId)?.state).toBe('refused');
    expect(
      context.controller.store.list().map((run) => run.intent.ruleId),
    ).toEqual([original.id]);
    expect(context.worker).toHaveBeenCalledTimes(1);
  },
);

test('a repair rule naming its Project by slug or id creates its Task under the slug and reaches a proposal', async () => {
  for (const projectRef of [REPAIR_PROJECT.slug, REPAIR_PROJECT.id]) {
    const context = await fixture({ projectRef });
    expect(context.retained.intent.action.projectId).toBe(REPAIR_PROJECT.id);
    expect(context.tasks.readTaskView(context.retained.taskId)?.projectId).toBe(
      REPAIR_PROJECT.slug,
    );
    expect(context.artifact.result).toBeTruthy();
  }
});

test('a repair whose Project was deleted and recreated under the same slug starts nothing', async () => {
  const context = await fixture({
    projectRef: REPAIR_PROJECT.slug,
    replaceProject: true,
  });
  expect(context.controller.list()).toEqual([]);
  expect(context.tasks.listTasks()).toEqual([]);
  expect(context.worker).not.toHaveBeenCalled();
});

const blockedTask = async (context: Awaited<ReturnType<typeof fixture>>) => {
  await vi.waitFor(() =>
    expect(context.tasks.readTaskView(context.retained.taskId)?.status).toBe(
      'blocked',
    ),
  );
  return context.tasks.readTaskView(context.retained.taskId)!;
};

test('a repair that stopped before any model request blocks its Task, says nothing was spent, and lets the next failure start a new one', async () => {
  const context = await fixture({
    expectCanceled: true,
    workerFails: async () => {
      throw new Error(
        'Cannot connect to the Docker daemon at unix:///Users/me/.docker/run/docker.sock. Is the docker daemon running?',
      );
    },
  });
  const task = await blockedTask(context);
  expect(task.repairStop).toMatchObject({ ran: false, reason: 'docker' });
  expect(task.repairStop?.detail).toContain('Is the docker daemon running?');
  expect(task.repairStop?.detail).not.toContain('/Users/me');
  expect(isolatedRepairStopWords(task.repairStop!)).toEqual({
    word: "Repair didn't start",
    reason: "Station couldn't use Docker. No model ran and nothing was spent.",
    nextStep: 'Start Docker. The next failure starts a new repair.',
  });
  const delivery = context.ledger.listDeliveries()[0];
  expect(delivery).toMatchObject({
    outcome: 'failed',
    reason: 'repair-not-started',
  });
  expect(context.ledger.listOpenEpisodes()).toEqual([]);
  expect((await context.nextEvent(55555555))?.decisions).toMatchObject([
    { outcome: 'intent-retained' },
  ]);
  await context.controller.tick();
  await vi.waitFor(() => expect(context.worker).toHaveBeenCalledTimes(2));
});

test('a repair that stopped after a model request blocks its Task, says the result is unknown, and still holds the next failure back', async () => {
  const context = await fixture({
    expectIndeterminate: true,
    workerFails: async (input) => {
      input.onModelRequest?.();
      throw new Error('worker container termination unverified');
    },
  });
  const task = await blockedTask(context);
  expect(task.repairStop).toMatchObject({ ran: true, reason: 'other' });
  expect(isolatedRepairStopWords(task.repairStop!).reason).toBe(
    'The repair stopped while it was running. Its result is unknown, and it may have cost credits.',
  );
  expect(context.ledger.listDeliveries()[0]).toMatchObject({
    outcome: 'indeterminate',
    reason: 'repair-result-unknown',
  });
  expect(context.ledger.listOpenEpisodes()).toMatchObject([
    { state: 'indeterminate' },
  ]);
  expect((await context.nextEvent(55555555))?.decisions).toMatchObject([
    { outcome: 'suppressed', reason: 'episode-indeterminate' },
  ]);
  await context.controller.tick();
  expect(context.worker).toHaveBeenCalledTimes(1);
});

test('a repair a person stops says so on its Task', async () => {
  const context = await fixture({
    expectCanceled: true,
    workerFails: async (input, controller) => {
      const stopped = new Promise<never>((_, reject) =>
        input.signal.addEventListener('abort', () =>
          reject(new Error('repair-execution-stopped')),
        ),
      );
      void controller.cancel(input.runId, operator);
      return stopped;
    },
  });
  expect((await blockedTask(context)).repairStop).toMatchObject({
    ran: false,
    reason: 'person',
  });
});

test('a repair whose Station ended is told as unknown, because nobody knows whether it asked a model', async () => {
  const context = await fixture();
  await context.controller.store.change(
    context.retained.runId,
    context.retained.revision,
    (run) => ({
      ...run,
      phase: 'executing',
      owner: {
        pid: spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid,
        start: 'a Station that is gone',
      },
    }),
  );
  // As the scheduler does: a tick leaves a run alone while it is still active.
  await vi.waitFor(async () => {
    await context.controller.tick();
    expect(context.controller.list()[0]?.phase).toBe('indeterminate');
  });
  expect((await blockedTask(context)).repairStop).toMatchObject({
    ran: true,
    reason: 'station-ended',
  });
});

test('moving a blocked repair Task on clears its reason', async () => {
  const context = await fixture({
    expectCanceled: true,
    workerFails: async () => {
      throw new Error('repair-credential-unavailable');
    },
  });
  const task = await blockedTask(context);
  expect(task.repairStop?.reason).toBe('credential');
  await context.tasks.updateTaskStatus(task.id, 'todo');
  expect(context.tasks.readTaskView(task.id)?.repairStop).toBeUndefined();
});

test('on Windows an event starts nothing: no Task, no worker, the reason in Automations, and the next failure is not held back', async () => {
  const context = await fixture({ platformAtStart: 'win32' });
  expect(context.tasks.listTasks()).toEqual([]);
  expect(context.controller.list()).toEqual([]);
  expect(context.worker).not.toHaveBeenCalled();
  expect(context.ledger.listDeliveries()[0]).toMatchObject({
    outcome: 'refused',
    reason: 'docker_repairs_on_windows',
  });
  expect(context.ledger.listOpenEpisodes()).toEqual([]);
  expect((await context.nextEvent(55555555))?.decisions).toMatchObject([
    { outcome: 'intent-retained' },
  ]);
});

test('on Windows a repair profile and a repair rule cannot be enabled, and the answer says why; reviewing and switching off keep working', async () => {
  const context = await fixture();
  context.onPlatform('win32');
  const refused = async (path: string, value: unknown) => {
    const response = await context.request(path, value);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      success: false,
      error: DOCKER_REPAIRS_ON_WINDOWS,
    });
  };
  const rule = context.policy.read().rules[0]!;
  const fingerprint = () =>
    context.controller.automationConfiguration().fingerprint;
  await refused(`profiles/${context.execution.id}/enable`, {
    expectedRevision: 2,
    enabled: true,
  });
  await refused('configuration/enable', {
    kind: 'rule',
    id: rule.id,
    expectedFingerprint: fingerprint(),
    mode: 'live',
  });
  expect((await reviewedPublicationInput(context)).bindingDigest).toBe(
    context.artifact.bindingDigest,
  );
  expect(
    (
      await context.request('configuration/enable', {
        kind: 'rule',
        id: rule.id,
        expectedFingerprint: fingerprint(),
        enabled: false,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await context.request(`profiles/${context.execution.id}/enable`, {
        expectedRevision: 2,
        enabled: false,
      })
    ).status,
  ).toBe(200);
});
