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
  actions: z
    .array(z.enum(['dispatch-task', 'post-to-thread']))
    .min(1)
    .describe('Only dispatch-task or post-to-thread may be proposed.'),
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
    `Ask the person to add an Automation source for a GitHub repository: either \`github-poll\` (polls GitHub with no stored credential) or \`github-webhook\` (receives signed \`X-Hub-Signature-256\` webhooks; Station generates the secret locally upon confirmation and never exposes it to agents). They see a card in this chat describing what it watches and which agents its rules may start; nothing is created until they confirm, and it starts disabled unless they turn it on. Grants may name only dispatch-task or post-to-thread, for Project/Agent pairs this chat could start work for itself. Returns the proposal id; once confirmed, list_automation_proposals shows the created source id. At most ${AUTOMATION_PROPOSAL_LIMITS.maxOpenPerConversation} waiting at once.`,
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
    'Ask the person to add an Automation rule: when a matching GitHub event arrives on a source, open a Task for an Agent with your instructions. They see a card in this chat describing what it watches, what it opens, which agent it wakes and with what limits; nothing is created until they confirm, and it starts observing (recording, never acting) unless they set it live. Name an existing sourceId, or the sourceProposalId of a source this chat proposed (confirm order: source first). It always asks before tool calls and never has full access; the Project/Agent must be one this chat could start work for itself, and the source must grant it.',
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
              'Optional ordered steps. Only with the Automation steps preview on at this Station: while it is off, a proposal that names steps is refused. Every step but the last needs ask: the Task stops there and a person chooses; only a continue choice starts the next step. The last step has no ask. budget.maxTurns must be at least the number of steps.',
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
