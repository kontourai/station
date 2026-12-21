/** @vitest-environment jsdom */
/**
 * Project settings → Factory runs and Task → Factory run, against the real
 * `/api/open-factory-runs` routes, run service, Flow Agents planner and run
 * reducer, TaskGraph store, Feature Preview registry, automation operator
 * proof and hardened Git reads of a real repository (#6584). The browser
 * side is the shipped SDK transport: `fetch` is the only seam, and it hands
 * each request to the Hono app unchanged.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  OPEN_FACTORY_RUNS_API_PATH,
  type OpenFactoryRunGrantView,
  type OpenFactoryRunPreview,
  type OpenFactoryRunView,
} from '@kontourai/station-contracts/open-factory-run';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Hono } from 'hono';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../../../src-server/__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../../../src-server/__test-utils__/temp-dirs.js';
import { automationOperatorProof } from '../../../../../src-server/routes/operations/automation-operator-proof.js';
import { createOpenFactoryRunRoutes } from '../../../../../src-server/routes/projects/open-factory-run-routes.js';
import {
  openFactoryProjectPort,
  openFactoryTaskPort,
} from '../../../../../src-server/runtime/routes/open-factory-run-composition.js';
import { FeaturePreviewRegistry } from '../../../../../src-server/services/feature-previews/feature-preview-registry.js';
import { createOpenFactoryGitReader } from '../../../../../src-server/services/open-factory/open-factory-git-snapshot.js';
import { OpenFactoryRunService } from '../../../../../src-server/services/open-factory/open-factory-run-service.js';
import { TaskGraphService } from '../../../../../src-server/services/projects/task-graph-service.js';
import { execGitSync } from '../../../../../src-server/utils/git-exec.js';
import { createLogger } from '../../../../../src-server/utils/logger.js';
import { TaskOpenFactoryRunPanel } from '../../task-workspace/TaskOpenFactoryRunPanel';
import { newOpenFactoryRequestKey } from '../openFactoryRunClient';
import { ProjectOpenFactoryRunsSection } from '../ProjectOpenFactoryRunsSection';

const ui = vi.hoisted(() => ({
  navigate: vi.fn(),
  flags: new Set<string>(),
  authority: {
    apiBase: 'http://factory.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  },
}));

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: ui.navigate }),
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ui.authority,
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => ui.flags,
}));

const temp = trackTempDirs();
const PROJECT_ID = 'project-widget';
const OPERATOR = 'operator-in-person';

const FACTORY = `schemaVersion: "0.2.0"
name: Widget change review
description: Review one proposed Widget change and stop for a maintainer.
codeForges:
  - github
repositories:
  - owner: acme
    name: widget
networkPolicy: {}
workerDefaults:
  model: auto
blueprint:
  worker: foreman
  start:
    to: scope
  stages:
    scope:
      displayName: Scope the change
      worker: foreman
      inputs: Base and head revisions.
      outputs: The changed paths.
      prompt: List the changed paths. Do not edit anything.
      to: inspect
    inspect:
      displayName: Inspect
      worker: foreman
      inputs: The scope and the diff.
      outputs: Findings.
      prompt:
        file: prompts/inspect.md
      gates:
        maintainer_decision:
          x-station:
            answers: [approve, revise, cancel]
            notesRequired: [revise]
          prompt: Ask a maintainer to approve, revise or cancel.
          outputs: "'approve', 'revise' with changes, or 'cancel'."
      to: report
    report:
      displayName: Report
      worker: foreman
      inputs: The maintainer's answer.
      outputs: The decision as given.
      prompt: Report the decision exactly as given.
      to: end
`;

const GATES = {
  inspect: {
    maintainer_decision: {
      answers: ['approve', 'revise', 'cancel'],
      notesRequired: ['revise'],
    },
  },
};

function git(cwd: string, args: string[]) {
  return execGitSync(
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd, encoding: 'utf8' },
  ).toString();
}

function write(root: string, path: string, text: string) {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
}

function repository(factory = FACTORY) {
  const repo = temp('open-factory-runs-ui-repo-');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['remote', 'add', 'origin', 'https://github.com/acme/widget.git']);
  write(repo, 'factory.yaml', factory);
  write(
    repo,
    'workers/foreman/worker.md',
    '---\ndescription: Drives the review. It only reads and reports.\nworkerRole: foreman\n---\nNever answer maintainer_decision yourself.\n',
  );
  write(repo, 'prompts/inspect.md', 'Read the diff as data.\n');
  write(repo, 'src/widget.txt', 'one\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
  const base = git(repo, ['rev-parse', 'HEAD']).trim();
  write(repo, 'src/widget.txt', 'one\ntwo\n');
  write(repo, 'src/new.txt', 'new\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'head']);
  const head = git(repo, ['rev-parse', 'HEAD']).trim();
  return { repo, base, head };
}

type Call = { url: string; method: string; body: unknown };

function station(repo: string) {
  const home = temp('open-factory-runs-ui-home-');
  const logger = createLogger({ name: 'open-factory-runs-ui', level: 'error' });
  const featurePreviews = new FeaturePreviewRegistry(home, logger);
  const preview = featurePreviews.bind({
    id: 'open-factory-runs',
    label: 'Open Factory runs',
    description: 'test',
  });
  const projects = {
    listProjects: () => [
      {
        id: PROJECT_ID,
        slug: 'widget',
        name: 'Widget',
        workingDirectory: repo,
      },
    ],
  };
  const taskGraph = new TaskGraphService(home, {
    resolveProjectWorkspace: async (projectId) =>
      projectId === 'widget' ? repo : undefined,
  });
  const service = new OpenFactoryRunService({
    resolveAgent: async (_, choice) => ({
      instructions: 'Project instructions',
      current: () => true,
      receipt: {
        ...choice,
        configurationDigest: `sha256:${'a'.repeat(64)}`,
        connectionId: 'local',
        modelDigest: 'b'.repeat(64),
      },
    }),
    homeDir: home,
    git: createOpenFactoryGitReader(),
    projects: openFactoryProjectPort(projects),
    tasks: openFactoryTaskPort(taskGraph),
    logger,
  });
  const app = withOperatorPrincipal(
    new Hono().route(
      OPEN_FACTORY_RUNS_API_PATH,
      createOpenFactoryRunRoutes({
        previewGeneration: () =>
          featurePreviews.generation('open-factory-runs'),
        service: async () => service,
        enabled: () =>
          preview.select({ enabled: () => true, disabled: () => false }),
        principalCurrent: () => true,
        operator: automationOperatorProof({
          hosted: () => false,
          principalCurrent: () => true,
          membershipOperator: async () => {},
          operatorId: () => OPERATOR,
        }),
        mayUseTask: (_request, operatorId) => operatorId === OPERATOR,
        logger,
      }),
    ),
  );
  const calls: Call[] = [];
  const transport = { dropNextResponseTo: null as string | null };
  setClientCredentialResolver(() => ({
    origin: ui.authority.apiBase,
    requestAuthority: ui.authority,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === 'http://localhost:11434/v1/chat/completions')
        return Response.json({
          model: 'widget:small',
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'Local opinion: approve' },
            },
          ],
        });
      const method = init?.method ?? 'GET';
      calls.push({
        url,
        method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      const response = await app.request(url, init);
      const path = new URL(url).pathname;
      if (
        transport.dropNextResponseTo &&
        path.endsWith(transport.dropNextResponseTo)
      ) {
        // The request reached Station; its answer is lost on the way back.
        transport.dropNextResponseTo = null;
        throw new TypeError('Failed to fetch');
      }
      return response;
    }),
  );
  /** Another client of the same Station (a second tab), straight to the API. */
  const api = async <T,>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ) => {
    const response = await app.request(`${OPEN_FACTORY_RUNS_API_PATH}${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { 'Content-Type': 'application/json' },
    });
    const json = (await response.json()) as { data: T };
    if (!response.ok) throw new Error(JSON.stringify(json));
    return json.data;
  };
  return {
    taskGraph,
    calls,
    transport,
    api,
    enable: () => featurePreviews.setEnabled('open-factory-runs', true),
    disable: () => featurePreviews.setEnabled('open-factory-runs', false),
  };
}

type Station = ReturnType<typeof station>;

async function launchToGate(
  s: Station,
  change: { base: string; head: string },
) {
  const request = {
    projectId: PROJECT_ID,
    revision: 'HEAD',
    change,
    mapping: { workers: { foreman: 'station.read-only-review' } },
    gates: GATES,
  };
  const preview = await s.api<OpenFactoryRunPreview>(
    'POST',
    '/preview',
    request,
  );
  const grant = await s.api<OpenFactoryRunGrantView>('POST', '/grants', {
    ...request,
    reviewDigest: preview.reviewDigest,
  });
  const { run } = await s.api<{ run: OpenFactoryRunView }>('POST', '/runs', {
    grantId: grant.id,
    reviewDigest: grant.reviewDigest,
    idempotencyKey: newOpenFactoryRequestKey(),
  });
  return run;
}

const clients: QueryClient[] = [];
function mount(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

/** Long enough for a query the component enabled to reach `fetch`. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 150));

const runCalls = (s: Station, suffix: string, method = 'POST') =>
  s.calls.filter(
    (call) =>
      call.method === method && new URL(call.url).pathname.endsWith(suffix),
  );

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  ui.navigate.mockReset();
  ui.flags = new Set();
});

describe('Project settings → Factory runs', () => {
  let fixture: ReturnType<typeof repository>;
  let s: Station;

  beforeEach(async () => {
    fixture = repository();
    s = station(fixture.repo);
    await s.enable();
    ui.flags = new Set(['open-factory-runs']);
  });

  test('runs the selected local agent, keeps model text separate and requires explicit Project opt-in', async () => {
    const task = await s.taskGraph.createTask({
      title: 'Review this Task',
      projectId: 'widget',
    });
    mount(
      <ProjectOpenFactoryRunsSection
        projectId={PROJECT_ID}
        authority={ui.authority}
      />,
    );
    const click = (name: string) =>
      fireEvent.click(screen.getByRole('button', { name }));
    await screen.findByText('Start your first run');
    click('New run');
    click('Check blueprint');
    await screen.findByText('Can rehearse');
    const enter = (name: string, value: string) =>
      fireEvent.change(screen.getByLabelText(name), { target: { value } });
    enter('Run foreman on', 'station.local-ollama');
    enter('Project agent ID', 'reviewer');
    enter('Installed model tag', 'widget:small');
    enter('Task ID to review (optional)', task.id);
    enter('Required answer at every gate', 'approve');
    click('Use approve, revise, cancel');
    fireEvent.click(screen.getByRole('button', { name: /^Review/ }));
    await screen.findByText('Ready to grant', {}, { timeout: 10000 });
    click('Grant access');
    await screen.findByText('Access granted', {}, { timeout: 10000 });
    click('Run on local model');
    await screen.findByText('Needs your answer', {}, { timeout: 20000 });
    expect(screen.getAllByText('Local opinion: approve')).toHaveLength(2);
    expect(runCalls(s, '/responses')).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: /approve/ }));
    click('Record answer');
    await screen.findByText('Finished', {}, { timeout: 15000 });
    expect(runCalls(s, '/policy')).toHaveLength(0);
    click('Require this review across the Project…');
    expect(runCalls(s, '/policy')).toHaveLength(0);
    click('Require review');
    await screen.findByText(
      'Required for dispatch and resume',
      {},
      { timeout: 10000 },
    );
    expect(runCalls(s, '/policy')).toHaveLength(1);
  }, 60000);
  test('walks check, choices, review, grant and an unconfirmed launch to the gate, then records the answer', async () => {
    // A Station opened over plain HTTP on a LAN address is not a secure
    // context: `crypto.randomUUID` is absent there.
    vi.stubGlobal('crypto', {
      getRandomValues: crypto.getRandomValues.bind(crypto),
    });
    mount(
      <ProjectOpenFactoryRunsSection
        projectId={PROJECT_ID}
        authority={ui.authority}
      />,
    );
    // The limit is on screen before anything can be started.
    expect(screen.getByText('Choose how stages run')).toBeTruthy();
    await screen.findByText('Start your first run');
    expect(s.calls.map((call) => new URL(call.url).pathname)).toEqual([
      `${OPEN_FACTORY_RUNS_API_PATH}/policy`,
      `${OPEN_FACTORY_RUNS_API_PATH}/runs`,
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'New run' }));
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Record a change between two commits',
      }),
    );
    fireEvent.change(screen.getByLabelText('Base'), {
      target: { value: fixture.base },
    });
    fireEvent.change(screen.getByLabelText('Head'), {
      target: { value: fixture.head },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check blueprint' }));
    await screen.findByText('Can rehearse');
    // The check asked with no choices filled in; nothing was prefilled.
    expect(runCalls(s, '/preview')[0]?.body).toMatchObject({
      mapping: { workers: {} },
      gates: {},
      change: { base: fixture.base, head: fixture.head },
    });
    const review = () => screen.getByRole('button', { name: /^Review/ });
    expect((review() as HTMLButtonElement).disabled).toBe(true);
    const host = screen.getByLabelText('Run foreman on') as HTMLSelectElement;
    expect(host.value).toBe('');
    expect(
      within(host).getByRole('option', {
        name: 'Project agent on local Ollama',
      }),
    ).toHaveProperty('disabled', false);
    fireEvent.change(host, { target: { value: 'station.read-only-review' } });
    fireEvent.click(
      screen.getByRole('button', { name: 'Use approve, revise, cancel' }),
    );
    expect(
      (screen.getByRole('checkbox', { name: 'revise' }) as HTMLInputElement)
        .checked,
    ).toBe(true);

    fireEvent.click(review());
    await screen.findByText('Ready to grant');
    expect(runCalls(s, '/preview')[1]?.body).toMatchObject({
      mapping: { workers: { foreman: 'station.read-only-review' } },
      gates: GATES,
    });
    expect(screen.getByText(/No outbound network/)).toBeTruthy();
    expect(
      screen.getByText(
        /Stop at maintainer_decision until the Station operator answers/,
      ),
    ).toBeTruthy();
    expect(runCalls(s, '/grants')).toHaveLength(0);

    // An edit after the review withdraws it; the same choices bring it back.
    const answers = screen.getByLabelText('Answers you can give');
    fireEvent.change(answers, { target: { value: 'approve, revise' } });
    expect(
      screen.getByText('Your choices changed. Review again.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Grant access' })).toBeNull();
    fireEvent.change(answers, { target: { value: 'approve, revise, cancel' } });

    fireEvent.click(screen.getByRole('button', { name: 'Grant access' }));
    await screen.findByText('Access granted');
    expect(runCalls(s, '/grants')[0]?.body).toMatchObject({
      reviewDigest: expect.stringMatching(/^sha256:/),
    });

    s.transport.dropNextResponseTo = `${OPEN_FACTORY_RUNS_API_PATH}/runs`;
    fireEvent.click(screen.getByRole('button', { name: 'Launch rehearsal' }));
    await screen.findByText('Launch not confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Retry launch' }));
    await screen.findByText('Needs your answer');
    const launches = runCalls(s, `${OPEN_FACTORY_RUNS_API_PATH}/runs`);
    expect(launches).toHaveLength(2);
    expect(launches[1]?.body).toEqual(launches[0]?.body);
    expect(s.taskGraph.listTasks('widget')).toHaveLength(1);

    // Stage facts are shown as records of a host that ran no model.
    expect(screen.getAllByText('Model execution disabled').length).toBe(2);
    expect(screen.getByText('Rehearsal · no model ran')).toBeTruthy();
    expect(screen.getByText('Blocked')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /revise/ }));
    const record = screen.getByRole('button', { name: 'Record answer' });
    expect((record as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Note (required)'), {
      target: { value: 'Split the widget change.' },
    });
    fireEvent.click(record);
    await screen.findByText('Finished');
    const [task] = s.taskGraph.listTasks('widget');
    expect(task?.status).toBe('done');
    expect(runCalls(s, '/responses')[0]?.body).toMatchObject({
      stage: 'inspect',
      attempt: 1,
      gate: 'maintainer_decision',
      answer: 'revise',
      note: 'Split the widget change.',
    });
    expect(screen.getByText('Split the widget change.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Task' }));
    expect(ui.navigate).toHaveBeenCalledWith(
      `/tasks/${encodeURIComponent(task?.id ?? '')}`,
    );
  });

  test('pauses when the checkout changes, resumes after a recheck, and re-reads a gate another client answered', async () => {
    const run = await launchToGate(s, {
      base: fixture.base,
      head: fixture.head,
    });
    mount(
      <ProjectOpenFactoryRunsSection
        projectId={PROJECT_ID}
        authority={ui.authority}
        initialRunId={run.id}
      />,
    );
    await screen.findByText('Needs your answer');

    git(fixture.repo, [
      'remote',
      'set-url',
      'origin',
      'https://github.com/someone/else.git',
    ]);
    fireEvent.click(screen.getByRole('radio', { name: /approve/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Record answer' }));
    await screen.findByText('Paused: the reviewed setup changed');
    expect(screen.getByText('Resume the run before answering.')).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Record answer',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    git(fixture.repo, [
      'remote',
      'set-url',
      'origin',
      'https://github.com/acme/widget.git',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Check and resume' }));
    await waitFor(() =>
      expect(
        screen.queryByText('Paused: the reviewed setup changed'),
      ).toBeNull(),
    );
    expect(screen.getByText('Needs your answer')).toBeTruthy();

    // A second tab answers first; this one still shows the open gate.
    const current = await s.api<OpenFactoryRunView>('GET', `/runs/${run.id}`);
    await s.api('POST', `/runs/${run.id}/responses`, {
      requestId: 'other-tab-0001',
      expectedRevision: current.revision,
      stage: 'inspect',
      attempt: 1,
      gate: 'maintainer_decision',
      answer: 'approve',
    });
    fireEvent.click(screen.getByRole('radio', { name: /cancel/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Record answer' }));
    await screen.findByText(
      'The run changed before your answer arrived. This is its current state.',
    );
    await screen.findByText('Finished');
    const final = await s.api<OpenFactoryRunView>('GET', `/runs/${run.id}`);
    expect(final.responses.map((response) => response.answer)).toEqual([
      'approve',
    ]);
  });

  test('with the preview turned off, answering stops but revoke and cancel still work', async () => {
    const run = await launchToGate(s, {
      base: fixture.base,
      head: fixture.head,
    });
    mount(
      <ProjectOpenFactoryRunsSection
        projectId={PROJECT_ID}
        authority={ui.authority}
        initialRunId={run.id}
      />,
    );
    await screen.findByText('Needs your answer');
    await s.disable();

    fireEvent.click(screen.getByRole('radio', { name: /approve/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Record answer' }));
    await screen.findByText(
      'Factory runs are off. You can still cancel this run or revoke its access.',
    );
    expect(
      (
        screen.getByRole('button', {
          name: 'Record answer',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'More run actions' }));
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Revoke access…' }),
    );
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Revoke access',
      }),
    );
    await screen.findByText(/^Revoked/);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel run…' }));
    const cancel = screen.getByRole('button', { name: 'Cancel run' });
    expect((cancel as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Why cancel?'), {
      target: { value: 'Rehearsal no longer needed.' },
    });
    fireEvent.click(cancel);
    // The run's badge and its Task's status both read Canceled.
    expect(await screen.findAllByText('Canceled')).toHaveLength(2);
    expect(s.taskGraph.readTaskView(run.task.id)?.status).toBe('canceled');
    expect(runCalls(s, '/responses')).toHaveLength(1);
    const final = await s.api<OpenFactoryRunView>('GET', `/runs/${run.id}`);
    expect(final.responses).toEqual([]);
    expect(final.cancellation?.reason).toBe('Rehearsal no longer needed.');
  });

  test('a run whose access was revoked elsewhere can only be canceled', async () => {
    const run = await launchToGate(s, {
      base: fixture.base,
      head: fixture.head,
    });
    mount(
      <ProjectOpenFactoryRunsSection
        projectId={PROJECT_ID}
        authority={ui.authority}
        initialRunId={run.id}
      />,
    );
    await screen.findByText('Needs your answer');
    await s.api('POST', `/grants/${run.grantId}/revoke`);
    fireEvent.click(screen.getByRole('radio', { name: /approve/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Record answer' }));
    await screen.findByText(
      'The access for this run was revoked or expired. The run can only be canceled.',
    );
    expect(
      screen.getByText(
        'Access for this run was revoked. It can only be canceled.',
      ),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Record answer',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel run…' })).toBeTruthy();
  });

  test('retries a lost policy read without changing the requirement or launching a run', async () => {
    s.transport.dropNextResponseTo = `${OPEN_FACTORY_RUNS_API_PATH}/policy`;
    mount(
      <ProjectOpenFactoryRunsSection
        projectId={PROJECT_ID}
        authority={ui.authority}
      />,
    );
    const title = 'Couldn’t check the Task review requirement';
    await screen.findByText(title);
    fireEvent.click(screen.getByRole('button', { name: 'Retry check' }));
    await waitFor(() => expect(screen.queryByText(title)).toBeNull());
    expect(runCalls(s, '/policy', 'GET')).toHaveLength(2);
    expect(runCalls(s, '/policy')).toHaveLength(0);
    expect(runCalls(s, '/runs')).toHaveLength(0);
  });

  test('a refused request never renders host paths', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          {
            success: false,
            code: 'open_factory_invalid_request',
            error: 'Invalid /private/secret',
          },
          { status: 400 },
        ),
      ),
    );
    mount(
      <ProjectOpenFactoryRunsSection
        projectId={PROJECT_ID}
        authority={ui.authority}
      />,
    );
    await screen.findByText('Couldn’t read factory runs');
    expect(screen.queryByText(/private\/secret/)).toBeNull();
  });

  test('a Blueprint this host cannot run is refused by name before any choice', async () => {
    fixture = repository(
      FACTORY.replace(
        'networkPolicy: {}',
        'networkPolicy:\n  allowedHosts:\n    - example.com',
      ),
    );
    s = station(fixture.repo);
    await s.enable();
    mount(
      <ProjectOpenFactoryRunsSection
        projectId={PROJECT_ID}
        authority={ui.authority}
      />,
    );
    await screen.findByText('Start your first run');
    fireEvent.click(screen.getByRole('button', { name: 'New run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check blueprint' }));
    await screen.findByText('Can’t rehearse here');
    expect(screen.getByText('Not supported on this Station')).toBeTruthy();
    expect(screen.getByText(/capability\.network/)).toBeTruthy();
    expect(screen.queryByLabelText('Run foreman on')).toBeNull();
    expect(runCalls(s, '/grants')).toHaveLength(0);
  });

  test('a Station without the route says so and offers nothing to start', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Not Found', { status: 404 })),
    );
    mount(
      <ProjectOpenFactoryRunsSection
        projectId={PROJECT_ID}
        authority={ui.authority}
      />,
    );
    await screen.findByText('This Station doesn’t offer factory runs.');
    expect(screen.queryByRole('button', { name: 'New run' })).toBeNull();
  });
});

describe('Task → Factory run', () => {
  test('a renamed Task still shows its own run and gate', async () => {
    const fixture = repository();
    const s = station(fixture.repo);
    await s.enable();
    const run = await launchToGate(s, {
      base: fixture.base,
      head: fixture.head,
    });
    const task = s.taskGraph.readTaskView(run.task.id);
    if (!task) throw new Error('Task missing');
    ui.flags = new Set(['open-factory-runs']);
    mount(
      <TaskOpenFactoryRunPanel
        projectId={PROJECT_ID}
        task={{ ...task, title: 'Review changes' }}
        visible
      />,
    );
    await screen.findByText('Needs your answer');
    expect(screen.getByText('Answer maintainer_decision')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /approve/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Record answer' }));
    await screen.findByText('Finished');
    expect(s.taskGraph.readTaskView(run.task.id)?.status).toBe('done');
  });

  test('reads nothing while the preview is off until asked, then offers only cancel and revoke', async () => {
    const fixture = repository();
    const s = station(fixture.repo);
    await s.enable();
    const run = await launchToGate(s, {
      base: fixture.base,
      head: fixture.head,
    });
    await s.disable();
    const task = s.taskGraph.readTaskView(run.task.id);
    if (!task) throw new Error('Task missing');
    mount(
      <TaskOpenFactoryRunPanel projectId={PROJECT_ID} task={task} visible />,
    );
    await quiet();
    expect(s.calls).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Show run' }));
    await screen.findByText('Needs your answer');
    expect(
      screen.getByText(
        'Factory runs are off. You can still cancel this run or revoke its access.',
      ),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Record answer',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel run…' })).toBeTruthy();
  });

  test('an ordinary Task reads nothing and shows nothing', async () => {
    const fixture = repository();
    const s = station(fixture.repo);
    await s.enable();
    ui.flags = new Set(['open-factory-runs']);
    const { container } = mount(
      <TaskOpenFactoryRunPanel
        projectId={PROJECT_ID}
        task={{
          id: 'task-1',
          title: 'Open Factory: Widget',
          createdBy: 'user',
          createdAt: '2026-12-16T12:00:00Z',
          projectId: PROJECT_ID,
        }}
        visible
      />,
    );
    await quiet();
    expect(container.textContent).toBe('');
    expect(s.calls).toHaveLength(0);
  });
});
