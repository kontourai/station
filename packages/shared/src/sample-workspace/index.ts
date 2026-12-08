import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import type { ProviderSession } from '@kontourai/station-contracts/provider';
import {
  type IndependentReviewReceipt,
  REVIEW_EVIDENCE_SCHEMA_VERSION,
  type ReviewExecutionRecord,
} from '@kontourai/station-contracts/review-evidence';
import type {
  FlowGateVerdictEvent,
  PlanUpdatedEvent,
  RequestOpenedEvent,
} from '@kontourai/station-contracts/runtime-events';
import type { SchedulerSchedule } from '@kontourai/station-contracts/scheduler';
import type { SessionLifecycleState } from '@kontourai/station-contracts/session-lifecycle';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { MS_PER_DAY, MS_PER_MINUTE } from '@kontourai/station-contracts/time';
import type {
  ConversationMessage,
  MessagePart,
} from '../conversation-message.js';

function sample<T extends object>(value: T) {
  return { ...value, isSample: true as const, sampleLabel: 'Sample' as const };
}

type Sampled<T extends object> = ReturnType<typeof sample<T>>;
type SampleMessage = Sampled<ConversationMessage & { createdAt: string }>;
type SampleSession = ProviderSession & {
  title: string;
  projectId: string;
  taskId: string;
  agent: Sampled<{ name: string; slug: string }>;
  lifecycleState: SessionLifecycleState;
  transcript: SampleMessage[];
};

const sampleSessionStatuses = {
  completed: 'closed',
  needs_input: 'ready',
  blocked: 'ready',
  running: 'running',
} satisfies Partial<Record<SessionLifecycleState, ProviderSession['status']>>;

/** Fictional read data. Render the sample label on records and gate receipts. */
export function createSampleWorkspaceSeed(now = new Date()) {
  const anchor = now.getTime();
  const day = MS_PER_DAY / MS_PER_MINUTE;
  const ago = (minutes: number) =>
    new Date(anchor - minutes * MS_PER_MINUTE).toISOString();
  const person = sample({
    actorId: 'sample-ida-thimble',
    displayName: 'Ida Thimble',
  });
  const writer = sample({ slug: 'sample-aster-finch', name: 'Aster Finch' });
  const checker = sample({ slug: 'sample-pip-thimble', name: 'Pip Thimble' });

  const projectIds = {
    research: 'sample-weekly-research',
    index: 'sample-mosslight-index',
    observatory: 'sample-thimblefen',
  };

  const digest = sample({
    id: 'sample-digest',
    projectId: projectIds.research,
    title: 'Prepare my weekly research digest',
    description: 'Summarize the latest visitor notes and ask before sharing.',
    status: 'in_progress',
    priority: 'normal',
    createdBy: person.actorId,
    createdAt: ago(6 * day),
    updatedAt: ago(1200),
    sessionId: 'sample-draft-digest',
  } satisfies TaskRecord);
  const catalog = sample({
    id: 'sample-catalog',
    projectId: projectIds.index,
    title: 'Index the seed collection',
    description:
      'Make archived seed packets searchable by their original shelf label.',
    status: 'blocked',
    priority: 'high',
    createdBy: person.actorId,
    createdAt: ago(5 * day),
    updatedAt: ago(240),
    sessionId: 'sample-catalog-check',
  } satisfies TaskRecord);
  const map = sample({
    id: 'sample-trail-map',
    projectId: projectIds.observatory,
    title: 'Map the lantern trail',
    description:
      'Trace the lantern trail and check the north crossing with a second agent.',
    status: 'in_progress',
    priority: 'normal',
    createdBy: person.actorId,
    createdAt: ago(2 * day),
    updatedAt: ago(12),
    sessionId: 'sample-map-draft',
  } satisfies TaskRecord);

  function session(
    task: TaskRecord,
    threadId: string,
    title: string,
    agent: SampleSession['agent'],
    lifecycleState: keyof typeof sampleSessionStatuses,
    start: number,
    end: number,
    prompt: string,
    reply: MessagePart[],
  ) {
    const createdAt = ago(start);
    const updatedAt = ago(end);
    return sample({
      threadId,
      title,
      agent,
      projectId: task.projectId,
      taskId: task.id,
      provider: 'station-agent',
      status: sampleSessionStatuses[lifecycleState],
      lifecycleState,
      createdAt,
      updatedAt,
      transcript: [
        sample({
          id: `${threadId}-prompt`,
          role: 'user',
          createdAt,
          parts: [sample({ type: 'text', text: prompt })],
        }),
        sample({
          id: `${threadId}-reply`,
          role: 'assistant',
          createdAt: updatedAt,
          parts: reply.map(sample),
        }),
      ],
    } satisfies SampleSession);
  }

  const findings = [
    'Move the lantern workshop to the west alcove.',
    'Put large-print trail maps by both doors.',
    'Offer a quieter visit before the bell demonstration.',
  ];
  const draftPath = 'drafts/digest.md';
  const digestSources = [
    ['notes/monday.md', 'The workshop queue backed up near the east stairs.'],
    ['notes/wednesday.md', 'Visitors asked for large-print maps at the doors.'],
    ['notes/friday.md', 'Two groups asked to visit before the bells rang.'],
    [draftPath, findings.join('\n')],
  ];
  const notes = session(
    digest,
    'sample-digest-notes',
    'Collect visitor notes',
    writer,
    'completed',
    4440,
    4350,
    'Which notes should the next digest cover?',
    [
      {
        type: 'text',
        text: 'I collected the Monday, Wednesday and Friday visitor notes for the next draft.',
      },
    ],
  );
  const draft = session(
    digest,
    digest.sessionId,
    digest.title,
    writer,
    'needs_input',
    1330,
    1200,
    'Review this week’s research notes and prepare a short digest. Let me review it before sharing.',
    [
      {
        type: 'text',
        text: `I checked the notes and drafted a digest with ${findings.length} findings.`,
      },
      ...digestSources.map(([path, result], index) => ({
        type: 'tool-invocation',
        toolCallId: `sample-digest-read-${index + 1}`,
        toolName: 'Read',
        args: { file_path: path },
        state: 'result',
        result,
      })),
      {
        type: 'text',
        text: `### This week’s findings\n${findings.map((finding) => `- ${finding}`).join('\n')}\n\nI’ll wait for your approval before sharing.`,
      },
    ],
  );
  const catalogCheck = session(
    catalog,
    catalog.sessionId,
    'Check catalog coverage',
    writer,
    'blocked',
    360,
    240,
    'Check whether the new index finds packets from every shelf.',
    [
      {
        type: 'text',
        text: 'The index reads all rows, but it drops the east shelf’s handwritten labels. I’ll restore those labels before asking for another check.',
      },
    ],
  );
  const mapDraft = session(
    map,
    map.sessionId,
    'Trace the lantern trail',
    writer,
    'running',
    85,
    12,
    'Draft the lantern trail map. Ask Pip to check where the north crossing belongs.',
    [
      {
        type: 'text',
        text: 'Pip found the crossing by the stone arch. I’m adding it to the map.',
      },
    ],
  );
  const crossing = session(
    map,
    'sample-crossing-survey',
    'Survey the north crossing',
    checker,
    'completed',
    63,
    42,
    'Check which marker is closest to the north crossing.',
    [
      {
        type: 'text',
        text: 'The north crossing is beside the stone arch. The green marker is farther down the ridge.',
      },
    ],
  );

  const tasks = [digest, catalog, map];
  const sessions = [notes, draft, catalogCheck, mapDraft, crossing];
  const work = [...tasks, ...sessions];

  function project(slug: string, name: string, description: string) {
    const createdAt = ago(14 * day);
    const updatedAt = work.reduce(
      (latest, record) =>
        record.projectId === slug && record.updatedAt > latest
          ? record.updatedAt
          : latest,
      createdAt,
    );
    return sample({
      id: slug,
      slug,
      name,
      description,
      createdAt,
      updatedAt,
    } satisfies ProjectConfig);
  }

  const research = project(
    projectIds.research,
    'Getting started',
    'Research notes from the fictional Mossglass Museum.',
  );
  const index = project(
    projectIds.index,
    'Mosslight Index',
    'An index of the museum’s seed collection.',
  );
  const observatory = project(
    projectIds.observatory,
    'Thimblefen Observatory',
    'A field guide to the valley’s lantern trails.',
  );

  function event(session: SampleSession, eventId: string, minutesAgo: number) {
    return {
      eventId,
      provider: session.provider,
      threadId: session.threadId,
      createdAt: ago(minutesAgo),
    };
  }

  const approval = sample({
    ...event(draft, 'sample-digest-approval-opened', 1200),
    method: 'request.opened',
    requestId: 'sample-digest-approval',
    requestType: 'approval',
    title: 'Review the draft',
    description:
      'Decide whether to share the Mossglass Museum’s weekly digest.',
    outcome: 'pending',
    artifactPath: draftPath,
    findingCount: findings.length,
  } satisfies RequestOpenedEvent & {
    outcome: 'pending';
    artifactPath: string;
    findingCount: number;
  });
  const schedule = sample({
    id: 'sample-digest-schedule',
    projectId: projectIds.research,
    taskId: digest.id,
    title: 'Weekly digest',
    description: 'Prepare a digest from the latest research notes.',
    timingLabel: 'Every Monday · 9:00 AM',
    schedule: { kind: 'cron', expr: '0 9 * * 1' } satisfies SchedulerSchedule,
    enabled: false,
  });

  const passed = sample({
    ...event(catalogCheck, 'sample-catalog-format-checked', 300),
    method: 'flow.gate-verdict',
    runId: 'sample-catalog-run',
    gateId: 'index-format',
    verdict: 'pass',
    summary: 'All 24 catalog rows matched the index schema.',
  } satisfies FlowGateVerdictEvent);
  const blocked = sample({
    ...event(catalogCheck, 'sample-catalog-routed-back', 240),
    method: 'flow.gate-verdict',
    runId: passed.runId,
    gateId: 'shelf-coverage',
    verdict: 'route-back',
    summary: 'East shelf packets were missing from search results.',
    routeBackTo: 'restore-shelf-labels',
    nextAction:
      'Restore the east shelf labels and rerun the shelf search check.',
    attempt: 1,
    maxAttempts: 3,
  } satisfies FlowGateVerdictEvent);

  const review = sample({
    schemaVersion: REVIEW_EVIDENCE_SCHEMA_VERSION,
    receiptId: 'sample-catalog-review-receipt',
    requestId: 'sample-catalog-review-request',
    mode: 'initial',
    target: {
      kind: 'git-range',
      projectSlug: projectIds.index,
      repositoryId: 'sample-mosslight-catalog',
      baseRevision: 'sample-index-base',
      headRevision: 'sample-index-search',
      baseSha: '1'.repeat(40),
      headSha: '2'.repeat(40),
      diffSha256: '3'.repeat(64),
    },
    requestedBy: person,
    implementer: sample({ actorId: writer.slug, displayName: writer.name }),
    startedAt: ago(290),
    completedAt: ago(250),
    executions: [
      sample({
        reviewerId: 'sample-schema-reviewer',
        executorAgentSlug: checker.slug,
        actor: sample({ actorId: checker.slug, displayName: checker.name }),
        lens: {
          id: 'sample-index-schema',
          instructions: 'Check that all source rows match the index schema.',
        },
        status: 'completed',
        startedAt: ago(290),
        completedAt: ago(270),
        findings: [],
        deltaAssessments: [],
      } satisfies ReviewExecutionRecord),
      sample({
        reviewerId: 'sample-search-reviewer',
        executorAgentSlug: 'sample-wren-glass',
        actor: sample({
          actorId: 'sample-wren-glass',
          displayName: 'Wren Glass',
        }),
        lens: {
          id: 'sample-search-coverage',
          instructions: 'Check that packets from each shelf appear in search.',
        },
        status: 'timed-out',
        startedAt: ago(290),
        completedAt: ago(250),
        failureReason: 'Reviewer timed out before checking shelf coverage.',
        findings: [],
        deltaAssessments: [],
      } satisfies ReviewExecutionRecord),
    ],
    findings: [],
    deltaAssessments: [],
    interpretation: {
      kind: 'review-findings',
      decision: 'input-only',
      gateVerdict: null,
    },
  } satisfies IndependentReviewReceipt);

  const delegation = sample({
    producer: 'station-delegate',
    reporterThreadId: crossing.threadId,
    childId: crossing.threadId,
    parent: { threadId: mapDraft.threadId, taskId: map.id },
    workKind: 'agent',
    title: crossing.title,
    status: 'completed',
    result: { handle: { kind: 'session', threadId: crossing.threadId } },
    startedAt: crossing.createdAt,
    endedAt: crossing.updatedAt,
  } satisfies ChildWorkItem);

  const plan = sample({
    ...event(mapDraft, 'sample-map-plan', 20),
    method: 'plan.updated',
    entries: [
      sample({ content: 'Trace the lantern trail', status: 'completed' }),
      sample({
        content: 'Add the north crossing to the map',
        status: 'in_progress',
      }),
      sample({ content: 'Check the illustrated legend', status: 'pending' }),
    ],
  } satisfies PlanUpdatedEvent);

  return sample({
    projects: [research, index, observatory],
    tasks,
    sessions,
    gateReceipts: [passed, blocked],
    reviewReceipts: [review],
    delegations: [delegation],
    approvals: [approval],
    plans: [plan],
    schedules: [schedule],
    activity: [
      sample({
        id: plan.eventId,
        sessionId: plan.threadId,
        createdAt: plan.createdAt,
        title: 'Lantern trail plan updated',
      }),
      sample({
        id: crossing.threadId,
        sessionId: crossing.threadId,
        createdAt: crossing.updatedAt,
        title: 'North crossing survey completed',
      }),
      sample({
        id: blocked.eventId,
        sessionId: blocked.threadId,
        createdAt: blocked.createdAt,
        title: blocked.summary,
      }),
      sample({
        id: passed.eventId,
        sessionId: passed.threadId,
        createdAt: passed.createdAt,
        title: passed.summary,
      }),
      sample({
        id: approval.eventId,
        sessionId: approval.threadId,
        createdAt: approval.createdAt,
        title: approval.title,
      }),
      sample({
        id: notes.threadId,
        sessionId: notes.threadId,
        createdAt: notes.updatedAt,
        title: notes.title,
      }),
    ],
    firstRun: sample({
      project: research,
      session: draft,
      approval,
      schedule,
      surfaces: {
        notifications: sample({
          title: 'Sample Task',
          eyebrow: 'Waiting for a decision',
          body: approval.description,
        }),
        activity: sample({
          title: 'Sample session',
          eyebrow: 'One completed run',
          body: 'This session keeps the events behind its result.',
        }),
        schedule: sample({
          title: 'Sample schedule',
          eyebrow: 'Sample automation',
          body: schedule.description,
        }),
        customize: sample({
          title: 'Customize Station',
          eyebrow: 'Agents, skills, engines, providers and tools',
          body: 'Choose what powers your work. Connect to your Station to customize its agents and tools.',
        }),
      },
    }),
  });
}
