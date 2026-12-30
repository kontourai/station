import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { LearningReviewSourceSelection } from '@kontourai/station-contracts/learning-review';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import type { ConversationMessage } from '@kontourai/station-shared/conversation-message';
import { afterEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { createProjectLearningReviewRoutes } from '../../routes/projects/learning-review-routes.js';
import { FeaturePreviewRegistry } from '../../services/feature-previews/feature-preview-registry.js';
import { FeedbackService } from '../../services/feedback/feedback-service.js';
import { createFeedbackRatingTarget } from '../../services/feedback/feedback-target.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { createTaskBriefSource } from '../../services/projects/task-brief-source.js';
import { createLogger } from '../../utils/logger.js';
import {
  composeLearningReviewRuntime,
  type LearningRuntimeOptions,
} from '../learning-review-runtime.js';

const temp = trackTempDirs();
const opened: EventStore[] = [];
afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});
const onWindows = process.platform === 'win32';
function fixture(platform?: NodeJS.Platform) {
  const home = temp('learning-runtime-');
  mkdirSync(join(home, 'security'), { mode: 0o700 });
  const eventStore = new EventStore(join(home, 'events.sqlite'));
  opened.push(eventStore);
  const registry = new FeaturePreviewRegistry(
    home,
    createLogger({ name: 'learning-test' }),
  );
  let projectId = 'project-one';
  let allowed = true;
  const task: TaskRecord = {
    id: 'task-source',
    projectId,
    title: 'Source task',
    description: '',
    priority: 'normal',
    status: 'done',
    createdBy: 'person:operator',
    createdAt: '2026-10-30T10:00:00.000Z',
    updatedAt: '2026-10-30T10:00:00.000Z',
  };
  const memory = eventStore.taskMemoryStore();
  const incarnation = { taskId: task.id, taskCreatedAt: task.createdAt };
  expect(
    memory.writeRecord({
      ...incarnation,
      projectId,
      author: { kind: 'person', principalId: 'person:operator' },
      write: {
        kind: 'decision',
        key: 'bounded-context',
        text: 'Retain evidence after a context reset.',
        importance: 'standing',
      },
    }).kind,
  ).toBe('recorded');
  const options: LearningRuntimeOptions = {
    home,
    authority: 'station:fixture',
    projects: () => [{ id: projectId, slug: 'demo' }],
    readTask: (id: string) => (id === task.id ? task : null),
    memory: () => memory,
    mayReadProject: () => allowed,
    mayReadTask: () => allowed,
    mayReadSession: () => allowed,
    contributions: () => [],
    captureRatingEvidence: () =>
      new FeedbackService(home).captureRatingEvidence(),
    messages: async () => [],
    projectForSession: () => undefined,
  };
  const runtime = composeLearningReviewRuntime(registry, options, platform);
  return {
    home,
    task,
    incarnation,
    memory,
    registry,
    runtime,
    options,
    revoke: () => {
      allowed = false;
    },
    replaceProject: () => {
      projectId = 'project-replacement';
    },
  };
}
const source: LearningReviewSourceSelection = {
  kind: 'task-standing',
  taskId: 'task-source',
  taskCreatedAt: '2026-10-30T10:00:00.000Z',
  recordKind: 'decision',
  key: 'bounded-context',
  version: 1,
};

test('lessons are not offered on a Station that runs on Windows, whatever was chosen before', async () => {
  const f = fixture('win32');
  expect(f.registry.list().map(({ id }) => id)).not.toContain(
    'learning-lifecycle-review',
  );
  expect(f.runtime.enabled()).toBe(false);
  expect(await f.runtime.forTask(f.task, 'person:operator')).toBeUndefined();
  expect(existsSync(join(f.home, 'security', 'knowledge-learning'))).toBe(
    false,
  );
  // A refusal points at the switch only where there is one.
  const refused = await createProjectLearningReviewRoutes({
    enabled: f.runtime.enabled,
    authorize: async () => undefined,
  }).request('/demo/learning/published/lessons');
  expect(refused.status).toBe(404);
  expect(JSON.stringify(await refused.json()).includes('settingsPath')).toBe(
    !onWindows,
  );
});

test('real owner activation contributes the exact revision after restart; retirement removes future contribution and retains receipts', async ({
  skip,
}) => {
  skip(onWindows, 'Station offers no lessons on Windows');
  const f = fixture();
  expect(await f.runtime.forTask(f.task, 'person:operator')).toBeUndefined();
  expect(existsSync(join(f.home, 'security', 'knowledge-learning'))).toBe(
    false,
  );
  await f.registry.setEnabled('learning-lifecycle-review', true);
  const access = f.runtime.forProject(
    'project-one',
    'person:operator',
    () => {},
    true,
  );
  const scope = { kind: 'project' as const, id: 'project-one' };
  const prepared = await access.service.prepare(scope, source);
  if (prepared.state !== 'available') throw new Error('Task source missing');
  const proposal = await access.service.propose(scope, {
    publishToProject: true,
    intentId: 'propose-one',
    learningId: 'learning-one',
    source,
    expectedSourceRef: prepared.ref,
    kind: 'guideline',
    title: 'Retain evidence',
    body: 'Attach immutable source references.',
    expectedEffect: 'Fewer lost receipts',
  });
  expect(proposal.detail.state).toBe('available');
  if (
    proposal.detail.state !== 'available' ||
    proposal.detail.projection.candidate.state !== 'available'
  )
    throw new Error('proposal missing');
  const reference =
    proposal.detail.projection.candidate.value.supportingRefs[0];
  expect(
    (await f.runtime.forTask(f.task, 'person:operator'))?.text,
  ).not.toContain('Attach immutable');
  if (!reference?.revision) throw new Error('Source revision missing');
  await access.service.apply(scope, 'learning-one', {
    intentId: 'evaluate-one',
    expectedRevision: 1,
    action: 'evaluate',
    status: 'supported',
    evidence: [{ ...reference, revision: reference.revision }],
  });
  await access.service.apply(scope, 'learning-one', {
    intentId: 'approve-one',
    expectedRevision: 2,
    action: 'approve',
    rationale: 'Source and expected effect reviewed.',
  });
  await expect(
    access.service.apply(scope, 'learning-one', {
      intentId: 'activate-without-audience',
      expectedRevision: 3,
      action: 'activate',
    }),
  ).rejects.toMatchObject({ code: 'conflict' });
  await access.service.apply(scope, 'learning-one', {
    publishToProject: true,
    intentId: 'activate-one',
    expectedRevision: 3,
    action: 'activate',
  });
  const restarted = composeLearningReviewRuntime(
    new FeaturePreviewRegistry(
      f.home,
      createLogger({ name: 'learning-restart' }),
    ),
    f.options,
  );
  const operator = restarted.forProject(
    scope.id,
    'person:operator',
    () => {},
    true,
  );
  expect(
    await operator.service.get(
      scope,
      'learning-one',
      undefined,
      'operator-review',
    ),
  ).toHaveProperty(
    'projection.decision.value.rationale',
    'Source and expected effect reviewed.',
  );
  const laterTask = {
    ...f.task,
    id: 'another-task',
    status: 'in_progress' as const,
  };
  const readTask = f.options.readTask;
  f.options.readTask = (id) => (id === laterTask.id ? laterTask : readTask(id));
  const contributed = (await restarted.forTask(laterTask, 'person:operator'))
    ?.text;
  expect(contributed).toContain('Attach immutable source references.');
  expect(contributed).toMatch(/learning learning-one, revision [a-f0-9]{64}/);
  expect(contributed).not.toContain(prepared.body);
  expect(contributed).not.toContain('Source and expected effect reviewed.');
  expect((await restarted.forTask(laterTask, 'person:member'))?.text).toContain(
    'Attach immutable',
  );
  const app = createProjectLearningReviewRoutes({
    enabled: restarted.enabled,
    authorize: async (_request, slug, action) => {
      if (slug !== 'demo' || action !== 'published') return undefined;
      const reader = restarted.forProject(
        scope.id,
        'person:member',
        () => {},
        false,
        undefined,
        true,
      );
      return {
        scope,
        ...reader,
        isCurrent: () => {
          reader.assertCurrent();
          return true;
        },
      };
    },
  });
  const briefs = createTaskBriefSource({
    learningContext: restarted.forTask,
    readTask: f.options.readTask,
    memory: f.memory,
    readDocument: async () => ({
      kind: 'available',
      revision: '1',
      text: 'Why was this decision made?',
    }),
    listTaskSessions: () => [],
    readBinding: () => ({
      projectId: laterTask.projectId,
      taskId: laterTask.id,
    }),
    ownerOf: () => 'person:member',
    workItemObserver: {
      observeWorkItem: async () => {
        throw new Error('No linked item');
      },
    },
  });
  const dispatch = () =>
    briefs.forDispatch(laterTask, 'fresh-session', 'person:member');
  const { brief } = await dispatch();
  expect(brief.text).toContain('Attach immutable source references.');
  expect(brief.text).not.toContain(prepared.body);
  expect(brief.text).not.toContain('Source and expected effect reviewed.');
  const checkPlacement = () =>
    briefs.assertMandatoryContextCurrent(
      'fresh-session',
      brief.mandatoryContextDigest,
    );
  await checkPlacement();
  const ref = brief.learningContributions[0];
  if (!ref) throw new Error('Later Task has no citation');
  expect(brief.text).toContain(
    `> Source: station:fixture, learning learning-one, revision ${ref.revision}`,
  );
  const open = (revision = ref.revision, projectId = scope.id) =>
    app.request(
      `/demo/learning/published/lessons?id=learning-one&revision=${revision}`,
      {
        headers: { 'x-station-learning-project-id': projectId },
      },
    );
  const denied = await app.request('/demo/learning/learning-one', {
    headers: { 'x-station-learning-project-id': scope.id },
  });
  expect(denied.status).toBe(403);
  expect(await denied.text()).not.toContain(
    'Source and expected effect reviewed.',
  );
  const response = await open();
  expect(response.headers.get('cache-control')).toBe('no-store');
  const data = await response.json();
  expect(data).toEqual({
    success: true,
    data: {
      projectId: scope.id,
      lessons: [{ title: 'Retain evidence', ref }],
      selected: {
        title: 'Retain evidence',
        ref,
        body: 'Attach immutable source references.',
        curator: 'person:operator',
        author: 'person:operator',
        publishedAt: expect.any(String),
        source: {
          taskId: source.taskId,
          version: 1,
          revision: prepared.ref.revision,
          recordKind: 'decision',
        },
        replaces: [],
      },
    },
  });
  expect(await (await open('a'.repeat(64))).json()).not.toHaveProperty(
    'data.selected',
  );
  expect((await open(ref.revision, 'another-project')).status).toBe(409);
  const queued = await open();
  f.options.mayReadTask = (id) => id !== source.taskId;
  await expect(queued.text()).rejects.toThrow(/authorization ended/);
  await expect(checkPlacement()).rejects.toMatchObject({
    name: 'TaskContextAdmissionError',
  });
  expect((await dispatch()).brief.text).not.toContain('Attach immutable');
  expect(await (await open()).json()).toEqual({
    success: true,
    data: { projectId: scope.id, lessons: [] },
  });
  const withheld = await restarted.forTask(laterTask, 'person:member');
  expect(withheld?.contributions).toEqual([]);
  expect(withheld?.text).not.toContain('Attach immutable');
  expect(withheld?.text).not.toContain('learning-one');
  f.options.mayReadTask = () => true;
  const pending = await open();
  await access.service.apply(scope, 'learning-one', {
    intentId: 'retire-one',
    expectedRevision: 4,
    action: 'retire',
    reason: 'Replaced by an improved practice.',
  });
  expect(
    (await restarted.forTask(laterTask, 'person:operator'))?.text,
  ).not.toContain('Attach immutable');
  await expect(pending.text()).rejects.toThrow(/authorization ended/);
  await expect(checkPlacement()).rejects.toMatchObject({
    name: 'TaskContextAdmissionError',
  });
  expect((await dispatch()).brief.learningContributions).toEqual([]);
  expect(await (await open()).json()).toEqual({
    success: true,
    data: { projectId: scope.id, lessons: [] },
  });
  const retained = await access.service.get(scope, 'learning-one');
  expect(retained.state).toBe('available');
  if (retained.state !== 'available')
    throw new Error('retained history missing');
  expect(retained.active).toBe(false);
  expect(retained.receipts.map((receipt) => receipt.action)).toEqual([
    'propose',
    'evaluate',
    'approve',
    'activate',
    'retire',
  ]);
});

test('stale canonical source versions, revoked access and replacement Project identity cannot expose or promote guidance', async ({
  skip,
}) => {
  skip(onWindows, 'Station offers no lessons on Windows');
  const f = fixture();
  await f.registry.setEnabled('learning-lifecycle-review', true);
  const access = f.runtime.forProject(
    'project-one',
    'person:operator',
    () => {},
    false,
  );
  const scope = { kind: 'project' as const, id: 'project-one' };
  const prepared = await access.service.prepare(scope, source);
  if (prepared.state !== 'available') throw new Error('Task source missing');
  await access.service.propose(scope, {
    intentId: 'propose-one',
    learningId: 'learning-one',
    source,
    expectedSourceRef: prepared.ref,
    kind: 'guideline',
    title: 'Retain evidence',
    body: 'Protected guidance',
    expectedEffect: 'Fewer losses',
  });
  expect(
    f.memory.writeRecord({
      ...f.incarnation,
      projectId: 'project-one',
      author: { kind: 'person', principalId: 'person:operator' },
      write: {
        kind: 'decision',
        key: 'bounded-context',
        text: 'New standing source',
        importance: 'standing',
      },
    }).kind,
  ).toBe('recorded');
  const next = f.runtime.forProject(
    'project-one',
    'person:operator',
    () => {},
    true,
  );
  const staleDraft = {
    intentId: 'late-proposal',
    learningId: 'late-learning',
    source,
    expectedSourceRef: prepared.ref,
    kind: 'guideline' as const,
    title: 'Old draft',
    body: 'Old guidance',
    expectedEffect: 'Keep evidence',
  };
  await expect(next.service.propose(scope, staleDraft)).rejects.toMatchObject({
    code: 'restricted',
  });
  await expect(
    next.service.propose(scope, {
      ...staleDraft,
      source: { ...source, version: 2 },
    }),
  ).rejects.toMatchObject({ code: 'stale' });
  expect(await next.service.get(scope, 'late-learning')).toEqual({
    state: 'not-captured',
  });
  expect(await access.service.get(scope, 'learning-one')).toEqual({
    state: 'restricted',
  });
  await expect(
    access.service.apply(scope, 'learning-one', {
      intentId: 'approve-one',
      expectedRevision: 1,
      action: 'approve',
      rationale: 'Not authorized.',
    }),
  ).rejects.toMatchObject({ code: 'restricted' });
  f.revoke();
  await expect(
    f.runtime.forTask(f.task, 'person:operator'),
  ).rejects.toMatchObject({ code: 'restricted' });
  f.replaceProject();
  expect(() => access.assertCurrent()).toThrow();
});

test('rated source uses the verified execution/content target across position changes and refuses stale prepared feedback', async ({
  skip,
}) => {
  skip(onWindows, 'Station offers no lessons on Windows');
  const f = fixture();
  const feedback = new FeedbackService(f.home);
  const response: ConversationMessage = {
    id: 'positional-row',
    role: 'assistant',
    parts: [{ type: 'text', text: 'The actual rated response' }],
    metadata: { sessionId: 'rated-session', turnId: 'rated-turn' },
  };
  let messages: ConversationMessage[] = [response];
  f.options.captureRatingEvidence = () => feedback.captureRatingEvidence();
  f.options.messages = async () => messages;
  f.options.projectForSession = (sessionId) =>
    sessionId === 'rated-session' ? 'project-one' : undefined;
  await f.registry.setEnabled('learning-lifecycle-review', true);
  const access = () =>
    f.runtime.forProject('project-one', 'person:operator', () => {}, true);
  const scope = { kind: 'project' as const, id: 'project-one' };
  const ratingInput = {
    agentSlug: 'station',
    conversationId: 'rated-conversation',
    messageIndex: 0,
    messagePreview: 'Not target authority',
    rating: 'thumbs_down' as const,
    reason: 'Keep the evidence',
  };
  const legacy = feedback.rateMessage(ratingInput);
  const selection: LearningReviewSourceSelection = {
    kind: 'rated-feedback',
    conversationId: ratingInput.conversationId,
    turnId: 'rated-turn',
    ratingId: legacy.id,
  };
  expect(await access().service.prepare(scope, selection)).toEqual({
    state: 'restricted',
  });
  const target = createFeedbackRatingTarget(
    ratingInput.conversationId,
    response,
  );
  if (!target) throw new Error('Canonical fixture target missing');
  feedback.rateMessage(ratingInput, target);
  const prepared = await access().service.prepare(scope, selection);
  expect(prepared.state).toBe('available');
  if (prepared.state !== 'available')
    throw new Error('Prepared rated source missing');
  messages = [
    {
      ...response,
      id: 'unrelated-new-row',
      metadata: { sessionId: 'other-session', turnId: 'other-turn' },
    },
    { ...response, id: 'changed-positional-id' },
  ];
  await expect(
    access().service.propose(scope, {
      intentId: 'publish-private',
      learningId: 'private',
      source: selection,
      expectedSourceRef: prepared.ref,
      kind: 'guideline',
      title: 'Private',
      body: 'Private response',
      expectedEffect: 'Never share',
      publishToProject: true,
    }),
  ).rejects.toMatchObject({ code: 'invalid' });
  const moved = await access().service.prepare(scope, selection);
  expect(moved.state).toBe('available');
  if (moved.state !== 'available')
    throw new Error('Verified source lost after row movement');
  expect(moved.ref).toEqual(prepared.ref);
  feedback.rateMessage(
    { ...ratingInput, reason: 'A newer explicit assessment' },
    target,
  );
  await expect(
    access().service.propose(scope, {
      intentId: 'rated-proposal',
      learningId: 'rated-learning',
      source: selection,
      expectedSourceRef: prepared.ref,
      kind: 'guideline',
      title: 'Retain sources',
      body: 'Edited after review',
      expectedEffect: 'Fewer lost sources',
    }),
  ).rejects.toMatchObject({ code: 'stale' });
  expect((await access().owner.list(scope)).records).toEqual([]);
  feedback.rateMessage(ratingInput);
  expect(await access().service.prepare(scope, selection)).toEqual({
    state: 'restricted',
  });
});

test('turning the preview off withholds active guidance from new Tasks and refuses a change already admitted; turning it on again restores the unchanged lesson', async ({
  skip,
}) => {
  skip(onWindows, 'Station offers no lessons on Windows');
  const f = fixture();
  await f.registry.setEnabled('learning-lifecycle-review', true);
  let refreshes = 0;
  let turnOffAt = 0;
  const access = f.runtime.forProject(
    'project-one',
    'person:operator',
    () => {},
    true,
    async () => {
      refreshes++;
      if (refreshes === turnOffAt)
        await f.registry.setEnabled('learning-lifecycle-review', false);
    },
  );
  const scope = { kind: 'project' as const, id: 'project-one' };
  const prepared = await access.service.prepare(scope, source);
  if (prepared.state !== 'available') throw new Error('Task source missing');
  const proposal = await access.service.propose(scope, {
    publishToProject: true,
    intentId: 'propose-off',
    learningId: 'learning-off',
    source,
    expectedSourceRef: prepared.ref,
    kind: 'guideline',
    title: 'Retain evidence',
    body: 'Attach immutable source references.',
    expectedEffect: 'Fewer lost receipts',
  });
  if (
    proposal.detail.state !== 'available' ||
    proposal.detail.projection.candidate.state !== 'available'
  )
    throw new Error('proposal missing');
  const reference =
    proposal.detail.projection.candidate.value.supportingRefs[0];
  if (!reference?.revision) throw new Error('Source revision missing');
  await access.service.apply(scope, 'learning-off', {
    intentId: 'evaluate-off',
    expectedRevision: 1,
    action: 'evaluate',
    status: 'supported',
    evidence: [{ ...reference, revision: reference.revision }],
  });
  await access.service.apply(scope, 'learning-off', {
    intentId: 'approve-off',
    expectedRevision: 2,
    action: 'approve',
    rationale: 'Source and expected effect reviewed.',
  });
  await access.service.apply(scope, 'learning-off', {
    publishToProject: true,
    intentId: 'activate-off',
    expectedRevision: 3,
    action: 'activate',
  });
  const laterTask = {
    ...f.task,
    id: 'later-task',
    status: 'in_progress' as const,
  };
  const readTask = f.options.readTask;
  f.options.readTask = (id) => (id === laterTask.id ? laterTask : readTask(id));
  expect(
    (await f.runtime.forTask(laterTask, 'person:operator'))?.text,
  ).toContain('Attach immutable source references.');

  // A retirement admitted while on: the preview turns off before it commits.
  turnOffAt = refreshes + 2;
  await expect(
    access.service.apply(scope, 'learning-off', {
      intentId: 'retire-off',
      expectedRevision: 4,
      action: 'retire',
      reason: 'Turned off mid-change.',
    }),
  ).rejects.toMatchObject({ code: 'restricted' });
  expect(refreshes).toBeGreaterThanOrEqual(turnOffAt);
  expect(f.runtime.enabled()).toBe(false);
  expect(await f.runtime.forTask(laterTask, 'person:operator')).toBeUndefined();
  const app = createProjectLearningReviewRoutes({
    enabled: f.runtime.enabled,
    authorize: async () => {
      throw new Error('authorize must not run while the preview is off');
    },
  });
  const off = await app.request('/demo/learning/published/lessons');
  expect(off.status).toBe(404);
  expect(await off.json()).toMatchObject({
    code: 'feature_preview_disabled',
    previewId: 'learning-lifecycle-review',
  });

  await f.registry.setEnabled('learning-lifecycle-review', true);
  expect(
    (await f.runtime.forTask(laterTask, 'person:operator'))?.text,
  ).toContain('Attach immutable source references.');
  const retained = await access.service.get(scope, 'learning-off');
  if (retained.state !== 'available') throw new Error('lesson missing');
  expect(retained.active).toBe(true);
  expect(retained.receipts.map((receipt) => receipt.action)).toEqual([
    'propose',
    'evaluate',
    'approve',
    'activate',
  ]);
});
