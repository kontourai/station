/**
 * @vitest-environment jsdom
 * @vitest-environment-options {"url":"https://review.example.test/"}
 */
import { createHash, webcrypto } from 'node:crypto';
import {
  PROJECT_SHARED_TASK_VERSION,
  type ProjectSharedTaskSummary,
} from '@kontourai/station-contracts/project-shared-task';
import {
  type SharedAgentRequest,
  type SharedWorkRecord,
  TASK_ROOM_CONTEXT_VERSION,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  TASK_ROOM_SHARED_RESULT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import { taskRoomModelOptionsDigest } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { readAccountEntryContinuation } from '../account-entry-continuation';
import { GuestTaskReply } from '../GuestTaskReply';
import { discussionLink } from '../guest-review-link';

const apiBase = window.location.origin;
const principalId = `human:deployment:${'a'.repeat(64)}`;
const replacement = `human:deployment:${'b'.repeat(64)}`;
const shared: ProjectSharedTaskSummary = {
  version: PROJECT_SHARED_TASK_VERSION,
  shareId: '5c43244d-983d-4795-8b12-bf49c02632d6',
  sharedAt: '2026-09-20T00:01:00.000Z',
  project: {
    stationId: 'test-station',
    localProjectId: 'a',
    localProjectSlug: 'alpha',
    portableProjectId: 'a-portable',
  },
  task: {
    id: 'review',
    title: 'Rollout',
    status: 'ready',
    createdAt: '2026-09-20T00:00:00.000Z',
  },
};
const task = {
  taskId: shared.task.id,
  taskCreatedAt: shared.task.createdAt,
  projectId: shared.project.localProjectId,
};
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const makeBrief = (documentRevision: string, text: string) => ({
  version: TASK_ROOM_CONTEXT_VERSION,
  title: 'Rollout',
  description: '',
  text,
  documentRevision,
  digest: hash(
    JSON.stringify([
      TASK_ROOM_CONTEXT_VERSION,
      task.projectId,
      task.taskId,
      task.taskCreatedAt,
      'Rollout',
      '',
      documentRevision,
      text,
    ]),
  ),
});
const brief = makeBrief('v1', 'Friday at 11');
const markdown =
  '**Approved** [Notes](https://example.test) ![tracker](https://example.test/image) <img src="//example.test/pixel">';
const thread = {
  ...task,
  conversationId: 'conversation',
  originSessionId: 'session',
};
const reference = {
  ...thread,
  version: TASK_ROOM_SHARED_RESULT_VERSION,
  sessionId: 'session',
  turnId: 'published',
  sequence: 5,
  proposalDigest: 'b'.repeat(64),
  contentDigest: hash(markdown),
};
const revised = {
  ...reference,
  turnId: 'updated',
  sequence: 6,
  contentDigest: hash('Updated answer'),
};
const latest = {
  ...reference,
  turnId: 'latest',
  sequence: 7,
  contentDigest: hash('Latest answer'),
};
const agentId = 'editor';
const modelId = 'local-model';
const ok = (data: unknown) => Response.json({ success: true, data });
const button = (name: string) => screen.findByRole('button', { name });
const field = () =>
  screen.getByRole('textbox', { name: 'Ask about this Task' });

function mount({
  reader = principalId,
  discussion,
  link,
  decided = false,
  role = 'contributor',
  granted = true,
  historyOnly = false,
  preview = true,
  empty = false,
  writable = true,
  origin = apiBase,
  holdAnswer,
  availableModels = [modelId],
  loseAck = false,
  loseWithdrawal = false,
  review,
  revision = false,
  latestPublished = false,
  onTyping,
  refuseRetry = false,
  refusal = 'context',
}: {
  reader?: string;
  discussion?: string;
  link?: string;
  decided?: boolean;
  role?: string;
  granted?: boolean;
  historyOnly?: boolean;
  preview?: boolean;
  empty?: boolean;
  writable?: boolean;
  origin?: string;
  holdAnswer?: Promise<void>;
  availableModels?: string[];
  loseAck?: boolean;
  loseWithdrawal?: boolean;
  review?: (path: string, input?: Record<string, unknown>) => Response;
  revision?: boolean;
  latestPublished?: boolean;
  onTyping?: (typing: boolean) => void;
  refuseRetry?: boolean;
  refusal?: 'context' | 'thread' | 'definition';
} = {}) {
  vi.stubGlobal('crypto', webcrypto);
  const commands: SharedAgentRequest[] = [];
  const calls: string[] = [];
  const approvals: unknown[] = [];
  const auth: string[] = [];
  const violations: string[] = [];
  let session = reader;
  let accepted: SharedWorkRecord | undefined;
  const earlier: SharedWorkRecord[] = [];
  let currentBrief = brief;
  let definitionFingerprint = `sha256:${'a'.repeat(64)}`;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const request = new URL(url);
    const path = request.pathname;
    if (new Headers(init?.headers).has('authorization')) auth.push(path);
    if (path === '/api/account-auth/session')
      return ok({
        principal: { id: session, kind: 'human', display: 'Guest' },
        issuer: 'station:test',
        expiresAt: '2099-01-01T00:00:00.000Z',
        contacts: [],
      });
    if (path === '/api/tool-library/access')
      return Response.json({
        success: true,
        principalId: reader,
        data: {
          principalId: reader,
          station: { operator: false },
          projects: [{ id: 'a', slug: 'alpha', role }],
        },
      });
    if (path === '/api/tasks/review/room')
      return ok({
        kind: 'existing',
        scope: { projectId: 'alpha', taskId: task.taskId },
        channelId: 'task-room',
        assurance: 'L0',
        capabilities: {
          historyRead: true,
          messageWrite: writable,
          live: true,
          documentRead: true,
          documentWrite: false,
          revisionLinks: false,
        },
      });
    calls.push(path);
    if (
      request.origin !== apiBase ||
      request.searchParams.get('share') !== shared.shareId ||
      init?.redirect !== 'error'
    )
      violations.push(path);
    if (path.endsWith('/agent-requests/shared-capabilities')) {
      if (!preview)
        return Response.json(
          {
            success: false,
            code: 'feature_preview_disabled',
            previewId: 'shared-task-agents',
          },
          { status: 404 },
        );
      if (granted && historyOnly)
        return ok({
          version: TASK_ROOM_SHARED_WORK_VERSION,
          kind: 'unavailable',
          reason: 'agent',
        });
      return granted
        ? ok({
            version: TASK_ROOM_SHARED_WORK_VERSION,
            kind: 'available',
            contextVersion: TASK_ROOM_SHARED_CONTEXT_VERSION,
            resultVersion: TASK_ROOM_SHARED_RESULT_VERSION,
            mode: 'model-only',
            nextTurn: 'durable',
            definitionBinding: 'required',
            agents: [
              {
                agentId,
                definitionFingerprint,
                modelIds: availableModels,
              },
            ],
            context: currentBrief,
          })
        : new Response(null, { status: 404 });
    }
    if (path.endsWith('/agent-decisions/shared')) {
      if (!granted) return new Response(null, { status: 404 });
      if (init?.method === 'POST') {
        approvals.push(JSON.parse(String(init.body)));
        throw new Error('Acknowledgement lost');
      }
      return ok({
        canApprove: role === 'admin',
        accepted:
          decided || approvals.length
            ? [
                {
                  reference,
                  approverId: principalId,
                  acceptedAt: '2026-12-01T12:00:00.000Z',
                },
              ]
            : [],
      });
    }
    if (path.endsWith('/agent-results/shared') && !granted)
      return Response.json(
        { success: false, error: 'Shared request unavailable.' },
        { status: 404 },
      );
    if (path.endsWith('/agent-results/shared') && empty) return ok([]);
    if (path.endsWith('/agent-results/shared'))
      return ok([
        ...(latestPublished
          ? [{ agentId, modelId, requesterId: 'teammate', reference: latest }]
          : []),
        { agentId, modelId, requesterId: 'teammate', reference },
        ...(revision
          ? [{ agentId, modelId, requesterId: principalId, reference: revised }]
          : []),
      ]);
    if (path.endsWith('/agent-results/session/latest'))
      return ok({ reference: latest, markdown: 'Latest answer' });
    if (path.endsWith('/agent-results/session/updated'))
      return ok({ reference: revised, markdown: 'Updated answer' });
    if (
      /\/agent-results\/session\/(published|updated|latest)\/review(?:\/|$)/.test(
        path,
      )
    ) {
      const ref = path.includes('/latest/')
        ? latest
        : path.includes('/updated/')
          ? revised
          : reference;
      if (
        new Headers(init?.headers).get('X-Station-Review-Actor') !==
          encodeURIComponent(reader) ||
        request.searchParams.get('sequence') !== String(ref.sequence) ||
        request.searchParams.get('contentDigest') !== ref.contentDigest ||
        request.searchParams.get('proposalDigest') !== ref.proposalDigest
      )
        violations.push(path);
      return (
        review?.(
          path,
          init?.body ? JSON.parse(String(init.body)) : undefined,
        ) ??
        Response.json(
          {
            success: false,
            code: 'feature_preview_disabled',
            previewId: 'task-review',
            error: 'Off',
          },
          { status: 404 },
        )
      );
    }
    if (path.endsWith('/agent-results/session/published')) {
      await holdAnswer;
      return ok({ reference, markdown });
    }
    if (path.endsWith('/agent-requests/shared')) {
      if (init?.method === 'POST') {
        const command = JSON.parse(String(init.body)) as SharedAgentRequest;
        if (command.expectedDefinitionFingerprint !== definitionFingerprint)
          violations.push('unreviewed agent');
        commands.push(command);
        if (loseAck && commands.length === 1)
          throw new Error('connection closed');
        if (refuseRetry && commands.length === (loseAck ? 2 : 1)) {
          if (command.review && refusal === 'context')
            currentBrief = makeBrief('v2', 'Friday at 12');
          return ok({
            version: TASK_ROOM_SHARED_WORK_VERSION,
            kind: 'not-sent',
            reason: refusal,
            ...task,
            expectedActorId: principalId,
            operationId: command.operationId,
            inputDigest: await taskRoomModelOptionsDigest(command),
          });
        }
        const context = {
          version: TASK_ROOM_SHARED_CONTEXT_VERSION,
          brief: currentBrief,
          results: command.context.results.map((reference) => ({
            reference,
            markdown:
              reference.turnId === revised.turnId
                ? 'Updated answer'
                : reference.turnId === latest.turnId
                  ? 'Latest answer'
                  : markdown,
          })),
        } as const;
        accepted = {
          ...task,
          version: TASK_ROOM_SHARED_WORK_VERSION,
          operationId: command.operationId,
          requesterId: principalId,
          expectedActorId: principalId,
          agentId,
          modelId,
          inputDigest: await taskRoomModelOptionsDigest(command),
          context: {
            ...context,
            digest: await taskRoomModelOptionsDigest(context),
          },
          thread,
          target: command.target,
          state: 'waiting',
        };
        return ok({ kind: 'accepted', record: accepted, replayed: false });
      }
      return ok({
        version: TASK_ROOM_SHARED_WORK_VERSION,
        records: accepted ? [...earlier, accepted] : earlier,
      });
    }
    if (
      accepted &&
      path.endsWith(`/agent-requests/shared/${accepted.operationId}`) &&
      init?.method === 'DELETE'
    ) {
      const command = JSON.parse(String(init.body));
      if (
        command.expectedActorId !== principalId ||
        command.inputDigest !== accepted.inputDigest
      )
        violations.push('withdraw');
      if (loseWithdrawal) {
        accepted = undefined;
        throw new Error('connection closed');
      }
      accepted = { ...accepted, state: 'withdrawn' };
      return ok({ kind: 'accepted', record: accepted, replayed: false });
    }
    violations.push(path);
    throw new Error(`Unexpected request ${path}`);
  });
  const client = new QueryClient();
  const view = (actor: string) => (
    <QueryClientProvider client={client}>
      <GuestTaskReply
        discussion={discussion}
        accepted={link}
        apiBase={origin}
        principalId={actor}
        shared={shared}
        onSent={vi.fn()}
        onTyping={onTyping}
      />
    </QueryClientProvider>
  );
  const rendered = render(view(reader));
  return {
    commands,
    approvals,
    calls,
    auth,
    violations,
    client,
    earlier,
    accepted: () => {
      if (!accepted) throw new Error('No accepted request');
      return accepted;
    },
    setAccepted: (record?: SharedWorkRecord) => {
      accepted = record;
    },
    editAgent: () => {
      definitionFingerprint = `sha256:${'b'.repeat(64)}`;
    },
    reopen: () => {
      rendered.rerender(<div />);
      rendered.rerender(view(reader));
    },
    replace: () => {
      session = replacement;
      rendered.rerender(view(session));
    },
    publishLatest: async () => {
      latestPublished = true;
      await act(async () => {
        await client.refetchQueries({
          queryKey: ['guest-agent-answers'],
          type: 'active',
        });
      });
    },
    changeModels: (options: string[]) => {
      availableModels = options;
      definitionFingerprint = `sha256:${'b'.repeat(64)}`;
    },
    turnOff: async () => {
      historyOnly = true;
      await act(async () => {
        await client.refetchQueries({
          queryKey: ['guest-task-agent'],
          type: 'active',
        });
      });
    },
    downgrade: async () => {
      role = 'commenter';
      granted = false;
      await act(async () => {
        await client.refetchQueries({
          queryKey: ['guest-agent-answers'],
          type: 'active',
        });
      });
    },
    switchAccount: () => {
      session = replacement;
    },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

test('inspects a teammate’s text without loading assets, refines the reviewed answer and withdraws a waiting request', async () => {
  const result = mount({});
  const reply = await screen.findByRole('textbox', {
    name: 'Reply to this Task',
  });
  fireEvent.change(reply, { target: { value: 'Private draft' } });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  const answer = await screen.findByRole('region', {
    name: 'Published answer',
  });
  await waitFor(() =>
    expect(answer.querySelector('strong')?.textContent).toBe('Approved'),
  );
  expect(answer.textContent).toContain('Notes');
  expect(answer.textContent).toContain('Image omitted');
  expect(answer.querySelector('img,iframe,a')).toBeNull();
  fireEvent.click(await screen.findByText('Answer details'));
  expect(
    screen.getByText('Independent checks').nextElementSibling?.textContent,
  ).toBe('None attached');
  expect(screen.getByText('Funding').nextElementSibling?.textContent).toBe(
    'Details unavailable',
  );
  expect(screen.queryByText('Accept this answer')).toBeNull();
  fireEvent.click(await button('Plain text'));
  expect(answer.textContent).toBe(markdown);
  expect(answer.querySelector('img,iframe,a')).toBeNull();
  fireEvent.click(await button('Refine'));
  fireEvent.change(field(), { target: { value: 'Improve it' } });
  expect(field().getAttribute('enterkeyhint')).toBe('enter');
  expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(true);
  expect(screen.getByText('Refining answer 1')).toBeTruthy();
  expect(result.commands).toHaveLength(0);
  fireEvent.click(await button('Send to agent'));
  fireEvent.click(await button('Withdraw'));
  await screen.findByText('Request withdrawn');
  expect(result.commands).toHaveLength(1);
  expect(result.commands[0]).toMatchObject({
    prompt: 'Improve it',
    agentId,
    modelId,
    expectedActorId: principalId,
    context: {
      brief: { documentRevision: 'v1', digest: brief.digest },
      results: [reference],
    },
    target: { kind: 'thread', thread },
  });
  expect(JSON.stringify(result.commands)).not.toContain('Private draft');
  fireEvent.click(await button('Reply'));
  expect(
    screen.getByRole('textbox', { name: 'Reply to this Task' }),
  ).toHaveProperty('value', 'Private draft');
  expect(result.auth).toEqual([]);
  expect(result.violations).toEqual([]);
});

test('an Agent edit while composing requires a new choice before dispatch, even for the only model', async () => {
  const result = mount();
  fireEvent.click(await button('Ask agent'));
  fireEvent.change(field(), { target: { value: 'Keep my draft' } });
  result.editAgent();
  fireEvent.click(await button('Send to agent'));
  const picker = await screen.findByRole('combobox', {
    name: 'Agent and model',
  });
  expect(picker).toHaveProperty('value', '');
  expect(field()).toHaveProperty('value', 'Keep my draft');
  expect(await button('Send to agent')).toHaveProperty('disabled', true);
  expect(result.commands).toEqual([]);
  const option = screen.getByRole<HTMLOptionElement>('option', {
    name: 'editor · local-model',
  });
  fireEvent.change(picker, { target: { value: option.value } });
  fireEvent.click(await button('Send to agent'));
  await button('Withdraw');
  expect(result.commands).toMatchObject([
    {
      prompt: 'Keep my draft',
      expectedDefinitionFingerprint: `sha256:${'b'.repeat(64)}`,
    },
  ]);
});

test.each([false, true])(
  'an incompatible answer keeps its draft until explicit detachment (lost reply %s)',
  async (loseAck) => {
    const result = mount({ loseAck, refuseRetry: true, refusal: 'thread' });
    fireEvent.click(await button('Ask agent'));
    fireEvent.click(await button('Answer 1 · Teammate'));
    fireEvent.click(await button('Refine'));
    fireEvent.change(field(), { target: { value: 'Keep this' } });
    fireEvent.click(await button('Send to agent'));
    if (loseAck) fireEvent.click(await button('Retry'));
    // The in-flight refinement has a disabled Detach button of its own.
    await screen.findByText('This answer can no longer be refined.');
    const detach = await button('Detach answer');
    expect(detach).toHaveProperty('disabled', false);
    expect(field()).toHaveProperty('value', 'Keep this');
    expect(await button('Send to agent')).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(detach);
    expect(
      screen.getByRole('region', { name: 'Published answer' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Refine' })).toBeNull();
    expect(result.commands).toHaveLength(loseAck ? 2 : 1);
    fireEvent.click(await button('Send to agent'));
    await button('Withdraw');
    expect(result.commands.at(-1)).toMatchObject({
      prompt: 'Keep this',
      target: { kind: 'new-thread' },
      context: { results: [] },
    });
    expect(result.commands.at(-1)?.operationId).not.toBe(
      result.commands[0]?.operationId,
    );
  },
);

test('an admin recovers a lost acceptance response and returns to the verified answer without another send', async () => {
  const result = mount({ role: 'admin' });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Accept this answer'));
  await screen.findByText('Accepted by you');
  result.reopen();
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Open accepted answer 1'));
  await screen.findByText('Approved', { selector: 'strong' });
  await screen.findByText('Accepted by you');
  expect(result.approvals).toEqual([
    { expectedActorId: principalId, reference },
  ]);
  expect(result.commands).toEqual([]);
  expect(result.violations).toEqual([]);
  expect(result.auth).toEqual([]);
});

test('an existing member can copy and reopen a decision without sending content or granting access', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const result = mount({ link: reference.proposalDigest, decided: true });
  await screen.findByText('Accepted by you');
  await screen.findByText('Approved', { selector: 'strong' });
  fireEvent.click(await button('Copy decision link'));
  await screen.findByText(/Link copied/);
  expect(writeText).toHaveBeenCalledWith(
    `${apiBase}/account#project=a&share=${shared.shareId}&accepted=${reference.proposalDigest}`,
  );
  expect(result.approvals).toEqual([]);
  expect(result.commands).toEqual([]);
  await result.downgrade();
  await waitFor(() =>
    expect(screen.queryByText('Copy decision link')).toBeNull(),
  );
  expect(screen.queryByRole('region', { name: 'Published answer' })).toBeNull();
});

test.each([false, true])(
  'a stale link never reads a different answer (existing decision %s)',
  async (decided) => {
    const result = mount({
      link: decided ? 'e'.repeat(64) : reference.proposalDigest,
      decided,
    });
    await screen.findByText('The accepted answer in this link is unavailable.');
    expect(
      result.calls.some((path) => path.endsWith('/session/published')),
    ).toBe(false);
    expect(result.approvals).toEqual([]);
    expect(result.commands).toEqual([]);
    expect(screen.queryByText('Copy decision link')).toBeNull();
  },
);

test('a refinement follows the original model even when another model is first', async () => {
  const result = mount({ availableModels: ['another', modelId] });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Refine'));
  const choice = screen.getByRole('combobox', { name: 'Agent and model' });
  expect(choice).toHaveProperty('disabled', true);
  fireEvent.change(field(), { target: { value: 'Shorter' } });
  fireEvent.click(await button('Send to agent'));
  await button('Withdraw');
  expect(result.commands).toMatchObject([
    { agentId, modelId, target: { kind: 'thread', thread } },
  ]);
});

test.each(['manual', 'refinement', 'default'])(
  'a changed agent keeps the %s draft until the guest chooses the remaining model',
  async (kind) => {
    const result = mount({ availableModels: ['another', modelId] });
    fireEvent.click(await button('Ask agent'));
    const picker = () =>
      screen.getByRole('combobox', { name: 'Agent and model' });
    if (kind === 'refinement') {
      fireEvent.click(await button('Answer 1 · Teammate'));
      fireEvent.click(await button('Refine'));
    } else if (kind === 'manual') {
      fireEvent.change(picker(), {
        target: {
          value: screen.getByRole<HTMLOptionElement>('option', {
            name: 'editor · local-model',
          }).value,
        },
      });
    }
    fireEvent.change(field(), { target: { value: 'Keep my draft' } });
    fireEvent.click(await button('Reply'));
    result.changeModels([modelId]);
    fireEvent.click(await button('Ask agent'));
    await screen.findByDisplayValue('Keep my draft');
    if (kind === 'refinement') fireEvent.click(await button('Detach answer'));
    expect(await button('Send to agent')).toHaveProperty('disabled', true);
    expect(result.commands).toEqual([]);
    expect(picker()).toHaveProperty('value', '');
    const choice = screen.getByRole<HTMLOptionElement>('option', {
      name: 'editor · local-model',
    });
    fireEvent.change(picker(), { target: { value: choice.value } });
    fireEvent.click(await button('Send to agent'));
    await button('Withdraw');
    expect(result.commands).toMatchObject([
      {
        agentId,
        modelId,
        prompt: 'Keep my draft',
        target: { kind: 'new-thread' },
        context: { results: [] },
      },
    ]);
    expect(result.violations).toEqual([]);
  },
);

test('a removed model leaves its published answer readable without a misleading refinement', async () => {
  const result = mount({ availableModels: ['another'] });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  await screen.findByText('The original agent or model is unavailable.');
  expect(screen.queryByRole('button', { name: 'Refine' })).toBeNull();
  expect(result.commands).toEqual([]);
});

const resendHint = 'Station won’t resend requests with unconfirmed answers.';

test('distinguishes same-agent requests and withdraws only the selected follow-up after reopening', async () => {
  const result = mount();
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Refine'));
  fireEvent.change(field(), { target: { value: 'First private request' } });
  fireEvent.click(await button('Send to agent'));
  await button('Withdraw');
  const accepted = result.accepted();
  const code = accepted.operationId.slice(0, 8).toUpperCase();
  const name = `Answer 1 · #${code}`;
  const local = screen.getByRole('group', { name });
  expect(local.textContent).toContain('editor · local-model');
  const hidden = { ...reference, proposalDigest: 'd'.repeat(64) };
  const context = {
    version: TASK_ROOM_SHARED_CONTEXT_VERSION,
    brief,
    results: [{ reference: hidden, markdown }],
  } as const;
  result.earlier.push(
    {
      ...accepted,
      operationId: 'private-operation',
      context: {
        ...context,
        digest: await taskRoomModelOptionsDigest(context),
      },
    },
    {
      ...accepted,
      operationId: '12345678-5555-4555-8555-555555555555',
      target: { kind: 'new-thread' },
      state: 'unconfirmed',
    },
  );
  result.reopen();
  expect(screen.queryByRole('button', { name: 'Ask agent' })).toBeNull();
  fireEvent.click(await button('Ask agent'));
  const row = await screen.findByRole('group', { name });
  const withdraw = within(row).getByRole('button', {
    name: `Withdraw ${name}`,
  });
  const held = screen.getByRole('group', {
    name: 'New question · #12345678',
    description: resendHint,
  });
  expect(held.textContent).toContain('Answer unconfirmed');
  expect(row.hasAttribute('aria-describedby')).toBe(false);
  expect(within(held).queryByRole('button')).toBeNull();
  const other = screen.getByRole('group', { name: 'Follow-up · #1' });
  expect(within(other).getByRole('button', { name: /Withdraw/ })).toBeTruthy();
  result.earlier.reverse();
  await act(async () => {
    await result.client.refetchQueries({
      queryKey: ['guest-agent-incomplete'],
    });
  });
  await waitFor(() => {
    expect(held.nextElementSibling).toBe(other);
    expect(withdraw).toHaveProperty('disabled', false);
  });
  expect(screen.getByRole('group', { name: 'Follow-up · #1' })).toBe(other);
  for (const secret of [
    accepted.operationId,
    'private-operation',
    hidden.proposalDigest,
    reference.contentDigest,
    accepted.inputDigest,
    'First private request',
    principalId,
  ]) {
    expect(document.body.innerHTML).not.toContain(secret);
  }
  expect(field()).toHaveProperty('value', '');
  expect(screen.queryByText('First private request')).toBeNull();
  fireEvent.click(withdraw);
  await screen.findByText(`Request withdrawn · #${code}`);
  await waitFor(() => expect(row.isConnected).toBe(false));
  expect(other.isConnected).toBe(true);
  expect(result.commands).toHaveLength(1);
  expect(result.violations).toEqual([]);
  expect(result.auth).toEqual([]);
});

async function heldRequest(
  intent: SharedAgentRequest,
): Promise<SharedWorkRecord> {
  const context = {
    version: TASK_ROOM_SHARED_CONTEXT_VERSION,
    brief,
    results: [],
  } as const;
  return {
    ...task,
    version: intent.version,
    operationId: intent.operationId,
    requesterId: principalId,
    expectedActorId: principalId,
    agentId,
    modelId,
    thread,
    target: intent.target,
    inputDigest: await taskRoomModelOptionsDigest(intent),
    context: { ...context, digest: await taskRoomModelOptionsDigest(context) },
    state: 'unconfirmed',
  };
}

test('never offers replay after a lost reply resolves to a held dispatch, even when a later read is empty', async () => {
  const result = mount({ loseAck: true });
  fireEvent.click(await button('Ask agent'));
  fireEvent.change(field(), { target: { value: 'Summarize' } });
  fireEvent.click(await button('Send to agent'));
  await button('Retry');
  const [intent] = result.commands;
  result.setAccepted(await heldRequest(intent));
  fireEvent.click(await button('Check status'));
  await screen.findByText('Answer unconfirmed');
  expect(screen.getByText(resendHint)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Withdraw|Retry/ })).toBeNull();
  result.setAccepted();
  await act(async () => {
    await result.client.refetchQueries({ queryKey: ['guest-agent-status'] });
  });
  const observed = result.client.getQueriesData({
    queryKey: ['guest-agent-status'],
    type: 'active',
  });
  expect(observed.map(([, state]) => state)).toEqual(['unconfirmed']);
  expect(screen.getByText('Answer unconfirmed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Withdraw|Retry/ })).toBeNull();
  expect(result.commands).toHaveLength(1);
});

test('only held requests share the no-resend hint while a lost response can still be retried', async () => {
  const result = mount({ loseAck: true });
  fireEvent.click(await button('Ask agent'));
  fireEvent.change(field(), { target: { value: 'Current private question' } });
  fireEvent.click(await button('Send to agent'));
  await button('Retry');
  const [intent] = result.commands;
  const earlierId = '12345678-5555-4555-8555-555555555555';
  result.earlier.push(await heldRequest({ ...intent, operationId: earlierId }));
  await act(async () => {
    await result.client.refetchQueries({
      queryKey: ['guest-agent-incomplete'],
    });
  });
  const localName = `New question · #${intent.operationId.slice(0, 8).toUpperCase()}`;
  const earlier = await screen.findByRole('group', {
    name: 'New question · #12345678',
    description: resendHint,
  });
  const local = screen.getByRole('group', { name: localName });
  expect(local.hasAttribute('aria-describedby')).toBe(false);
  expect(within(local).getByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(within(earlier).queryByRole('button')).toBeNull();
  result.setAccepted(await heldRequest(intent));
  fireEvent.click(await button('Check status'));
  await screen.findByRole('group', {
    name: localName,
    description: resendHint,
  });
  expect(
    screen.getAllByRole('group', { description: resendHint }),
  ).toHaveLength(2);
  expect(screen.getAllByText(resendHint)).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /Withdraw|Retry/ })).toBeNull();
  expect(document.body.innerHTML).not.toContain(earlierId);
  expect(document.body.innerHTML).not.toContain(intent.operationId);
  expect(result.commands).toHaveLength(1);
});

test('a lost withdrawal stays distinct from a lost send and cannot resend the request', async () => {
  const result = mount({ loseWithdrawal: true });
  fireEvent.click(await button('Ask agent'));
  fireEvent.change(field(), { target: { value: 'Summarize' } });
  fireEvent.click(await button('Send to agent'));
  fireEvent.click(await button('Withdraw'));
  await screen.findByText('Withdrawal unconfirmed');
  await act(async () => {
    await result.client.refetchQueries({ queryKey: ['guest-agent-status'] });
  });
  expect(screen.getByText('Withdrawal unconfirmed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Retry|Withdraw/ })).toBeNull();
  expect(result.commands).toHaveLength(1);
  expect(result.violations).toEqual([]);
});

test('checks an unknown request before reusing exactly the same intent', async () => {
  const result = mount({ role: 'admin', loseAck: true });
  fireEvent.click(await button('Ask agent'));
  fireEvent.change(field(), { target: { value: 'Summarize' } });
  fireEvent.click(await button('Send to agent'));
  await screen.findByText('Request unconfirmed');
  expect(screen.queryByText(resendHint)).toBeNull();
  fireEvent.click(await button('Retry'));
  await screen.findByText('Waiting to start');
  expect(result.commands).toHaveLength(2);
  expect(result.commands[1]).toEqual(result.commands[0]);
  expect(result.commands[0]).toMatchObject({
    target: { kind: 'new-thread' },
    context: { results: [] },
  });
  expect(result.auth).toEqual([]);
  expect(result.violations).toEqual([]);
});

test('restores the draft when the exact retry confirms the Brief changed before acceptance', async () => {
  const result = mount({ loseAck: true, refuseRetry: true });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Refine'));
  fireEvent.change(field(), { target: { value: 'Summarize' } });
  fireEvent.click(await button('Send to agent'));
  fireEvent.click(await button('Retry'));
  expect(
    await screen.findByRole('textbox', { name: 'Ask about this Task' }),
  ).toHaveProperty('value', 'Summarize');
  expect(result.commands[1]).toEqual(result.commands[0]);
  fireEvent.change(field(), { target: { value: 'What changed?' } });
  fireEvent.click(await button('Send to agent'));
  await button('Withdraw');
  expect(result.commands[2]?.operationId).not.toBe(
    result.commands[0]?.operationId,
  );
  expect(result.commands[2]).toMatchObject({
    prompt: 'What changed?',
    context: { results: [reference] },
    target: { kind: 'thread', thread },
  });
});

test.each([
  { role: 'commenter' },
  { role: 'viewer', writable: false },
  { role: 'owner', origin: 'https://station.example.test' },
  { role: 'contributor', granted: false },
  { role: 'contributor', preview: false, historyOnly: true },
  { role: 'commenter', historyOnly: true },
])(
  'keeps ordinary discussion independent of agent availability for %o',
  async (options) => {
    const result = mount(options);
    if (options.writable === false) await screen.findByText('Viewer');
    else await screen.findByText(/Can reply/);
    const checked = options.granted === false || options.preview === false;
    if (checked) await waitFor(() => expect(result.calls.length).toBe(1));
    await waitFor(() => expect(result.client.isFetching()).toBe(0));
    expect(screen.queryByRole('button', { name: 'Ask agent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Past answers' })).toBeNull();
    if (checked)
      expect(result.calls).toEqual([
        expect.stringMatching(/shared-capabilities$/),
      ]);
    else expect(result.calls).toHaveLength(0);
    expect(result.auth).toEqual([]);
  },
);

test('a delayed answer and draft disappear when the guest account changes', async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const result = mount({ role: 'owner', holdAnswer: hold });
  fireEvent.click(await button('Ask agent'));
  fireEvent.change(field(), { target: { value: 'Old draft' } });
  fireEvent.click(await button('Answer 1 · Teammate'));
  await waitFor(() =>
    expect(result.calls.some((path) => path.endsWith('/published'))).toBe(true),
  );
  result.replace();
  release();
  await screen.findByRole('textbox', { name: 'Reply to this Task' });
  await waitFor(() => expect(result.client.isFetching()).toBe(0));
  expect(screen.queryByText(/Approved/)).toBeNull();
  expect(screen.queryByDisplayValue('Old draft')).toBeNull();
  expect(result.auth).toEqual([]);
});

test('account replacement before send blocks the request and clears the agent panel', async () => {
  const result = mount({});
  fireEvent.click(await button('Ask agent'));
  fireEvent.change(field(), { target: { value: 'Ask' } });
  result.switchAccount();
  fireEvent.click(await button('Send to agent'));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Ask agent' })).toBeNull(),
  );
  expect(result.commands).toHaveLength(0);
  expect(result.auth).toEqual([]);
});

test('losing execute access removes the live answer and waiting request but retains the discussion draft', async () => {
  const result = mount();
  const reply = await screen.findByRole('textbox', {
    name: 'Reply to this Task',
  });
  fireEvent.change(reply, { target: { value: 'Still discussing' } });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  await screen.findByText('Approved', { selector: 'strong' });
  fireEvent.change(field(), { target: { value: 'Explain the rollout' } });
  fireEvent.click(await button('Send to agent'));
  await button('Withdraw');
  await result.downgrade();
  await screen.findByText('Commenter · Can reply');
  expect(
    screen.getByRole('textbox', { name: 'Reply to this Task' }),
  ).toHaveProperty('value', 'Still discussing');
  expect(screen.queryByRole('region', { name: 'Published answer' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Ask agent' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();
  expect(screen.queryByText('Approved', { selector: 'strong' })).toBeNull();
  expect(result.commands).toHaveLength(1);
  expect(result.violations).toEqual([]);
});

const reviewId = '3a2ba923-fa96-4a99-a0f7-44d92d308467';
const fromTeammate = {
  actorId: 'teammate',
  createdAt: '2026-12-01T11:00:00.000Z',
  kind: 'comment',
  body: '<img src="//test/image"> Is Friday confirmed?',
};
const opening = {
  threadId: reviewId,
  anchor: { kind: 'whole' },
  state: 'open',
  events: [fromTeammate],
};

async function linkTarget(publication = shared, thread = reviewId) {
  vi.stubGlobal('crypto', webcrypto);
  const url = new URL(await discussionLink(publication, reference, thread));
  return new URLSearchParams(url.hash.slice(1)).get('discussion')!;
}

test('copying a thread verifies access and opens the exact answer and comment after a new visit', async () => {
  const writes = vi.fn(async (_text: string) => {});
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: { writeText: writes },
  });
  window.history.replaceState(
    null,
    '',
    '/account?secret=sensitive#invitation=secret',
  );
  const alternate = {
    ...opening,
    threadId: '77777777-7777-4777-8777-777777777777',
  };
  const review = vi.fn((_path: string, _input?: Record<string, unknown>) =>
    ok({ reference, threads: [alternate, opening] }),
  );
  const source = mount({ review });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Comments · 2'));
  const copy = await button('Copy link to thread 2');
  copy.focus();
  fireEvent.click(copy);
  await waitFor(() => expect(writes).toHaveBeenCalledOnce());
  expect(document.activeElement).toBe(copy);
  const href = writes.mock.calls[0]![0];
  expect(href).toBe(
    `${apiBase}/account#project=a&share=${shared.shareId}&discussion=${await linkTarget()}`,
  );
  expect(window.location.hash).toBe('#invitation=secret');
  expect(source.commands).toEqual([]);
  cleanup();
  window.history.replaceState(null, '', href);
  const destination = readAccountEntryContinuation().destination!;
  expect(destination.discussion).toMatch(/^[0-9a-f]{64}$/);
  const reader = mount({
    reader: replacement,
    discussion: destination.discussion,
    revision: true,
    latestPublished: true,
    review,
  });
  const target = await screen.findByRole('article', {
    name: 'Thread 2 · open',
  });
  await waitFor(() => expect(document.activeElement).toBe(target));
  expect(screen.getByText('Original')).toBeTruthy();
  expect(
    reader.calls.some(
      (path) => path.includes('/updated') || path.includes('/latest'),
    ),
  ).toBe(false);
  expect(review.mock.calls.every(([_, input]) => input === undefined)).toBe(
    true,
  );
  expect(reader.commands).toEqual([]);
  expect(reader.violations).toEqual([]);
  expect(reader.auth).toEqual([]);
  await reader.downgrade();
  await screen.findByText('Commenter · Can reply');
  expect(screen.queryByText(fromTeammate.body)).toBeNull();
  expect(screen.queryByRole('button', { name: /Copy link/ })).toBeNull();
});

test.each([
  'wrong publication',
  'unknown thread',
  'wrong reference',
  'preview off',
  'revoked',
  'commenter',
  'read-only',
])(
  'a discussion with %s never opens another thread or sends anything',
  async (condition) => {
    const result = mount({
      discussion: await linkTarget(
        condition === 'wrong publication'
          ? { ...shared, shareId: '1a1aa111-aaaa-4aa1-8aa1-111111111111' }
          : shared,
        condition === 'unknown thread'
          ? '77111111-1111-4111-8111-111111111112'
          : reviewId,
      ),
      role: condition === 'commenter' ? 'commenter' : 'contributor',
      granted: condition !== 'revoked',
      writable: condition !== 'read-only',
      review:
        condition === 'preview off'
          ? undefined
          : () =>
              ok({
                reference:
                  condition === 'wrong reference' ? revised : reference,
                threads: [opening],
              }),
    });
    await screen.findByText('This discussion is unavailable.');
    await waitFor(() => expect(result.client.isFetching()).toBe(0));
    expect(
      screen.queryByRole('region', { name: 'Published answer' }),
    ).toBeNull();
    expect(screen.queryByText(fromTeammate.body)).toBeNull();
    if (
      ['wrong publication', 'commenter', 'revoked', 'read-only'].includes(
        condition,
      )
    )
      expect(result.calls.some((path) => path.endsWith('/review'))).toBe(false);
    expect(result.commands).toEqual([]);
    expect(result.auth).toEqual([]);
    expect(result.violations).toEqual([]);
  },
);

test('a late linked discussion leaves the focused draft alone', async () => {
  let release!: () => void;
  const holdAnswer = new Promise<void>((resolve) => {
    release = resolve;
  });
  const result = mount({
    discussion: await linkTarget(),
    holdAnswer,
    review: () => ok({ reference, threads: [opening] }),
  });
  await waitFor(() =>
    expect(result.calls.some((path) => path.endsWith('/published'))).toBe(true),
  );
  const prompt = field();
  prompt.focus();
  fireEvent.change(prompt, { target: { value: 'Keep this draft' } });
  release();
  await screen.findByRole('article', { name: 'Thread 1 · open' });
  expect(document.activeElement).toBe(prompt);
  expect(prompt).toHaveProperty('value', 'Keep this draft');
  expect(result.commands).toEqual([]);
});

test('a newly refused review clears the discussion and leaves the clipboard untouched', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  let access = true;
  const result = mount({
    review: () =>
      access
        ? ok({ reference, threads: [opening] })
        : Response.json({ success: false, error: 'Denied' }, { status: 403 }),
  });
  await openReview();
  access = false;
  fireEvent.click(await button('Copy link to thread 1'));
  await screen.findByText('This discussion is unavailable.');
  expect(screen.queryByText(fromTeammate.body)).toBeNull();
  expect(writeText).not.toHaveBeenCalled();
  expect(result.commands).toEqual([]);
});

test('retrying comments clears the failed copy warning without replaying a copy', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  let available = true;
  const result = mount({
    review: () =>
      available
        ? ok({ reference, threads: [opening] })
        : Response.json({ success: false, error: 'Offline' }, { status: 503 }),
  });
  await openReview();
  available = false;
  fireEvent.click(await button('Copy link to thread 1'));
  await screen.findByText('This discussion is unavailable.');
  expect(screen.queryByText(fromTeammate.body)).toBeNull();
  available = true;
  fireEvent.click(await button('Retry comments'));
  await screen.findByText(fromTeammate.body);
  expect(screen.queryByText('This discussion is unavailable.')).toBeNull();
  expect(writeText).not.toHaveBeenCalled();
  expect(result.commands).toEqual([]);
});

test('clipboard refusal exposes only the member link for manual copying', async () => {
  vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
  const result = mount({ review: () => ok({ reference, threads: [opening] }) });
  await openReview();
  const copy = await button('Copy link to thread 1');
  copy.focus();
  fireEvent.click(copy);
  const input = await screen.findByRole('textbox', {
    name: 'Copy link manually',
  });
  expect(input).toHaveProperty('readOnly', true);
  expect(input).toHaveProperty(
    'value',
    await discussionLink(shared, reference, reviewId),
  );
  expect(document.activeElement).toBe(copy);
  expect(result.commands).toEqual([]);
});

test('a changed account cannot copy a visible thread', async () => {
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  const result = mount({ review: () => ok({ reference, threads: [opening] }) });
  await openReview();
  result.switchAccount();
  fireEvent.click(await button('Copy link to thread 1'));
  await screen.findByText('Agent requests are unavailable.');
  expect(writeText).not.toHaveBeenCalled();
  expect(screen.queryByRole('article')).toBeNull();
});

test('review waits for the exact answer and a disabled preview leaves discussion and refinement usable', async () => {
  let release!: () => void;
  const holdAnswer = new Promise<void>((resolve) => {
    release = resolve;
  });
  const result = mount({ holdAnswer });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  await waitFor(() =>
    expect(result.calls.some((path) => path.endsWith('/published'))).toBe(true),
  );
  expect(result.calls.some((path) => path.endsWith('/review'))).toBe(false);
  release();
  await button('Refine');
  await waitFor(() =>
    expect(
      result.calls.filter((path) => path.endsWith('/review')),
    ).toHaveLength(1),
  );
  await waitFor(() => expect(result.client.isFetching()).toBe(0));
  expect(
    screen.queryByRole('button', { name: /Comments|Retry comments/ }),
  ).toBeNull();
  fireEvent.click(await button('Reply'));
  await screen.findByRole('textbox', { name: 'Reply to this Task' });
  expect(result.violations).toEqual([]);
});

test('the signed-in guest can reply, resolve with a reason and reopen a plain-text thread without sending agent work', async () => {
  const events: unknown[] = [fromTeammate];
  const commands: Record<string, unknown>[] = [];
  let state = 'open';
  const result = mount({
    review: (path, input) => {
      if (input) {
        commands.push({ path, ...input });
        const { operationId: _, ...payload } = input;
        events.push({
          actorId: principalId,
          createdAt: '2026-12-01T12:00:00.000Z',
          ...payload,
        });
        state = payload.kind === 'resolved' ? 'resolved' : 'open';
      }
      const thread = { ...opening, state, events };
      return ok({ reference, ...(input ? { thread } : { threads: [thread] }) });
    },
  });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  const toggle = await button('Comments · 1');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  const article = await screen.findByRole('article', {
    name: 'Thread 1 · open',
  });
  expect(article.textContent).toContain(fromTeammate.body);
  expect(article.querySelector('img')).toBeNull();
  fireEvent.click(
    within(article).getByRole('button', { name: 'Reply to thread 1' }),
  );
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Reply to this thread' }),
    { target: { value: 'Yes' } },
  );
  fireEvent.click(await button('Post'));
  await screen.findByText('Yes');
  fireEvent.click(await button('Resolve'));
  expect(await button('Resolve')).toHaveProperty('disabled', true);
  fireEvent.change(screen.getByRole('textbox', { name: 'Resolution reason' }), {
    target: { value: 'Confirmed by Sam' },
  });
  fireEvent.click(await button('Resolve'));
  await screen.findByText('Confirmed by Sam');
  fireEvent.click(await button('Reopen'));
  fireEvent.click(await button('Reopen'));
  await screen.findByText(/reopened this thread/);
  const path = `/api/tasks/review/room/agent-results/session/published/review/${reviewId}`;
  expect(commands).toMatchObject([
    { path, kind: 'reply', body: 'Yes' },
    { path, kind: 'resolved', reason: 'Confirmed by Sam' },
    { path, kind: 'reopened' },
  ]);
  expect(new Set(commands.map((c) => c.operationId)).size).toBe(3);
  expect(result.auth).toEqual([]);
  expect(result.violations).toEqual([]);
  expect(result.commands).toEqual([]);
});

test('an explicit quote uses the selected occurrence in source, and a lost acknowledgement cannot replay', async () => {
  const writes: Record<string, unknown>[] = [];
  const result = mount({
    review: (_, input) => {
      if (input) {
        writes.push(input);
        throw new Error('Lost acknowledgement');
      }
      return ok({ reference, threads: [] });
    },
  });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  await button('Comments');
  fireEvent.click(await button('Plain text'));
  const source = screen
    .getByRole('region', { name: 'Published answer' })
    .querySelector('pre')!.firstChild!;
  const start = markdown.lastIndexOf('example.test');
  const end = start + 'example.test'.length;
  const range = document.createRange();
  range.setStart(source, start);
  range.setEnd(source, end);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  fireEvent(document, new Event('selectionchange'));
  fireEvent.click(await button('Quote'));
  expect(screen.getByRole('blockquote').textContent).toBe('example.test');
  const input = screen.getByRole('textbox', { name: 'Comment on this answer' });
  fireEvent.change(input, { target: { value: 'Is this public?' } });
  fireEvent.click(await button('Post'));
  await screen.findByText(/Update unconfirmed/);
  expect(input).toHaveProperty('value', 'Is this public?');
  expect(input).toHaveProperty('readOnly', true);
  expect(screen.queryByRole('button', { name: 'Post' })).toBeNull();
  fireEvent.click(await button('Comments'));
  fireEvent.click(await button('Comments'));
  await act(async () => {
    await result.client.refetchQueries({ queryKey: ['shared-answer-review'] });
  });
  expect(writes).toEqual([
    {
      operationId: expect.any(String),
      body: 'Is this public?',
      anchor: {
        kind: 'text-quote',
        start,
        end,
        exact: 'example.test',
        prefix: markdown.slice(start - 32, start),
        suffix: markdown.slice(end, end + 32),
      },
    },
  ]);
  expect(result.commands).toEqual([]);
  expect(result.violations).toEqual([]);
});

test('switching to a revision asks before discarding a draft and posts only to the revised answer', async () => {
  const writes: Record<string, unknown>[] = [];
  const result = mount({
    revision: true,
    review: (path, input) => {
      if (input) writes.push({ path, ...input });
      const changed = path.includes('/updated/');
      return ok({
        reference: changed ? revised : reference,
        ...(input
          ? {
              thread: {
                ...opening,
                events: [
                  { ...fromTeammate, body: input.body, actorId: principalId },
                ],
              },
            }
          : { threads: changed ? [] : [opening] }),
      });
    },
  });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Comments · 1'));
  fireEvent.click(await button('Add comment'));
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Comment on this answer' }),
    { target: { value: 'Only for the original' } },
  );
  expect(screen.getByText('Original')).toBeTruthy();
  fireEvent.click(await button('Answer 2 · You'));
  fireEvent.click(await button('Discard'));
  fireEvent.click(await button('Comments'));
  expect(screen.getByText('Revision 1')).toBeTruthy();
  const field = screen.getByRole('textbox', { name: 'Comment on this answer' });
  expect(field).toHaveProperty('value', '');
  expect(screen.queryByText(fromTeammate.body)).toBeNull();
  fireEvent.change(field, { target: { value: 'Looks good' } });
  fireEvent.click(await button('Post'));
  await waitFor(() => expect(field).toHaveProperty('value', ''));
  expect(writes).toEqual([
    {
      path: '/api/tasks/review/room/agent-results/session/updated/review',
      operationId: expect.any(String),
      body: 'Looks good',
      anchor: { kind: 'whole' },
    },
  ]);
  expect(result.violations).toEqual([]);
});

test('an account change before posting removes comments and blocks the write', async () => {
  const post = vi.fn();
  const result = mount({
    review: (_, input) => {
      if (input) post(input);
      return ok({ reference, threads: [opening] });
    },
  });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Comments · 1'));
  fireEvent.click(await button('Add comment'));
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Comment on this answer' }),
    { target: { value: 'Just for this account' } },
  );
  result.switchAccount();
  fireEvent.click(await button('Post'));
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'Answer comments' }),
    ).toBeNull(),
  );
  expect(screen.queryByText(fromTeammate.body)).toBeNull();
  expect(post).not.toHaveBeenCalled();
});

const selectedBody = '  Keep 11:00, please.\nThanks!  ';
const discussion = {
  ...opening,
  events: [
    fromTeammate,
    {
      kind: 'resolved',
      actorId: principalId,
      createdAt: fromTeammate.createdAt,
      reason: 'Old reason',
    },
    {
      kind: 'reopened',
      actorId: principalId,
      createdAt: fromTeammate.createdAt,
    },
    {
      kind: 'reply',
      actorId: principalId,
      createdAt: fromTeammate.createdAt,
      body: selectedBody,
    },
  ],
};
async function openReview() {
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Comments · 1'));
}
async function chooseReply() {
  fireEvent.click(await button('Select feedback'));
  const check = await screen.findByRole('checkbox', { name: /Keep 11:00/ });
  expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  expect(await button('Preview')).toHaveProperty('disabled', true);
  fireEvent.click(check);
  fireEvent.click(await button('Preview'));
  const prompt = await screen.findByRole('textbox', {
    name: 'Instructions for agent',
  });
  fireEvent.change(prompt, { target: { value: 'Reconcile the timeline.' } });
  return prompt;
}

test('explicit preview sends only checked events to the original agent and keeps unrelated drafts through withdrawal', async () => {
  const result = mount({
    availableModels: ['other', modelId],
    review: () => ok({ reference, threads: [discussion] }),
  });
  await openReview();
  fireEvent.change(field(), { target: { value: 'Unrelated question' } });
  fireEvent.click(await button('Add comment'));
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Comment on this answer' }),
    { target: { value: 'Unposted draft' } },
  );
  const prompt = await chooseReply();
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain('editor · local-model');
  expect(dialog.textContent).toContain(
    `Selected review comments:\n1. ${JSON.stringify(selectedBody)}`,
  );
  expect(dialog.textContent).not.toContain(fromTeammate.body);
  expect(dialog.textContent).not.toContain('Old reason');
  fireEvent.keyDown(prompt, { key: 'Enter' });
  expect(result.commands).toEqual([]);
  const close = () =>
    screen.queryByRole('button', { name: 'Close comment selection' });
  expect(close()).toBeTruthy();
  fireEvent.click(await button('Send feedback'));
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(close()).toBeNull();
  fireEvent.click(await button('Withdraw'));
  await screen.findByText('Request withdrawn');
  expect(result.commands).toHaveLength(1);
  expect(result.commands[0]).toMatchObject({
    agentId,
    modelId,
    expectedActorId: principalId,
    prompt: 'Reconcile the timeline.',
    target: { kind: 'thread', thread },
    context: {
      results: [reference],
      brief: { documentRevision: 'v1', digest: brief.digest },
    },
    review: [{ threadId: reviewId, ordinal: 4, body: selectedBody }],
  });
  expect(JSON.stringify(result.commands)).not.toContain('Unposted draft');
  expect(field()).toHaveProperty('value', 'Unrelated question');
  expect(
    screen.getByRole('textbox', { name: 'Comment on this answer' }),
  ).toHaveProperty('value', 'Unposted draft');
  expect(result.violations).toEqual([]);
});

test.each([false, true])(
  'a declined feedback request keeps its own instructions and requires another preview (lost reply: %s)',
  async (loseAck) => {
    const result = mount({
      loseAck,
      refuseRetry: true,
      review: () => ok({ reference, threads: [discussion] }),
    });
    await openReview();
    fireEvent.change(field(), { target: { value: 'Unrelated question' } });
    await chooseReply();
    fireEvent.click(await button('Send feedback'));
    if (loseAck) {
      fireEvent.click(await button('Retry'));
      await waitFor(() => expect(result.commands).toHaveLength(2));
      expect(result.commands[1]).toEqual(result.commands[0]);
    }
    const dialog = await screen.findByRole('dialog', {
      name: 'Select feedback',
    });
    await waitFor(() => expect(result.client.isFetching()).toBe(0));
    expect(
      within(dialog).getByRole('checkbox', { name: /Keep 11:00/ }),
    ).toHaveProperty('checked', true);
    fireEvent.click(await button('Preview'));
    const prompt = await screen.findByRole('textbox', {
      name: 'Instructions for agent',
    });
    expect(prompt).toHaveProperty('value', 'Reconcile the timeline.');
    expect(screen.getByRole('dialog').textContent).toContain('Friday at 12');
    fireEvent.click(await button('Send feedback'));
    fireEvent.click(await button('Withdraw'));
    await screen.findByText('Request withdrawn');
    const updated = result.commands.at(-1);
    expect(updated?.operationId).not.toBe(result.commands[0]?.operationId);
    expect(updated).toMatchObject({
      target: { kind: 'thread', thread },
      context: { brief: { documentRevision: 'v2' }, results: [reference] },
      review: [{ threadId: reviewId, ordinal: 4, body: selectedBody }],
    });
    expect(field()).toHaveProperty('value', 'Unrelated question');
  },
);

test('an incompatible thread keeps the review instructions separate from the question', async () => {
  const result = mount({
    refuseRetry: true,
    refusal: 'thread',
    review: () => ok({ reference, threads: [discussion] }),
  });
  await openReview();
  fireEvent.change(field(), { target: { value: 'Separate question' } });
  await chooseReply();
  fireEvent.click(await button('Send feedback'));
  const dialog = screen.getByRole('dialog');
  await within(dialog).findByText('This answer can no longer be refined.');
  expect(
    within(dialog).getByRole('textbox', { name: 'Instructions for agent' }),
  ).toHaveProperty('value', 'Reconcile the timeline.');
  expect(
    within(dialog).queryByRole('button', { name: 'Send feedback' }),
  ).toBeNull();
  expect(result.commands).toHaveLength(1);
  expect(field()).toHaveProperty('value', 'Separate question');
});

test('an Agent edit invalidates the feedback preview without losing selected comments or instructions', async () => {
  const result = mount({
    review: () => ok({ reference, threads: [discussion] }),
  });
  await openReview();
  await chooseReply();
  result.editAgent();
  fireEvent.click(await button('Send feedback'));
  fireEvent.click(await button('Preview'));
  expect(result.commands).toEqual([]);
  expect(
    screen.getByRole('textbox', { name: 'Instructions for agent' }),
  ).toHaveProperty('value', 'Reconcile the timeline.');
  fireEvent.click(await button('Send feedback'));
  await button('Withdraw');
  expect(result.commands).toMatchObject([
    {
      expectedDefinitionFingerprint: `sha256:${'b'.repeat(64)}`,
      review: [{ threadId: reviewId, ordinal: 4, body: selectedBody }],
    },
  ]);
});

test('preview names the selected revision and omits the original answer', async () => {
  const result = mount({
    revision: true,
    review: (path) =>
      path.includes('/updated/')
        ? ok({ reference: revised, threads: [discussion] })
        : ok({ reference, threads: [] }),
  });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 2 · You'));
  fireEvent.click(await button('Comments · 1'));
  await chooseReply();
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByText('Task brief and selected answer'));
  const details = within(dialog).getByText('Updated answer').closest('details');
  expect(details?.open).toBe(true);
  const sources = within(dialog).getAllByRole('figure');
  expect(
    sources.map((figure) => [
      figure.querySelector('figcaption')?.textContent?.trim(),
      figure.querySelector('pre')?.textContent,
    ]),
  ).toEqual([
    ['Task brief', brief.text],
    ['Selected answer', 'Updated answer'],
  ]);
  expect(within(sources[0]!).getByText(brief.title)).toBeTruthy();
  expect(dialog.textContent).not.toContain(markdown);
  expect(result.commands).toEqual([]);
});

test.each(['resolved', 'edited'])(
  'a %s comment on the final read clears the preview and cannot dispatch stale text',
  async (mode) => {
    let thread = discussion;
    const result = mount({
      review: () => ok({ reference, threads: [thread] }),
    });
    await openReview();
    await chooseReply();
    thread =
      mode === 'resolved'
        ? {
            ...discussion,
            state: 'resolved',
            events: [...discussion.events, discussion.events[1]],
          }
        : {
            ...discussion,
            events: [
              ...discussion.events.slice(0, 3),
              { ...fromTeammate, kind: 'reply', body: 'Changed' },
            ],
          };
    fireEvent.click(await button('Send feedback'));
    await screen.findByText('Comments changed. Choose again.');
    expect(screen.queryByRole('button', { name: 'Send feedback' })).toBeNull();
    expect(await button('Preview')).toHaveProperty('disabled', true);
    expect(result.commands).toEqual([]);
  },
);

test('a published reply is attributed once, opens only the exact revision and never becomes a selectable comment', async () => {
  const linked = {
    ...opening,
    agentReplies: [
      { reference: revised, agentId, requesterId: principalId, ordinals: [1] },
    ],
  };
  const result = mount({
    revision: true,
    review: (path) =>
      path.includes('/updated/')
        ? ok({ reference: revised, threads: [] })
        : ok({ reference, threads: [linked] }),
  });
  await openReview();
  expect(screen.getByText(/Requested by you/)).toBeTruthy();
  fireEvent.click(await button('Select feedback'));
  const choices = await screen.findAllByRole('checkbox');
  expect(choices).toHaveLength(1);
  fireEvent.click(choices[0]);
  fireEvent.click(await button('Cancel'));
  fireEvent.click(await button('View answer 2'));
  await screen.findByText('Revision 1');
  await screen.findByText('Updated answer');
  expect(screen.queryByRole('button', { name: 'View answer 2' })).toBeNull();
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Comments · 1'));
  fireEvent.click(await button('Select feedback'));
  expect(await screen.findByRole('checkbox')).toHaveProperty('checked', false);
  expect(result.commands).toEqual([]);
});

function chooseAnswer(number: number) {
  const history = screen.getByRole('combobox', { name: 'Answer history' });
  const option = within(history).getByRole('option', {
    name: new RegExp(`^Answer ${number} ·`),
  }) as HTMLOptionElement;
  fireEvent.change(history, { target: { value: option.value } });
}

test('an arriving third answer keeps the selected discussion and asks before discarding a draft', async () => {
  const result = mount({
    revision: true,
    review: (path) =>
      path.includes('/latest/')
        ? ok({ reference: latest, threads: [] })
        : ok({ reference, threads: [opening] }),
  });
  await openReview();
  fireEvent.click(await button('Add comment'));
  const note = screen.getByRole('textbox', { name: 'Comment on this answer' });
  note.focus();
  fireEvent.change(note, { target: { value: 'For the original only' } });
  await result.publishLatest();
  const history = await screen.findByRole('combobox', {
    name: 'Answer history',
  });
  expect(document.activeElement).toBe(note);
  expect(screen.queryByRole('button', { name: /^Answer [0-9]/ })).toBeNull();
  expect(
    within(history)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual([
    'Choose an answer',
    'Answer 3 · Teammate · editor',
    'Answer 2 · You · editor',
    'Answer 1 · Teammate · editor',
  ]);
  const jump = await button('Latest answer · 3');
  jump.focus();
  fireEvent.click(jump);
  const dialog = await screen.findByRole('dialog', { name: 'Unsaved Changes' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(
    within(history).getByRole('option', { selected: true }).textContent,
  ).toContain('Answer 1');
  expect(note).toHaveProperty('value', 'For the original only');
  expect(result.calls.some((path) => path.endsWith('/latest'))).toBe(false);
  fireEvent.click(jump);
  fireEvent.click(await button('Discard'));
  await screen.findByText('Latest answer');
  expect(
    screen.queryByRole('button', { name: 'Latest answer · 3' }),
  ).toBeNull();
  fireEvent.click(await button('Comments'));
  expect(
    screen.getByRole('textbox', { name: 'Comment on this answer' }),
  ).toHaveProperty('value', '');
  expect(result.commands).toEqual([]);
  expect(result.violations).toEqual([]);
});

test('a delayed original never replaces the chosen revision or retargets a typed refinement', async () => {
  let release!: () => void;
  const holdAnswer = new Promise<void>((resolve) => {
    release = resolve;
  });
  const result = mount({ revision: true, latestPublished: true, holdAnswer });
  fireEvent.click(await button('Ask agent'));
  await screen.findByRole('combobox', { name: 'Answer history' });
  chooseAnswer(1);
  await waitFor(() =>
    expect(result.calls.some((path) => path.endsWith('/published'))).toBe(true),
  );
  chooseAnswer(2);
  await screen.findByText('Updated answer');
  await act(async () => {
    release();
    await holdAnswer;
  });
  fireEvent.click(await button('Refine'));
  fireEvent.change(field(), { target: { value: 'Keep this point' } });
  chooseAnswer(3);
  await screen.findByText('Latest answer');
  expect(screen.queryByText('Approved')).toBeNull();
  expect(field()).toHaveProperty('value', 'Keep this point');
  expect(await button('Send to agent')).toHaveProperty('disabled', true);
  expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(true);
  expect(result.commands).toEqual([]);
  chooseAnswer(2);
  await screen.findByText('Refining answer 2');
  fireEvent.click(await button('Send to agent'));
  await screen.findByText('Waiting to start');
  expect(result.commands).toHaveLength(1);
  expect(result.commands[0].context.results).toEqual([revised]);
  expect(result.violations).toEqual([]);
});

test('returning from a linked revision reopens and focuses its exact source thread after more answers arrive', async () => {
  const linked = {
    ...opening,
    agentReplies: [
      { reference: revised, agentId, requesterId: principalId, ordinals: [1] },
    ],
  };
  const earlier = {
    ...opening,
    threadId: '4a2ba923-fa96-4a99-a0f7-44d92d308467',
  };
  const result = mount({
    revision: true,
    review: (path) =>
      path.includes('/updated/')
        ? ok({ reference: revised, threads: [] })
        : ok({ reference, threads: [earlier, linked] }),
  });
  fireEvent.click(await button('Ask agent'));
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Comments · 2'));
  fireEvent.click(await button('View answer 2'));
  await screen.findByText('Updated answer');
  await result.publishLatest();
  const history = await screen.findByRole('combobox', {
    name: 'Answer history',
  });
  expect(
    within(history).getByRole('option', { selected: true }).textContent,
  ).toContain('Answer 2');
  fireEvent.click(await button('Back to comments on answer 1'));
  const returned = await screen.findByRole('article', {
    name: 'Thread 2 · open',
  });
  await waitFor(() => expect(document.activeElement).toBe(returned));
  expect(
    within(returned).getByRole('button', { name: 'View answer 2' }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Back to comments/ })).toBeNull();
  expect(result.violations).toEqual([]);
  expect(result.commands).toEqual([]);
});

test('turning off the last model keeps the selected discussion and ordinary reply, with no request controls', async () => {
  const review = vi.fn((_path: string, _input?: Record<string, unknown>) =>
    ok({ reference, threads: [opening] }),
  );
  const result = mount({ review, role: 'admin' });
  const reply = await screen.findByRole('textbox', {
    name: 'Reply to this Task',
  });
  fireEvent.change(reply, { target: { value: 'Discuss this with the team' } });
  await openReview();
  await screen.findByText(fromTeammate.body);
  await button('Select feedback');
  await button('Accept this answer');
  const before = result.calls.length;
  await result.turnOff();
  expect((await button('Past answers')).getAttribute('aria-pressed')).toBe(
    'true',
  );
  expect(screen.getByText(fromTeammate.body)).toBeTruthy();
  expect(screen.getByText('Read only')).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(
    screen.queryByRole('button', {
      name: /Ask agent|Accept this answer|Refine|Add comment|Reply to thread|Resolve|Select feedback|Send to agent/,
    }),
  ).toBeNull();
  expect(
    screen.queryByText('Task brief · Shared with contributors'),
  ).toBeNull();
  fireEvent.click(await button('Reply'));
  expect(
    await screen.findByDisplayValue('Discuss this with the team'),
  ).toBeTruthy();
  fireEvent.click(await button('Past answers'));
  await screen.findByText(fromTeammate.body);
  expect(
    result.calls
      .slice(before)
      .some((path) => path.endsWith('/agent-requests/shared')),
  ).toBe(false);
  expect(review.mock.calls.every(([, input]) => input === undefined)).toBe(
    true,
  );
  expect(result.commands).toEqual([]);
  expect(result.violations).toEqual([]);
});

test('a returning Contributor can follow an earlier feedback link and return from its revision after turn-off', async () => {
  const linked = {
    ...opening,
    agentReplies: [
      { reference: revised, agentId, requesterId: principalId, ordinals: [1] },
    ],
  };
  const review = vi.fn((path: string, _input?: Record<string, unknown>) =>
    path.includes('/updated/')
      ? ok({ reference: revised, threads: [] })
      : ok({ reference, threads: [linked] }),
  );
  const result = mount({
    historyOnly: true,
    revision: true,
    discussion: await linkTarget(),
    review,
  });
  await screen.findByText(fromTeammate.body);
  expect(
    screen
      .getByRole('button', { name: 'Past answers' })
      .getAttribute('aria-pressed'),
  ).toBe('true');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(
    screen.queryByRole('button', {
      name: /Refine|Reply to thread|Resolve|Add comment|Select feedback/,
    }),
  ).toBeNull();
  fireEvent.click(await button('View answer 2'));
  await screen.findByText('Updated answer');
  fireEvent.click(await button('Back to comments on answer 1'));
  const thread = await screen.findByRole('article', {
    name: 'Thread 1 · open',
  });
  await waitFor(() => expect(document.activeElement).toBe(thread));
  expect(within(thread).getByText(fromTeammate.body)).toBeTruthy();
  await result.downgrade();
  await screen.findByText('Commenter · Can reply');
  expect(screen.queryByRole('button', { name: 'Past answers' })).toBeNull();
  expect(screen.queryByText(fromTeammate.body)).toBeNull();
  expect(screen.queryByText('Approved', { selector: 'strong' })).toBeNull();
  expect(review.mock.calls.every(([, input]) => input === undefined)).toBe(
    true,
  );
  expect(
    result.calls.some((path) => path.endsWith('/agent-requests/shared')),
  ).toBe(false);
  expect(result.commands).toEqual([]);
  expect(result.auth).toEqual([]);
  expect(result.violations).toEqual([]);
});

test('past answers are lazy, tolerate a now-empty list and never load private requests', async () => {
  const result = mount({ historyOnly: true, empty: true });
  const open = await button('Past answers');
  expect(result.calls).toEqual([expect.stringMatching(/shared-capabilities$/)]);
  fireEvent.click(open);
  await screen.findByText('Nothing published yet');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(result.calls).toEqual([
    expect.stringMatching(/shared-capabilities$/),
    expect.stringMatching(/agent-results\/shared$/),
  ]);
  expect(result.commands).toEqual([]);
});

test('a changed account cannot open past answers on a previously admitted page', async () => {
  const result = mount({ historyOnly: true });
  const open = await button('Past answers');
  result.switchAccount();
  fireEvent.click(open);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Past answers' })).toBeNull(),
  );
  expect(result.calls).toEqual([expect.stringMatching(/shared-capabilities$/)]);
  expect(result.commands).toEqual([]);
});

test('a reply with a different exact digest has no publication shortcut', async () => {
  const linked = {
    ...opening,
    agentReplies: [
      {
        reference: { ...revised, proposalDigest: 'd'.repeat(64) },
        agentId,
        requesterId: principalId,
        ordinals: [1],
      },
    ],
  };
  mount({ revision: true, review: () => ok({ reference, threads: [linked] }) });
  await openReview();
  await button('Select feedback');
  expect(screen.queryByRole('button', { name: 'View answer 2' })).toBeNull();
});

test('a single oversized UTF-8 comment cannot enter the send preview', async () => {
  const oversized = {
    ...opening,
    events: [{ ...fromTeammate, body: '月'.repeat(3000) }],
  };
  const result = mount({
    review: () => ok({ reference, threads: [oversized] }),
  });
  await openReview();
  fireEvent.click(await button('Select feedback'));
  fireEvent.click(await screen.findByRole('checkbox'));
  await screen.findByText('Select fewer or shorter comments.');
  expect(await button('Preview')).toHaveProperty('disabled', true);
  expect(result.commands).toEqual([]);
});

test('existing discussion keeps one Add comment action until requested and restores focus on cancel', async () => {
  mount({ review: () => ok({ reference, threads: [discussion] }) });
  await openReview();
  expect(
    screen.queryByRole('textbox', { name: 'Comment on this answer' }),
  ).toBeNull();
  expect(field()).toBeTruthy();
  fireEvent.click(await button('Add comment'));
  const composer = await screen.findByRole('textbox', {
    name: 'Comment on this answer',
  });
  await waitFor(() => expect(document.activeElement).toBe(composer));
  fireEvent.click(await button('Cancel'));
  const add = await button('Add comment');
  await waitFor(() => expect(document.activeElement).toBe(add));
  expect(
    screen.queryByRole('textbox', { name: 'Comment on this answer' }),
  ).toBeNull();
});

test('typing scopes only to focused human edits, never agent prompts, answer comments or restored drafts', async () => {
  const onTyping = vi.fn();
  mount({ onTyping, review: () => ok({ reference, threads: [] }) });
  const reply = await screen.findByRole('textbox', {
    name: 'Reply to this Task',
  });
  fireEvent.change(reply, { target: { value: 'Not focused' } });
  expect(onTyping).not.toHaveBeenCalled();
  reply.focus();
  fireEvent.change(reply, { target: { value: 'Only human' } });
  fireEvent.change(reply, { target: { value: '' } });
  reply.blur();
  expect(onTyping.mock.calls).toEqual([[true], [false], [false]]);
  onTyping.mockClear();
  fireEvent.click(await button('Ask agent'));
  field().focus();
  fireEvent.change(field(), { target: { value: 'Agent only' } });
  fireEvent.click(await button('Answer 1 · Teammate'));
  fireEvent.click(await button('Comments'));
  const comment = screen.getByRole('textbox', {
    name: 'Comment on this answer',
  });
  comment.focus();
  fireEvent.change(comment, { target: { value: 'Comment only' } });
  fireEvent.click(await button('Reply'));
  expect(onTyping).not.toHaveBeenCalled();
  reply.focus();
  fireEvent.change(reply, { target: { value: 'Human note' } });
  fireEvent.click(await button('Send reply'));
  expect(onTyping.mock.calls).toEqual([[true], [false]]);
});
