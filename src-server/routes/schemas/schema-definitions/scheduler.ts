import { validateSchedule } from '@kontourai/ephemeris';
import {
  isSchedulerJobDisplayName,
  SCHEDULER_CHECK_LIMITS,
  SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS,
} from '@kontourai/station-contracts/scheduler';
import { z } from 'zod/v3';
import { CHAT_INPUT_MAX_CHARS } from '../../../../src-shared/chat-input-limits.js';

// archive#2829: a scheduled job's prompt starts an agent turn on a cadence,
// unattended. Bound it at SCHEDULE time — the validate() boundary of the
// add/edit routes — so the refusal reaches the person creating the job, not
// a fire-time failure nobody is watching. Both the create and edit forms
// carry the same concept (the job's prompt), so both derive from the same
// declared authored-text maximum the composer and chat routes use.
const jobPrompt = z.string().min(1).max(CHAT_INPUT_MAX_CHARS);

// What a person calls an automation. The slug `name` stays its identity, so
// this is bounded text a person can read: trimmed, with at least one visible
// character and no control, bidi or separator characters
// (`isSchedulerJobDisplayName`).
const jobDisplayName = z
  .string()
  .trim()
  .max(SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS, {
    message: `A name can be at most ${SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS} characters.`,
  })
  // Length has its own sentence above, so this one is about characters only.
  .refine(
    (value) =>
      value.length > SCHEDULER_JOB_DISPLAY_NAME_MAX_CHARS ||
      isSchedulerJobDisplayName(value),
    {
      message:
        'A name needs a visible character and cannot contain line breaks or invisible formatting characters',
    },
  );

const optionalCron = z
  .string()
  .optional()
  .refine(
    (value) =>
      !value || validateSchedule({ kind: 'cron', expr: value }) === null,
    { message: 'Invalid cron expression' },
  );

const scheduleSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('cron'),
      expr: z.string().min(1),
      timezone: z.string().min(1).optional(),
    }),
    z.object({
      kind: z.literal('every'),
      everyMs: z.number().int().positive(),
    }),
    z.object({
      kind: z.literal('at'),
      timeMs: z.number().finite(),
      deleteAfterRun: z.boolean().optional(),
    }),
  ])
  .superRefine((schedule, context) => {
    const error = validateSchedule(schedule);
    if (error !== null) context.addIssue({ code: 'custom', message: error });
  });

const monitorSchema = z
  .object({
    kind: z.literal('github-pull-request'),
    objective: z.literal('review-ready'),
    target: z.string().url().max(2048),
    projectId: z.string().min(1).max(256),
    agentId: z.string().min(1).max(256),
    credentialSecretBinding: z.string().min(1).max(256).optional(),
    budget: z
      .object({
        maxTurns: z.number().int().positive().max(20).optional(),
        maxTokens: z.number().int().positive().max(1_000_000).optional(),
        maxRuntimeMs: z.number().int().positive().max(7_200_000).optional(),
        maxWallRuntimeMs: z.number().int().positive().max(7_200_000).optional(),
        maxActive: z.number().int().positive().max(4).optional(),
        maxConcurrency: z.number().int().positive().max(4).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * Where an automation's runs land (`SchedulerAutomationTarget`). A dedicated
 * target's `conversationId` is server-written, so a body cannot carry it.
 */
const automationTargetSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('conversation'),
      conversationId: z.string().min(1).max(256),
    })
    .strict(),
  z
    .object({
      kind: z.literal('dedicated'),
      agent: z.string().min(1).max(256),
      workspace: z
        .object({
          kind: z.literal('project'),
          projectSlug: z.string().min(1).max(256),
        })
        .strict()
        .optional(),
    })
    .strict(),
]);

/** #6862: see `SchedulerJobCheck`. */
const jobCheckSchema = z
  .object({
    script: z
      .string()
      .max(SCHEDULER_CHECK_LIMITS.scriptMaxChars)
      .refine((value) => value.trim().length > 0 && !value.includes('\0'), {
        message: 'A check script needs a command',
      }),
    timeoutSecs: z
      .number()
      .int()
      .min(1)
      .max(SCHEDULER_CHECK_LIMITS.maxTimeoutSecs)
      .optional(),
  })
  .strict();

function rejectCheckConflicts(
  value: { check?: unknown; monitor?: unknown; provider?: string },
  context: z.RefinementCtx,
) {
  if (!value.check) return;
  if (value.monitor || (value.provider && value.provider !== 'built-in'))
    context.addIssue({
      code: 'custom',
      path: ['check'],
      message: value.monitor
        ? 'External monitor cannot have a check script'
        : 'A check script requires the built-in scheduler provider',
    });
}

/**
 * A targeted run may have started when its outcome is unknown, and such a
 * run is never repeated: no generic retries, and no monitor (a monitor
 * dispatches a Task, not a conversation turn).
 */
function rejectTargetConflicts(
  value: { target?: unknown; monitor?: unknown; retryCount?: number },
  context: z.RefinementCtx,
) {
  if (!value.target) return;
  if (value.monitor)
    context.addIssue({
      code: 'custom',
      path: ['monitor'],
      message:
        'An automation that runs in a conversation cannot have a monitor',
    });
  if ((value.retryCount ?? 0) !== 0)
    context.addIssue({
      code: 'custom',
      path: ['retryCount'],
      message: 'An automation that runs in a conversation cannot retry',
    });
}

function rejectAmbiguousSchedule(
  value: { cron?: string; schedule?: unknown },
  context: z.RefinementCtx,
) {
  if (value.cron !== undefined && value.schedule !== undefined) {
    context.addIssue({
      code: 'custom',
      message: 'Use either cron or schedule, not both',
    });
  }
}

export const addJobSchema = z
  .object({
    // Optional when `displayName` is given: the scheduler then derives an
    // unused slug from it. A slug given here that another job has is a 409.
    name: z
      .string()
      .min(1)
      .regex(/^[a-z0-9-]+$/, 'lowercase alphanumeric + hyphens only')
      .optional(),
    displayName: jobDisplayName.optional(),
    cron: optionalCron,
    schedule: scheduleSchema.optional(),
    prompt: jobPrompt,
    enabled: z.boolean().optional(),
    agent: z.string().optional(),
    provider: z.string().optional(),
    trustAllTools: z.boolean().optional(),
    retryCount: z.number().int().min(0).max(10).optional(),
    retryDelaySecs: z.number().int().min(0).max(3600).optional(),
    monitor: monitorSchema.optional(),
    target: automationTargetSchema.optional(),
    check: jobCheckSchema.optional(),
    /**
     * #5070: the Project (its id) each run is a Task in. Set only here: an
     * edit cannot move a job to another Project.
     */
    projectId: z.string().min(1).max(200).optional(),
    /**
     * A person approving an agent's job proposal (`propose_job`): the route
     * creates the job only when the body is exactly the proposed job, and
     * then records the proposal approved. Never passed to the scheduler.
     */
    proposalId: z.string().min(1).max(100).optional(),
    /** See `AddJobOpts.requestKey`. */
    requestKey: z.string().min(8).max(100).optional(),
  })
  .superRefine(rejectAmbiguousSchedule)
  .superRefine(rejectTargetConflicts)
  .superRefine(rejectCheckConflicts)
  .superRefine((value, context) => {
    if (value.name === undefined && value.displayName === undefined)
      context.addIssue({
        code: 'custom',
        path: ['name'],
        message: 'A job needs a name or a display name',
      });
  })
  .superRefine((value, context) => {
    if (!value.monitor) return;
    if (value.provider && value.provider !== 'built-in') {
      context.addIssue({
        code: 'custom',
        path: ['provider'],
        message: 'External monitor requires the built-in scheduler provider',
      });
    }
    if (!value.monitor.agentId?.trim()) {
      context.addIssue({
        code: 'custom',
        path: ['monitor', 'agentId'],
        message: 'External monitor requires a Task Agent',
      });
    }
    if (value.trustAllTools) {
      context.addIssue({
        code: 'custom',
        path: ['trustAllTools'],
        message: 'External monitor cannot enable generic tool trust',
      });
    }
    if ((value.retryCount ?? 0) !== 0) {
      context.addIssue({
        code: 'custom',
        path: ['retryCount'],
        message: 'External monitor cannot use generic retries',
      });
    }
  });

export const editJobSchema = z
  .object({
    // A rename: the slug and everything keyed by it stay. `null` removes the
    // display name so the slug shows again.
    displayName: jobDisplayName.nullable().optional(),
    cron: optionalCron,
    schedule: scheduleSchema.optional(),
    // Same concept as addJobSchema.prompt — the job's prompt, edited — so
    // the same bound; optional stays optional (omitting it leaves the
    // prompt untouched).
    prompt: jobPrompt.optional(),
    agent: z.string().optional(),
    enabled: z.boolean().optional(),
    trustAllTools: z.boolean().optional(),
    retryCount: z.number().int().min(0).max(10).optional(),
    retryDelaySecs: z.number().int().min(0).max(3600).optional(),
    // Unlike creation, an edit has a meaningful explicit absence: `null`
    // removes the monitor. Omitting the key leaves it unchanged.
    monitor: monitorSchema.nullable().optional(),
    // `null` returns the job to a legacy Station-engine file run.
    target: automationTargetSchema.nullable().optional(),
    // `null` removes the check script.
    check: jobCheckSchema.nullable().optional(),
  })
  .superRefine(rejectAmbiguousSchedule)
  .superRefine(rejectTargetConflicts)
  .superRefine(rejectCheckConflicts);

// fallow-ignore-next-line unused-export
export const schedulerOpenSchema = z.object({
  source: z.string().optional(),
  providerId: z.string().optional(),
  runId: z.string().optional(),
  artifactId: z.string().min(1),
  kind: z.string().optional(),
});
