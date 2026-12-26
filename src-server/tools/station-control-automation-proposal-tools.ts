/**
 * #4830: an agent proposes Automation sources and rules; a person confirms.
 *
 * - `propose_automation_source`: ask the person to add a GitHub source that
 *   polls a repository for the events its rules watch.
 * - `propose_automation_rule`: ask the person to add a rule that opens a
 *   Task for an Agent when a matching GitHub event arrives.
 * - `list_automation_proposals`: this chat's proposals and what became of
 *   them (a confirmed source's id is what a later rule names).
 *
 * The person sees a card in this chat with Station's plain description and
 * confirms or declines it; nothing is created before they confirm. Authority
 * never comes from arguments: the REST side
 * (`routes/orchestration/automation-proposals.ts`) reads the chat from the
 * verified caller and refuses anything wider than the chat could do itself.
 * Loaded by the stdio station-control child too, so it imports nothing from
 * Station's services: it speaks REST (`api`).
 */
import {
  AUTOMATION_EVENT_FIELDS,
  AUTOMATION_EVENT_TYPES,
  AUTOMATION_EXECUTION_LIMITS,
  AUTOMATION_PROPOSAL_LIMITS,
} from '@kontourai/station-contracts/automation';
import { z } from 'zod';
import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import { api, jsonToolResult } from './station-control-shared.js';

const PROPOSALS_PATH =
  '/api/orchestration/station-control/automation-proposals';

const grantSchema = z.object({
  projectId: z.string().min(1).describe('The Project id (not its slug).'),
  agentId: z.string().min(1).describe('The Agent slug.'),
  actions: z.array(z.enum(['dispatch-task', 'post-to-thread'])).min(1),
});

/** A type's fields, its own prefix written once: `issue.{id, number}`. */
const fields = (type: (typeof AUTOMATION_EVENT_TYPES)[number]) => {
  const [, ...own] = AUTOMATION_EVENT_FIELDS[type];
  const prefix = own[0]?.split('.')[0] ?? '';
  return `${prefix}.{${own.map((field) => field.slice(prefix.length + 1)).join(', ')}}`;
};

const matcherSchema = z.object({
  type: z
    .enum(AUTOMATION_EVENT_TYPES)
    .describe(
      `All events support repository. Other fields by type: github.workflow_run.completed: ${AUTOMATION_EVENT_FIELDS['github.workflow_run.completed'].slice(1).join(', ')}; github.issue.opened: ${fields('github.issue.opened')}; github.pull_request.opened: ${fields('github.pull_request.opened')}. Opened events require github-poll and the new item triggers preview.`,
    ),
  where: z
    .record(z.string(), z.union([z.string(), z.array(z.string())]))
    .describe(
      'Exact-match conditions on the type\'s fields; repository ignores ASCII case. For example, {"workflow.path": ".github/workflows/ci.yml", "run.conclusion": ["failure", "timed_out"]}. Only same-repository runs can have run.head_branch. An opened type must name its author_association, e.g. ["OWNER","MEMBER","COLLABORATOR"]; other values admit outside authors.',
    ),
});

/** An episode closes on a later workflow run. */
const closeOnSchema = z.object({
  type: z.literal('github.workflow_run.completed'),
  where: z
    .record(z.string(), z.union([z.string(), z.array(z.string())]))
    .describe('As match.where.'),
});

const rationale = z
  .string()
  .min(1)
  .max(AUTOMATION_PROPOSAL_LIMITS.maxRationaleLength)
  .optional()
  .describe('One line on why, shown to the person.');

const proposalBudgetSchema = z.object({
  maxTurns: z
    .number()
    .int()
    .min(1)
    .max(AUTOMATION_EXECUTION_LIMITS.maxBudget.maxTurns),
  maxTokens: z
    .number()
    .int()
    .min(1)
    .max(AUTOMATION_EXECUTION_LIMITS.maxBudget.maxTokens),
  maxWallRuntimeMs: z
    .number()
    .int()
    .min(1)
    .max(AUTOMATION_EXECUTION_LIMITS.maxBudget.maxWallRuntimeMs),
});

export function registerAutomationProposalTools(
  registry: StationControlToolRegistry,
) {
  registry.tool(
    'propose_automation_source',
    `Propose a disabled GitHub source for human confirmation. Poll without stored credentials or use signed webhooks with a Station-managed secret. Grant only Project/Agent pairs this chat can start. Use list_automation_proposals for confirmed IDs. Limit ${AUTOMATION_PROPOSAL_LIMITS.maxOpenPerConversation} pending.`,
    {
      kind: z.enum(['github-poll', 'github-webhook']),
      name: z.string().min(1).max(AUTOMATION_EXECUTION_LIMITS.maxNameLength),
      repository: z.string().min(1).describe('owner/repo'),
      pollIntervalMs: z
        .number()
        .int()
        .optional()
        .describe(
          `For github-poll only. Between ${AUTOMATION_EXECUTION_LIMITS.minPollIntervalMs} and ${AUTOMATION_EXECUTION_LIMITS.maxPollIntervalMs}; default ${AUTOMATION_EXECUTION_LIMITS.defaultPollIntervalMs}.`,
        ),
      grants: z.array(grantSchema).optional(),
      rationale,
    },
    async (args) =>
      jsonToolResult(
        await api(`${PROPOSALS_PATH}/sources`, {
          method: 'POST',
          body: JSON.stringify(args),
        }),
      ),
  );

  registry.tool(
    'propose_automation_rule',
    'Propose a GitHub rule to open a Task or post to a thread. Requires human confirmation and observes until set live. Supply sourceId or sourceProposalId (confirm source first). Use a granted Project/Agent pair this chat can start. Tool calls require approval.',
    {
      name: z.string().min(1).max(AUTOMATION_EXECUTION_LIMITS.maxNameLength),
      sourceId: z.string().min(1).optional(),
      sourceProposalId: z.string().min(1).optional(),
      match: matcherSchema,
      episode: z
        .object({
          keyFields: z.array(z.string()),
          closeOn: closeOnSchema.optional(),
          maxAttempts: z
            .number()
            .int()
            .min(1)
            .max(AUTOMATION_EXECUTION_LIMITS.maxEpisodeAttempts),
        })
        .optional()
        .describe(
          'Workflow runs only. Group recurring failures: one Task per episode until closeOn matches.',
        ),
      action: z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('dispatch-task'),
          projectId: z.string().min(1),
          agentId: z.string().min(1),
          instructions: z
            .string()
            .min(1)
            .max(AUTOMATION_EXECUTION_LIMITS.maxInstructionsLength),
          budget: proposalBudgetSchema,
          steps: z
            .array(
              z.object({
                id: z.string().min(1).describe('A short lowercase slug.'),
                instructions: z
                  .string()
                  .min(1)
                  .max(AUTOMATION_EXECUTION_LIMITS.maxInstructionsLength),
                ask: z
                  .object({
                    question: z
                      .string()
                      .min(1)
                      .max(AUTOMATION_EXECUTION_LIMITS.maxStepQuestionLength),
                    choices: z
                      .array(
                        z.object({
                          id: z.string().min(1),
                          label: z
                            .string()
                            .min(1)
                            .max(
                              AUTOMATION_EXECUTION_LIMITS.maxStepChoiceLabelLength,
                            ),
                          next: z.enum(['continue', 'stop']),
                        }),
                      )
                      .min(1)
                      .max(AUTOMATION_EXECUTION_LIMITS.maxStepChoices),
                  })
                  .optional(),
              }),
            )
            .min(2)
            .max(AUTOMATION_EXECUTION_LIMITS.maxSteps)
            .optional()
            .describe(
              'Requires Automation steps preview. Every step except the last needs ask. Only continue advances. Allow at least one turn per step.',
            ),
        }),
        z.object({
          kind: z.literal('post-to-thread'),
          projectId: z.string().min(1),
          agentId: z.string().min(1),
          threadId: z
            .string()
            .min(1)
            .max(AUTOMATION_EXECUTION_LIMITS.maxIdLength)
            .describe(
              'Existing persistent conversation/thread id to post alerts into.',
            ),
          instructions: z
            .string()
            .min(1)
            .max(AUTOMATION_EXECUTION_LIMITS.maxInstructionsLength),
          closeMessage: z
            .string()
            .min(1)
            .max(AUTOMATION_EXECUTION_LIMITS.maxInstructionsLength)
            .optional()
            .describe(
              'Optional message posted in-place when episode.closeOn fires.',
            ),
          budget: proposalBudgetSchema,
        }),
      ]),
      rateLimit: z.object({
        maxStartsPerHour: z
          .number()
          .int()
          .min(1)
          .max(AUTOMATION_EXECUTION_LIMITS.maxStartsPerHour),
      }),
      rationale,
    },
    async (args) =>
      jsonToolResult(
        await api(`${PROPOSALS_PATH}/rules`, {
          method: 'POST',
          body: JSON.stringify(args),
        }),
      ),
  );

  registry.tool(
    'list_automation_proposals',
    "List this chat's Automation proposals, newest first, with their state (open, confirmed, declined) and, once confirmed, the created source or rule id.",
    {},
    async () => jsonToolResult(await api(PROPOSALS_PATH)),
  );
}
