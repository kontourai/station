/**
 * Automation operator routes (epic kontourai/station#3439, S5 #4513), the
 * HTTP side of `AUTOMATION_OPERATOR_SURFACE`.
 *
 * Reads return bounded projections: hashed transport keys, closed outcome
 * and reason codes, ids, and sources without their webhook secret. Every
 * configuration mutation is refused unless `operator(request)` proves a person acting in
 * person (never an agent session, Station Control or a hosted tenant); the
 * composition derives that from trusted request ingress. This surface edits
 * only `dispatch-task` rules: isolated-repair rules and the sources that
 * grant repair or publication keep their own surface
 * (`/api/isolated-repairs`), which checks that setting's setup. Disabling
 * and deleting narrow authority, so they need no expected fingerprint and
 * stay available while the default-off `githubAutomationObservations`
 * setting is off.
 *
 * #5869: a `dispatch-task` rule may declare `steps` only while the
 * default-off `githubAutomationTasks` setting is on; off, the field is
 * refused as any unknown field is. `POST /runs/:target/answer` records a person's choice at a
 * stepped run's question. It is the only thing that admits the run's next
 * step. Team runs require the named reviewer, other runs the operator.
 */

import {
  AUTOMATION_ACTION_KINDS,
  AUTOMATION_EVENT_TYPES,
  AUTOMATION_EXECUTION_LIMITS,
  type AutomationActionsUnavailable,
  type AutomationDeliveryRecord,
  type AutomationEpisodeRecord,
  type AutomationPollRecord,
  type AutomationRule,
  type AutomationRuleChatRefusal,
  type AutomationRuleList,
  type AutomationRunFacts,
  type AutomationSource,
  type AutomationSourceList,
  GITHUB_NEW_ITEM_EVENTS,
  type GitHubNewItemEventType,
  type GitHubNewItemResource,
} from '@kontourai/station-contracts/automation';
import {
  isHostedSessionReadAuthority,
  type SessionReadAuthority,
} from '@kontourai/station-contracts/tenancy';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { automationResponsibilitySchema } from '../../services/automation/automation-config-validation.js';
import { automationConfigurationFingerprint } from '../../services/automation/automation-intent.js';
import type {
  AutomationStepAnswerOutcome,
  RetryEpisodeOutcome,
} from '../../services/automation/automation-ledger.js';
import { boundedText } from '../../services/automation/automation-operator.js';
import {
  AUTOMATION_PROJECTS_UNAVAILABLE,
  AutomationPolicyUnavailableError,
  type AutomationStore,
  AutomationValidationError,
  projectAutomationSource,
} from '../../services/automation/automation-store.js';
import {
  assertGitHubNewItemsEnabled,
  GITHUB_NEW_ITEMS_REFUSAL,
  GitHubNewItemsDisabled,
  withNextPollTimes,
} from '../../services/automation/github-poll.js';
import { RULE_CHAT_REFUSAL_COPY } from '../../services/automation/owners-chat.js';
import type { SteppedEngineCheck } from '../../services/automation/stepped-engine.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { settingDisabledRefusal } from '../../services/feature-previews/retired-preview-choices.js';
import type { Logger } from '../../utils/logger.js';
import { mayReviewAutomation } from './automation-operator-proof.js';

/** A new item stream's name (its resource) to the event type it polls for. */
const NEW_ITEM_TYPE_BY_RESOURCE: ReadonlyMap<string, GitHubNewItemEventType> =
  new Map(
    (Object.keys(GITHUB_NEW_ITEM_EVENTS) as GitHubNewItemEventType[]).map(
      (type) => [GITHUB_NEW_ITEM_EVENTS[type].resource, type],
    ),
  );

const AUTOMATION_DELIVERIES_DEFAULT_LIMIT = 50;
const AUTOMATION_DELIVERIES_MAX_LIMIT = 200;

/** A person acting in person; `assertCurrent` re-proves it inside the write lock. */
export type AutomationOperator = Readonly<{
  id: string;
  assertCurrent(): Promise<void>;
}>;

type ReviewerSession = Readonly<{ principalId: string; current(): boolean }>;

export interface AutomationRouteDependencies {
  /** The default-off `githubAutomationObservations` setting. */
  preview: FeaturePreviewSelector | undefined;
  listDeliveries(limit: number): AutomationDeliveryRecord[];
  listPolls(): AutomationPollRecord[];
  /**
   * #5869: drops a stopped new item stream's cursor so its next look takes
   * a new baseline. False when the stream has not stopped.
   */
  resetStoppedPollStream?(input: {
    sourceId: string;
    resource: GitHubNewItemResource;
  }): boolean;
  /** Runtime composition derives this only from trusted request ingress. */
  readAuthorityForRequest?: (request: Request) => SessionReadAuthority;
  /** Absent: the configuration surface answers 404 (not supported). */
  store?: Pick<
    AutomationStore,
    | 'read'
    | 'createSource'
    | 'createRule'
    | 'updateRule'
    | 'deleteRule'
    | 'deleteSource'
    | 'setEnabled'
  >;
  listOpenEpisodes?(limit: number): AutomationEpisodeRecord[];
  /** Why no automation Task can start now, while that lasts. */
  actionsUnavailable?(): AutomationActionsUnavailable | undefined;
  retryEpisode?(ruleId: string, episodeId: string): RetryEpisodeOutcome;
  /** #5869: the `githubAutomationTasks` setting; absent means off. */
  stepsSetting?: FeaturePreviewSelector;
  newItemsSetting?: FeaturePreviewSelector | undefined;
  /**
   * #5869: whether a rule's Agent runs on an engine that may run a rule in
   * steps. Absent, no stepped rule is written.
   */
  steppedEngine?: SteppedEngineCheck;
  /** #5869: record and apply a person's choice at a run's open question. */
  answerStep?(input: {
    intentId: string;
    waitId: string;
    choiceId: string;
    principalId?: string;
    reviewerId?: string;
  }): Promise<AutomationStepAnswerOutcome>;
  reviewerSession?(request: Request): Promise<ReviewerSession | undefined>;
  /**
   * Why a rule may not write into the chat it names (`ruleChatRefusal`).
   * Absent, Station cannot tell, and no such rule is written.
   */
  ruleChatRefusal?(threadId: string): AutomationRuleChatRefusal | undefined;
  teamRuns?(rules: readonly AutomationRule[]): AutomationRuleList['teamRuns'];
  teamRun?(
    rule: Pick<AutomationRule, 'action' | 'rateLimit'>,
  ): AutomationRunFacts | undefined;
  /** Throws unless the request is a person acting in person. */
  operator?(request: Request): Promise<AutomationOperator>;
}

/** A positive integer within the ceiling; anything else is refused, never clamped. */
function parseLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return AUTOMATION_DELIVERIES_DEFAULT_LIMIT;
  if (!/^[1-9][0-9]{0,3}$/.test(raw)) return undefined;
  const limit = Number(raw);
  return limit <= AUTOMATION_DELIVERIES_MAX_LIMIT ? limit : undefined;
}

const id = z.string().min(1).max(128);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const matcher = z
  .object({
    type: z.enum(AUTOMATION_EVENT_TYPES),
    where: z.record(
      z.string().max(64),
      z.union([z.string().max(256), z.array(z.string().max(256)).max(16)]),
    ),
  })
  .strict();
const slug = z.string().min(1).max(32);
/** A rule's ordered steps (#5869); the store validates their rules. */
const ruleSteps = z
  .array(
    z
      .object({
        id: slug,
        instructions: z.string().min(1).max(8192),
        ask: z
          .object({
            question: z.string().min(1).max(500),
            choices: z
              .array(
                z
                  .object({
                    id: slug,
                    label: z.string().min(1).max(64),
                    next: z.enum(['continue', 'stop']),
                  })
                  .strict(),
              )
              .max(4),
          })
          .strict()
          .optional(),
      })
      .strict(),
  )
  .max(4);
const actionApprovalMode = z
  .enum(['ask', 'auto', 'connection-default'])
  .optional();
const actionBudget = z
  .object({
    maxTurns: z.number().int().positive(),
    maxTokens: z.number().int().positive(),
    maxWallRuntimeMs: z.number().int().positive(),
  })
  .strict();
const dispatchAction = z
  .object({
    kind: z.literal('dispatch-task'),
    projectId: id,
    agentId: id,
    instructions: z.string().min(1).max(8192),
    approvalMode: actionApprovalMode,
    budget: actionBudget,
  })
  .strict();
/** Exactly the editable `dispatch-task` rule; the store validates the rest. */
const dispatchRuleOf = <Action extends z.ZodTypeAny>(action: Action) =>
  z
    .object({
      name: z.string().min(1).max(128),
      match: matcher,
      episode: z
        .object({
          keyFields: z.array(z.string().max(64)).max(8),
          closeOn: matcher.optional(),
          // #5570: a standing Task the rule reopens for later episodes. The
          // store checks the pairing (a close matcher, a dispatch-task
          // action, completeOnRecovery only beside a standing Task).
          recurringTaskId: z
            .string()
            .min(1)
            .max(AUTOMATION_EXECUTION_LIMITS.maxIdLength)
            .optional(),
          completeOnRecovery: z.boolean().optional(),
          maxAttempts: z.number().int().positive(),
        })
        .strict()
        .optional(),
      action,
      rateLimit: z
        .object({ maxStartsPerHour: z.number().int().positive() })
        .strict(),
    })
    .strict();
const postToThreadAction = z
  .object({
    kind: z.literal('post-to-thread'),
    projectId: id,
    agentId: id,
    threadId: id,
    instructions: z.string().min(1).max(8192),
    closeMessage: z.string().min(1).max(8192).optional(),
    approvalMode: actionApprovalMode,
    budget: actionBudget,
  })
  .strict();
const DISPATCH_RULE = dispatchRuleOf(
  z.discriminatedUnion('kind', [dispatchAction, postToThreadAction]),
);
// `steps` is named only while its preview is on: off, it is an unknown
// field of a strict object and is refused like one.
const STEPPED_DISPATCH_RULE = dispatchRuleOf(
  z.discriminatedUnion('kind', [
    dispatchAction
      .extend({
        steps: ruleSteps.optional(),
        responsibility: automationResponsibilitySchema.optional(),
      })
      .strict(),
    postToThreadAction,
  ]),
);
/** An answer names the wait it answers, then one of that wait's choices. */
const stepWaitId = z.string().regex(/^[0-9a-f]{32}$/);
const stepAnswer = z.object({ waitId: stepWaitId, choiceId: slug }).strict();
/** A disabled `github-poll` source; shared with the isolated repair surface. */
export const automationPollSourceSchema = z
  .object({
    kind: z.literal('github-poll'),
    name: z.string().min(1).max(128),
    repository: z.string().min(1).max(200),
    credentialSecretBinding: z.string().min(1).max(128).optional(),
    pollIntervalMs: z.number().int().positive().optional(),
    grants: z
      .array(
        z
          .object({
            projectId: id,
            agentId: id,
            actions: z.array(z.enum(AUTOMATION_ACTION_KINDS)).max(8),
          })
          .strict(),
      )
      .max(32)
      .optional(),
  })
  .strict();
const automationWebhookSourceSchema = z
  .object({
    kind: z.literal('github-webhook'),
    name: z.string().min(1).max(128),
    repository: z.string().min(1).max(200),
    grants: z
      .array(
        z
          .object({
            projectId: id,
            agentId: id,
            actions: z.array(z.enum(AUTOMATION_ACTION_KINDS)).max(8),
          })
          .strict(),
      )
      .max(32)
      .optional(),
  })
  .strict();
const automationSourceSchema = z.discriminatedUnion('kind', [
  automationPollSourceSchema,
  automationWebhookSourceSchema,
]);
const expected = z.object({ expectedFingerprint: digest }).strict();
const optionalExpected = z
  .object({ expectedFingerprint: digest.optional() })
  .strict();

/** Actions only the isolated-repair surface may enable. */
const REPAIR_ONLY_GRANTS = new Set(['isolated-repair', 'publish-branch']);

/** A refusal this module authors; `text` is always one of its own literals. */
class RouteRefusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    readonly text: string,
    readonly code?: string,
  ) {
    super(text);
  }
}

/**
 * Validation problems are authored in `automation-config-validation.ts` and
 * the store, and name only configuration paths, ids and the caller's own
 * (schema-bounded) keys. They are still bounded and stripped of control
 * characters before they leave the route.
 */
function boundedProblems(problems: readonly string[]): string[] {
  return problems.slice(0, 8).map((problem) => boundedText(problem));
}

/** `<ruleId>:<episodeId>`: a rule id never contains a colon; an episode id may. */
function parseEpisodeTarget(
  target: string,
): { ruleId: string; episodeId: string } | undefined {
  const separator = target.indexOf(':');
  if (separator <= 0) return undefined;
  const ruleId = target.slice(0, separator);
  const episodeId = target.slice(separator + 1);
  if (
    !id.safeParse(ruleId).success ||
    episodeId.length === 0 ||
    episodeId.length > 256
  )
    return undefined;
  return { ruleId, episodeId };
}

/** Why an answer to a run's question was refused. */
const ANSWER_REFUSALS: Record<
  Exclude<AutomationStepAnswerOutcome['kind'], 'answered'>,
  { status: 400 | 403 | 404 | 409; message: string }
> = {
  'reviewer-required': {
    status: 403,
    message:
      'Only the assigned reviewer can answer this question. Sign in with that account.',
  },
  'not-found': { status: 404, message: 'No automation run with that id.' },
  'not-waiting': {
    status: 409,
    message: 'That run is not waiting for an answer.',
  },
  'taken-over': {
    status: 409,
    message: 'A person took over that run’s chat, so it no longer continues.',
  },
  'stale-wait': {
    status: 409,
    message:
      'That answer is for a question that is no longer open. Nothing was recorded.',
  },
  'already-answered': {
    status: 409,
    message: 'That question already has a different answer.',
  },
  'unknown-choice': {
    status: 400,
    message: 'That is not one of the question’s choices.',
  },
  expired: {
    status: 409,
    message: 'Nobody answered in time, so that run stopped.',
  },
  'preview-disabled': {
    status: 404,
    message: 'Turn on GitHub automation Tasks in Settings → Agent runs.',
  },
  unavailable: {
    status: 409,
    message: 'Station could not check that run right now. Try again.',
  },
};

const RETRY_REFUSALS: Record<
  Exclude<RetryEpisodeOutcome['kind'], 'retried'>,
  { status: 404 | 409; message: string }
> = {
  'not-found': { status: 404, message: 'No open episode with that id.' },
  'not-exhausted': {
    status: 409,
    message: 'The episode still has an attempt; nothing to retry.',
  },
  indeterminate: {
    status: 409,
    message:
      'The episode has an action whose result is unknown; it is never replayed.',
  },
  active: {
    status: 409,
    message: 'The episode still has work pending or running.',
  },
  'no-intent': {
    status: 409,
    message: 'The episode retained no action to retry.',
  },
  stale: {
    status: 409,
    message:
      'The episode’s event is older than 72 hours; wait for the next matching event.',
  },
  'policy-unavailable': {
    status: 409,
    message:
      'The rule may not act now (it is not live, or its source no longer grants the action).',
  },
  'task-live': {
    status: 409,
    message:
      'The failed start left a Task that is still live; cancel that Task first.',
  },
};

export function createAutomationRoutes(
  deps: AutomationRouteDependencies,
  logger: Logger,
) {
  const app = new Hono();

  // Automation storage has no tenant binding, like the scheduler's: hosted
  // mode sees no Automation surface.
  const hidden = (request: Request) => {
    const authority = deps.readAuthorityForRequest?.(request);
    return authority !== undefined && isHostedSessionReadAuthority(authority);
  };
  const previewOn = () =>
    deps.preview?.select({ enabled: () => true, disabled: () => false }) ===
    true;
  const previewDisabled = (c: Context) =>
    c.json(
      settingDisabledRefusal(
        'githubAutomationObservations',
        'GitHub automation observations',
        {
          section: 'Agent runs',
          view: 'agent-runs',
          highlight: 'github-automation-observations',
        },
      ),
      404,
    );
  const body = async (request: Request): Promise<unknown> => {
    // Disable and delete need no body; an absent one is an empty object.
    if (request.body === null) return {};
    const bounded = await readBoundedRequestBody(request, 32_768);
    if (bounded.status !== 'ok')
      throw new RouteRefusal(400, 'Invalid automation request');
    if (bounded.body.trim() === '') return {};
    try {
      return JSON.parse(bounded.body);
    } catch {
      throw new RouteRefusal(400, 'Invalid automation request');
    }
  };
  const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const parsed = schema.safeParse(value);
    if (!parsed.success)
      throw new RouteRefusal(400, 'Invalid automation request');
    return parsed.data;
  };

  /**
   * Shared guard. `maintenance` (disable, delete) stays available while the
   * preview is off; everything else needs it. Only a step answer may use reviewer proof.
   */
  const guard = async (
    c: Context,
    kind: 'read' | 'mutation' | 'maintenance' | 'answer',
    work: (
      operator: AutomationOperator | undefined,
      reviewer?: ReviewerSession,
    ) => Promise<Response>,
  ): Promise<Response> => {
    c.header('Cache-Control', 'no-store');
    if (hidden(c.req.raw))
      return c.json({ success: false, error: 'Automations not found' }, 404);
    if (kind !== 'maintenance' && !previewOn()) return previewDisabled(c);
    try {
      let operator: AutomationOperator | undefined;
      let reviewer: ReviewerSession | undefined;
      if (
        kind === 'answer' &&
        deps.reviewerSession &&
        mayReviewAutomation(c.req.raw)
      )
        reviewer = await deps.reviewerSession(c.req.raw);
      if (kind !== 'read') {
        if (!deps.operator)
          throw new RouteRefusal(404, 'Automations not found');
        try {
          operator = await deps.operator(c.req.raw);
        } catch {
          if (reviewer?.current()) return await work(undefined, reviewer);
          throw new RouteRefusal(
            403,
            'Changing Automations needs the operator, in person.',
            'operator_required',
          );
        }
      }
      return await work(operator, reviewer);
    } catch (error) {
      if (error instanceof GitHubNewItemsDisabled)
        return c.json(GITHUB_NEW_ITEMS_REFUSAL, 404);
      if (error instanceof RouteRefusal)
        return c.json(
          {
            success: false,
            error: error.text,
            ...(error.code ? { code: error.code } : {}),
          },
          error.status,
        );
      if (error instanceof AutomationValidationError) {
        const problems = boundedProblems(error.problems);
        return c.json(
          {
            success: false,
            error: `Automation change refused: ${problems.join('; ')}`,
            code: error.code,
            problems,
          },
          409,
        );
      }
      if (error instanceof AutomationPolicyUnavailableError) {
        logger.warn('Automation policy unavailable', { detail: error.detail });
        return c.json(
          {
            success: false,
            error:
              error.detail === AUTOMATION_PROJECTS_UNAVAILABLE
                ? 'Station could not read its Projects, so nothing was changed. Try again.'
                : 'Automation policy is unavailable.',
            code: error.code,
          },
          503,
        );
      }
      throw error;
    }
  };
  const store = () => {
    if (!deps.store) throw new RouteRefusal(404, 'Automations not found');
    return deps.store;
  };
  /** A rule writes only in the owner's own chats, whoever proposed it. */
  const assertRuleChat = (threadId: string) => {
    const refusal = deps.ruleChatRefusal
      ? deps.ruleChatRefusal(threadId)
      : 'chat-unknown';
    if (refusal)
      throw new RouteRefusal(409, RULE_CHAT_REFUSAL_COPY[refusal], refusal);
  };
  /** The operator's write lock re-proves the operator and the preview. */
  const current =
    (
      operator: AutomationOperator | undefined,
      needsPreview: boolean,
      rule?: Pick<AutomationRule, 'action' | 'match' | 'rateLimit'>,
    ) =>
    async () => {
      await operator?.assertCurrent();
      if (needsPreview && !previewOn())
        throw new RouteRefusal(404, 'Automation observations are off.');
      assertGitHubNewItemsEnabled(rule?.match.type, deps.newItemsSetting);
      if (rule?.action.kind === 'post-to-thread')
        assertRuleChat(rule.action.threadId);
      if (
        rule?.action.kind === 'dispatch-task' &&
        rule.action.responsibility &&
        !deps.teamRun?.(rule)
      )
        throw new RouteRefusal(
          409,
          'Check the Project ID and the current owner and reviewer grants.',
          'team-access-changed',
        );
    };
  const ruleOf = (rules: readonly AutomationRule[], ruleId: string) =>
    rules.find((rule) => rule.id === ruleId);
  /** The request's rule: `steps` is read only while its preview is on. */
  const parseRule = (value: unknown): z.infer<typeof STEPPED_DISPATCH_RULE> =>
    deps.stepsSetting?.select({ enabled: () => true, disabled: () => false })
      ? parse(STEPPED_DISPATCH_RULE, value)
      : parse(DISPATCH_RULE, value);

  /**
   * #5869: a rule in steps is written only for an Agent whose engine may
   * run one, known now and on this Station. The refusal says which engines
   * can, from the adapters' own declarations.
   */
  const assertSteppedEngine = async (
    rule: z.infer<typeof STEPPED_DISPATCH_RULE>,
  ) => {
    if (rule.action.kind !== 'dispatch-task' || !rule.action.steps?.length)
      return;
    // First, because it is true whatever the engine: a person who states an
    // approval mode on a rule in steps is told so, not told about the engine.
    if (rule.action.approvalMode !== undefined)
      throw new RouteRefusal(
        400,
        'A rule that runs in steps states no approval mode. Its steps run on an engine that answers in text and never asks for approval. Remove the approval mode, or remove the steps.',
        'automation_step_approval_mode_stated',
      );
    const answer = await deps.steppedEngine?.({
      agentId: rule.action.agentId,
      projectId: rule.action.projectId,
    });
    if (answer?.supported === true) return;
    if (answer?.supported === false)
      throw new RouteRefusal(
        400,
        answer.message,
        'automation_step_engine_unsupported',
      );
    throw new RouteRefusal(
      409,
      'Station cannot tell right now which engine this rule’s Agent runs on, so it cannot run in steps. Try again.',
      'automation_step_engine_unsupported',
    );
  };

  app.get('/deliveries', (c) =>
    guard(c, 'read', async () => {
      const limit = parseLimit(c.req.query('limit'));
      if (limit === undefined)
        throw new RouteRefusal(
          400,
          `limit must be an integer from 1 to ${AUTOMATION_DELIVERIES_MAX_LIMIT}`,
        );
      const polls = deps.listPolls();
      // Each stream's next look comes from the current settings, as the
      // poller decides it; without them the records say nothing of it.
      let sources: readonly AutomationSource[] = [];
      try {
        sources = deps.store?.read().sources ?? [];
      } catch {
        sources = [];
      }
      return c.json({
        success: true,
        data: {
          deliveries: deps.listDeliveries(limit),
          polls: withNextPollTimes(polls, sources),
        },
      });
    }),
  );

  /**
   * #5869: start a stopped new item stream again from now. Items opened
   * while it was stopped never start runs: the next look is a new baseline.
   * The operator in person, with both previews on, as for changing a rule.
   */
  app.post('/sources/:target/streams/:stream/reset', (c) =>
    guard(c, 'mutation', async (operator) => {
      const type = NEW_ITEM_TYPE_BY_RESOURCE.get(c.req.param('stream'));
      if (!type) throw new RouteRefusal(400, 'Invalid automation stream');
      assertGitHubNewItemsEnabled(type, deps.newItemsSetting);
      if (!deps.resetStoppedPollStream)
        throw new RouteRefusal(404, 'Automations not found');
      const source = store()
        .read()
        .sources.find(({ id }) => id === c.req.param('target'));
      if (source?.kind !== 'github-poll')
        throw new RouteRefusal(
          404,
          'Automation source not found',
          'automation_not_found',
        );
      // The write lock re-proves the operator, then this stream's preview.
      await current(operator, true)();
      assertGitHubNewItemsEnabled(type, deps.newItemsSetting);
      if (
        !deps.resetStoppedPollStream({
          sourceId: source.id,
          resource: GITHUB_NEW_ITEM_EVENTS[type].resource,
        })
      )
        throw new RouteRefusal(
          409,
          'That stream has not stopped, so there is nothing to start again.',
          'automation_stream_not_stopped',
        );
      return c.json({ success: true });
    }),
  );

  app.get('/sources', (c) =>
    guard(c, 'read', async () => {
      const configuration = store().read();
      const data: AutomationSourceList = {
        configurationFingerprint:
          automationConfigurationFingerprint(configuration),
        sources: configuration.sources.map(projectAutomationSource),
      };
      return c.json({ success: true, data });
    }),
  );

  app.post('/sources', (c) =>
    guard(c, 'mutation', async (operator) => {
      const input = parse(automationSourceSchema, await body(c.req.raw));
      const created = await store().createSource(
        input,
        current(operator, true),
      );
      return c.json({ success: true, data: created }, 201);
    }),
  );

  app.put('/sources/:target/enable', (c) =>
    guard(c, 'mutation', async (operator) => {
      const input = parse(expected, await body(c.req.raw));
      const source = store()
        .read()
        .sources.find(({ id }) => id === c.req.param('target'));
      if (!source)
        throw new RouteRefusal(
          404,
          'Automation source not found',
          'automation_not_found',
        );
      if (
        (source.grants ?? []).some((grant) =>
          grant.actions.some((action) => REPAIR_ONLY_GRANTS.has(action)),
        )
      )
        throw new RouteRefusal(
          409,
          'This source grants isolated repair or publication; enable it from the isolated repair surface.',
          'repair_surface_required',
        );
      await store().setEnabled(
        {
          kind: 'source',
          id: source.id,
          expectedFingerprint: input.expectedFingerprint,
          enabled: true,
        },
        current(operator, true),
      );
      return c.json({ success: true });
    }),
  );

  app.put('/sources/:target/disable', (c) =>
    guard(c, 'maintenance', async (operator) => {
      const input = parse(optionalExpected, await body(c.req.raw));
      const configuration = store().read();
      await store().setEnabled(
        {
          kind: 'source',
          id: c.req.param('target'),
          expectedFingerprint:
            input.expectedFingerprint ??
            automationConfigurationFingerprint(configuration),
          enabled: false,
        },
        current(operator, false),
      );
      return c.json({ success: true });
    }),
  );

  app.delete('/sources/:target', (c) =>
    guard(c, 'maintenance', async (operator) => {
      await store().deleteSource(
        { id: c.req.param('target') },
        current(operator, false),
      );
      return c.json({ success: true });
    }),
  );

  app.get('/rules', (c) =>
    guard(c, 'read', async () => {
      const configuration = store().read();
      const teamRuns = deps.teamRuns?.(configuration.rules);
      const chatRefusals = Object.fromEntries(
        configuration.rules.flatMap(({ id: ruleId, action }) => {
          const refusal =
            action.kind === 'post-to-thread' &&
            deps.ruleChatRefusal?.(action.threadId);
          return refusal ? [[ruleId, refusal] as const] : [];
        }),
      );
      const data: AutomationRuleList = {
        ...(teamRuns ? { teamRuns } : {}),
        ...(Object.keys(chatRefusals).length ? { chatRefusals } : {}),
        configurationFingerprint:
          automationConfigurationFingerprint(configuration),
        rules: configuration.rules,
      };
      return c.json({ success: true, data });
    }),
  );

  app.post('/rules', (c) =>
    guard(c, 'mutation', async (operator) => {
      const raw = await body(c.req.raw);
      const sourceId = parse(
        z.object({ sourceId: id }).passthrough(),
        raw,
      ).sourceId;
      const { sourceId: _sourceId, ...rest } = raw as Record<string, unknown>;
      const rule = parseRule(rest);
      assertGitHubNewItemsEnabled(rule.match.type, deps.newItemsSetting);
      await assertSteppedEngine(rule);
      const created = await store().createRule(
        { ...rule, sourceId },
        current(operator, true, rule),
      );
      return c.json({ success: true, data: created }, 201);
    }),
  );

  app.put('/rules/:target', (c) =>
    guard(c, 'mutation', async (operator) => {
      const raw = await body(c.req.raw);
      const { expectedFingerprint } = parse(
        z.object({ expectedFingerprint: digest }).passthrough(),
        raw,
      );
      const { expectedFingerprint: _fingerprint, ...rest } = raw as Record<
        string,
        unknown
      >;
      const rule = parseRule(rest);
      assertGitHubNewItemsEnabled(rule.match.type, deps.newItemsSetting);
      await assertSteppedEngine(rule);
      const updated = await store().updateRule(
        {
          id: c.req.param('target'),
          expectedFingerprint,
          kinds: ['dispatch-task', 'post-to-thread'],
          rule,
        },
        current(operator, true, rule),
      );
      return c.json({ success: true, data: updated });
    }),
  );

  app.put('/rules/:target/enable', (c) =>
    guard(c, 'mutation', async (operator) => {
      const input = parse(expected, await body(c.req.raw));
      const rule = ruleOf(store().read().rules, c.req.param('target'));
      if (!rule)
        throw new RouteRefusal(
          404,
          'Automation rule not found',
          'automation_not_found',
        );
      if (
        rule.action.kind !== 'dispatch-task' &&
        rule.action.kind !== 'post-to-thread'
      )
        throw new RouteRefusal(
          409,
          'Enable an isolated repair rule from the isolated repair surface.',
          'repair_surface_required',
        );
      assertGitHubNewItemsEnabled(rule.match.type, deps.newItemsSetting);
      await store().setEnabled(
        {
          kind: 'rule',
          id: rule.id,
          expectedFingerprint: input.expectedFingerprint,
          mode: 'live',
        },
        current(operator, true, rule),
      );
      return c.json({ success: true });
    }),
  );

  app.put('/rules/:target/disable', (c) =>
    guard(c, 'maintenance', async (operator) => {
      const input = parse(optionalExpected, await body(c.req.raw));
      const configuration = store().read();
      await store().setEnabled(
        {
          kind: 'rule',
          id: c.req.param('target'),
          expectedFingerprint:
            input.expectedFingerprint ??
            automationConfigurationFingerprint(configuration),
          mode: 'off',
        },
        current(operator, false),
      );
      return c.json({ success: true });
    }),
  );

  app.delete('/rules/:target', (c) =>
    guard(c, 'maintenance', async (operator) => {
      await store().deleteRule(
        {
          id: c.req.param('target'),
          kinds: ['dispatch-task', 'post-to-thread'],
        },
        current(operator, false),
      );
      return c.json({ success: true });
    }),
  );

  app.get('/episodes', (c) =>
    guard(c, 'read', async () => {
      const limit = parseLimit(c.req.query('limit'));
      if (limit === undefined)
        throw new RouteRefusal(
          400,
          `limit must be an integer from 1 to ${AUTOMATION_DELIVERIES_MAX_LIMIT}`,
        );
      if (!deps.listOpenEpisodes)
        throw new RouteRefusal(404, 'Automations not found');
      return c.json({
        success: true,
        data: {
          episodes: deps.listOpenEpisodes(limit),
          ...(() => {
            const unavailable = deps.actionsUnavailable?.();
            return unavailable ? { actionsUnavailable: unavailable } : {};
          })(),
        },
      });
    }),
  );

  app.post('/episodes/:target/retry', (c) =>
    guard(c, 'mutation', async (operator) => {
      const target = parseEpisodeTarget(c.req.param('target'));
      if (!target) throw new RouteRefusal(400, 'Invalid episode target');
      if (!deps.retryEpisode)
        throw new RouteRefusal(404, 'Automations not found');
      await operator?.assertCurrent();
      const outcome = deps.retryEpisode(target.ruleId, target.episodeId);
      if (outcome.kind !== 'retried') {
        const refusal = RETRY_REFUSALS[outcome.kind];
        throw new RouteRefusal(
          refusal.status,
          refusal.message,
          outcome.kind === 'not-found' ? 'automation_not_found' : outcome.kind,
        );
      }
      return c.json({
        success: true,
        data: {
          ruleId: outcome.intent.ruleId,
          episodeId: outcome.intent.episodeId,
          retry: outcome.intent.retry ?? 0,
        },
      });
    }),
  );

  app.post('/runs/:target/answer', (c) =>
    guard(c, 'answer', async (operator, reviewer) => {
      const target = c.req.param('target');
      if (!digest.safeParse(target).success)
        throw new RouteRefusal(400, 'Invalid automation run');
      const raw = await body(c.req.raw);
      // A choice id alone does not say which question it answers: an answer
      // that names no wait is refused with its own code, before anything
      // else is read from it.
      if (
        !raw ||
        typeof raw !== 'object' ||
        (raw as { waitId?: unknown }).waitId === undefined
      )
        throw new RouteRefusal(
          400,
          'An answer names the question it answers. Nothing was recorded.',
          'automation_step_wait_required',
        );
      const input = parse(stepAnswer, raw);
      if (!deps.answerStep)
        throw new RouteRefusal(404, 'Automations not found');
      // Re-proved here, immediately before the choice is recorded.
      await operator?.assertCurrent();
      const reviewerId = reviewer?.current() ? reviewer.principalId : undefined;
      if (!operator && !reviewerId)
        throw new RouteRefusal(
          403,
          ANSWER_REFUSALS['reviewer-required'].message,
          'reviewer-required',
        );
      const outcome = await deps.answerStep({
        intentId: target,
        waitId: input.waitId,
        choiceId: input.choiceId,
        ...(operator ? { principalId: operator.id } : {}),
        ...(reviewerId ? { reviewerId } : {}),
      });
      if (outcome.kind !== 'answered') {
        const refusal = ANSWER_REFUSALS[outcome.kind];
        throw new RouteRefusal(
          refusal.status,
          refusal.message,
          outcome.kind === 'not-found'
            ? 'automation_not_found'
            : outcome.kind === 'preview-disabled'
              ? 'setting_disabled'
              : outcome.kind === 'stale-wait'
                ? 'automation_step_wait_stale'
                : outcome.kind,
        );
      }
      return c.json({ success: true, data: outcome.result });
    }),
  );

  return app;
}
