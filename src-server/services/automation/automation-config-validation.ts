/**
 * Strict structural validation for the Automation configuration file.
 *
 * Every object is checked against an exact key set, so an unknown field is a
 * problem rather than something silently ignored: a hand-edited file that
 * spells a field wrong must not quietly lose a restriction. Matchers accept
 * only exact string values (or lists of them); any other shape is refused,
 * which is how a regex or expression form is kept out.
 *
 * This module returns problems and never throws, so the store decides how a
 * problem is reported (fail closed on read, refuse on write).
 */

import {
  AUTOMATION_ACTION_KINDS,
  AUTOMATION_EVENT_FIELDS,
  AUTOMATION_EXECUTION_LIMITS,
  AUTOMATION_RULE_MODES,
  AUTOMATION_SCHEMA_VERSION,
  type AutomationAction,
  type AutomationEventType,
  type AutomationRule,
  type AutomationSource,
  GITHUB_NEW_ITEM_EVENTS,
  isAutomationEventType,
  isGitHubNewItemEventType,
} from '@kontourai/station-contracts/automation';
import { z } from 'zod';
import { isRecord } from '../../utils/is-record.js';

const LIMITS = AUTOMATION_EXECUTION_LIMITS;

/** `owner/repo` as GitHub spells it; no path segments, no wildcards. */
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const CONFIG_KEYS = ['schemaVersion', 'sources', 'rules'] as const;
const SOURCE_BASE_KEYS = [
  'id',
  'kind',
  'name',
  'repository',
  'enabled',
  'revokedAt',
  'grants',
] as const;
const SOURCE_KIND_KEYS = {
  'github-poll': ['credentialSecretBinding', 'pollIntervalMs'],
  'github-webhook': ['secret'],
} as const;
const GRANT_KEYS = ['projectId', 'agentId', 'actions'] as const;
const RULE_KEYS = [
  'id',
  'name',
  'mode',
  'sourceId',
  'match',
  'episode',
  'action',
  'rateLimit',
] as const;
const MATCHER_KEYS = ['type', 'where'] as const;
const EPISODE_KEYS = [
  'keyFields',
  'closeOn',
  'maxAttempts',
  'recurringTaskId',
  'completeOnRecovery',
] as const;
const DISPATCH_KEYS = [
  'kind',
  'projectId',
  'agentId',
  'instructions',
  'approvalMode',
  'budget',
  'steps',
  'responsibility',
] as const;
const STEP_KEYS = ['id', 'instructions', 'ask'] as const;
const STEP_ASK_KEYS = ['question', 'choices'] as const;
const STEP_CHOICE_KEYS = ['id', 'label', 'next'] as const;
/** A step id or choice id: a short lowercase slug. */
const STEP_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BUDGET_KEYS = ['maxTurns', 'maxTokens', 'maxWallRuntimeMs'] as const;
const RATE_LIMIT_KEYS = ['maxStartsPerHour'] as const;

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function boundedName(value: unknown): value is string {
  return nonBlank(value) && value.length <= LIMITS.maxNameLength;
}

/** Ids are bounded and refused at `maxIdLength + 1`, never truncated. */
function boundedId(value: unknown): value is string {
  return nonBlank(value) && value.length <= LIMITS.maxIdLength;
}

function boundedMatcherValue(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= LIMITS.maxMatcherValueLength
  );
}

function boundedInteger(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function unknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
  problems: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) problems.push(`${where}: unknown field ${key}`);
  }
}

const TRUSTED_GITHUB_ASSOCIATIONS = new Set([
  'OWNER',
  'MEMBER',
  'COLLABORATOR',
]);

export function admitsOutsideGitHubAuthors(
  type: unknown,
  where: Readonly<Record<string, unknown>>,
): boolean {
  if (!isGitHubNewItemEventType(type)) return false;
  const associations = where[GITHUB_NEW_ITEM_EVENTS[type].associationField];
  return (Array.isArray(associations) ? associations : [associations]).some(
    (value) =>
      typeof value !== 'string' || !TRUSTED_GITHUB_ASSOCIATIONS.has(value),
  );
}

function fieldsFor(type: AutomationEventType): readonly string[] {
  return AUTOMATION_EVENT_FIELDS[type];
}

function validateGrant(
  value: unknown,
  where: string,
  problems: string[],
): void {
  if (!isRecord(value)) {
    problems.push(`${where}: must be an object`);
    return;
  }
  unknownKeys(value, GRANT_KEYS, where, problems);
  if (!boundedId(value.projectId)) problems.push(`${where}: projectId invalid`);
  if (!boundedId(value.agentId)) problems.push(`${where}: agentId invalid`);
  if (!Array.isArray(value.actions)) {
    problems.push(`${where}: actions must be a list`);
    return;
  }
  const seen = new Set<unknown>();
  for (const action of value.actions) {
    if (!(AUTOMATION_ACTION_KINDS as readonly unknown[]).includes(action)) {
      problems.push(`${where}: unknown action ${String(action)}`);
    }
    if (seen.has(action)) problems.push(`${where}: duplicate action`);
    seen.add(action);
  }
}

function validateSource(
  value: unknown,
  where: string,
  problems: string[],
): void {
  if (!isRecord(value)) {
    problems.push(`${where}: must be an object`);
    return;
  }
  const kind = value.kind;
  if (kind !== 'github-poll' && kind !== 'github-webhook') {
    problems.push(`${where}: unknown source kind`);
    return;
  }
  unknownKeys(
    value,
    [...SOURCE_BASE_KEYS, ...SOURCE_KIND_KEYS[kind]],
    where,
    problems,
  );
  if (!boundedId(value.id)) problems.push(`${where}: id invalid`);
  if (!boundedName(value.name)) problems.push(`${where}: name invalid`);
  if (
    typeof value.repository !== 'string' ||
    value.repository.length > LIMITS.maxRepositoryLength ||
    !REPOSITORY_PATTERN.test(value.repository)
  ) {
    problems.push(`${where}: repository must be owner/repo`);
  }
  if (typeof value.enabled !== 'boolean') {
    problems.push(`${where}: enabled must be a boolean`);
  }
  if (value.revokedAt !== undefined && !boundedId(value.revokedAt)) {
    problems.push(`${where}: revokedAt invalid`);
  }
  if (value.grants !== undefined) {
    if (!Array.isArray(value.grants)) {
      problems.push(`${where}: grants must be a list`);
    } else if (value.grants.length > LIMITS.maxGrantsPerSource) {
      problems.push(`${where}: too many grants`);
    } else {
      value.grants.forEach((grant, index) =>
        validateGrant(grant, `${where}.grants[${index}]`, problems),
      );
    }
  }
  if (kind === 'github-webhook') {
    if (
      typeof value.secret !== 'string' ||
      value.secret.length < LIMITS.minWebhookSecretLength ||
      value.secret.length > LIMITS.maxWebhookSecretLength
    ) {
      problems.push(
        `${where}: secret must be ${LIMITS.minWebhookSecretLength} to ${LIMITS.maxWebhookSecretLength} characters`,
      );
    }
  } else {
    if (
      value.credentialSecretBinding !== undefined &&
      !boundedId(value.credentialSecretBinding)
    ) {
      problems.push(`${where}: credentialSecretBinding invalid`);
    }
    if (
      value.pollIntervalMs !== undefined &&
      !boundedInteger(
        value.pollIntervalMs,
        LIMITS.minPollIntervalMs,
        LIMITS.maxPollIntervalMs,
      )
    ) {
      problems.push(`${where}: pollIntervalMs out of range`);
    }
  }
}

/** Returns the matcher's event type when it is well-formed. */
function validateMatcher(
  value: unknown,
  where: string,
  problems: string[],
): AutomationEventType | undefined {
  if (!isRecord(value)) {
    problems.push(`${where}: must be an object`);
    return undefined;
  }
  unknownKeys(value, MATCHER_KEYS, where, problems);
  if (!isAutomationEventType(value.type)) {
    problems.push(`${where}: unknown event type`);
    return undefined;
  }
  const fields = fieldsFor(value.type);
  if (!isRecord(value.where)) {
    problems.push(`${where}.where: must be an object`);
    return value.type;
  }
  // An empty `where` would match every event of its type; refuse it so a
  // rule always states what it is for.
  if (Object.keys(value.where).length === 0) {
    problems.push(`${where}.where: must name at least one field`);
  }
  for (const [field, expected] of Object.entries(value.where)) {
    if (!fields.includes(field)) {
      problems.push(`${where}.where: unknown field ${field}`);
      continue;
    }
    // Exact equality only: a bounded string, or a non-empty list of them.
    // Event fields are strings (numbers arrive canonicalized), so a number
    // here is refused rather than compared loosely.
    if (boundedMatcherValue(expected)) continue;
    if (
      Array.isArray(expected) &&
      expected.length > 0 &&
      expected.length <= LIMITS.maxMatcherValues &&
      expected.every(boundedMatcherValue)
    ) {
      continue;
    }
    problems.push(`${where}.where.${field}: must be an exact string or list`);
  }
  return value.type;
}

function validateEpisode(
  value: unknown,
  type: AutomationEventType | undefined,
  where: string,
  problems: string[],
): void {
  if (!isRecord(value)) {
    problems.push(`${where}: must be an object`);
    return;
  }
  unknownKeys(value, EPISODE_KEYS, where, problems);
  if (
    !Array.isArray(value.keyFields) ||
    value.keyFields.length === 0 ||
    value.keyFields.length > LIMITS.maxEpisodeKeyFields ||
    new Set(value.keyFields).size !== value.keyFields.length
  ) {
    problems.push(
      `${where}: keyFields must be a non-empty list of unique fields`,
    );
  } else if (type) {
    const fields = fieldsFor(type);
    for (const field of value.keyFields) {
      if (typeof field !== 'string' || !fields.includes(field)) {
        problems.push(`${where}: unknown key field ${String(field)}`);
      }
    }
  }
  if (value.closeOn !== undefined) {
    const closeType = validateMatcher(
      value.closeOn,
      `${where}.closeOn`,
      problems,
    );
    if (closeType && type && closeType !== type) {
      problems.push(`${where}.closeOn: must match the rule's event type`);
    }
  }
  if (!boundedInteger(value.maxAttempts, 1, LIMITS.maxEpisodeAttempts)) {
    problems.push(`${where}: maxAttempts out of range`);
  }
}

function stepId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= LIMITS.maxStepIdLength &&
    STEP_ID_PATTERN.test(value)
  );
}

/**
 * #5869: a fixed linear list. Every step but the last asks a person; the
 * last ends the run, so it cannot. A question offers one to
 * `maxStepChoices` choices, at least one of which continues.
 */
function validateSteps(
  value: unknown,
  maxTurns: unknown,
  where: string,
  problems: string[],
): void {
  if (
    !Array.isArray(value) ||
    value.length < 2 ||
    value.length > LIMITS.maxSteps
  ) {
    problems.push(`${where}: must list 2 to ${LIMITS.maxSteps} steps`);
    return;
  }
  // Each step is at least one turn of the one budget.
  if (typeof maxTurns === 'number' && value.length > maxTurns)
    problems.push(`${where}: more steps than budget.maxTurns`);
  const ids = new Set<unknown>();
  value.forEach((step: unknown, index) => {
    const at = `${where}[${index}]`;
    if (!isRecord(step)) {
      problems.push(`${at}: must be an object`);
      return;
    }
    unknownKeys(step, STEP_KEYS, at, problems);
    if (!stepId(step.id)) problems.push(`${at}: id invalid`);
    if (ids.has(step.id)) problems.push(`${at}: duplicate id`);
    ids.add(step.id);
    if (
      !nonBlank(step.instructions) ||
      step.instructions.length > LIMITS.maxInstructionsLength
    )
      problems.push(`${at}: instructions invalid`);
    const last = index === value.length - 1;
    if (last) {
      if (step.ask !== undefined)
        problems.push(`${at}: the last step cannot ask`);
      return;
    }
    const ask = step.ask;
    if (!isRecord(ask)) {
      problems.push(`${at}: every step but the last needs ask`);
      return;
    }
    unknownKeys(ask, STEP_ASK_KEYS, `${at}.ask`, problems);
    if (
      !nonBlank(ask.question) ||
      ask.question.length > LIMITS.maxStepQuestionLength
    )
      problems.push(`${at}.ask: question invalid`);
    if (
      !Array.isArray(ask.choices) ||
      ask.choices.length === 0 ||
      ask.choices.length > LIMITS.maxStepChoices
    ) {
      problems.push(
        `${at}.ask: must offer 1 to ${LIMITS.maxStepChoices} choices`,
      );
      return;
    }
    const choiceIds = new Set<unknown>();
    let continues = false;
    ask.choices.forEach((choice: unknown, choiceIndex) => {
      const choiceAt = `${at}.ask.choices[${choiceIndex}]`;
      if (!isRecord(choice)) {
        problems.push(`${choiceAt}: must be an object`);
        return;
      }
      unknownKeys(choice, STEP_CHOICE_KEYS, choiceAt, problems);
      if (!stepId(choice.id)) problems.push(`${choiceAt}: id invalid`);
      if (choiceIds.has(choice.id)) problems.push(`${choiceAt}: duplicate id`);
      choiceIds.add(choice.id);
      if (
        !nonBlank(choice.label) ||
        choice.label.length > LIMITS.maxStepChoiceLabelLength
      )
        problems.push(`${choiceAt}: label invalid`);
      if (choice.next !== 'continue' && choice.next !== 'stop')
        problems.push(`${choiceAt}: next must be continue or stop`);
      if (choice.next === 'continue') continues = true;
    });
    if (!continues) problems.push(`${at}.ask: no choice continues`);
  });
}

const teamMember = z
  .object({
    principalId: z.string().min(1).max(LIMITS.maxIdLength).startsWith('human:'),
    revision: z.number().int().positive().safe(),
  })
  .strict();

export const automationResponsibilitySchema = z
  .object({
    team: z.string().max(LIMITS.maxNameLength).refine(nonBlank),
    portableProjectId: z.string().max(LIMITS.maxIdLength).refine(nonBlank),
    owner: teamMember,
    reviewer: teamMember,
  })
  .strict()
  .refine(
    ({ owner, reviewer }) =>
      owner.principalId !== reviewer.principalId &&
      reviewer.principalId.startsWith('human:deployment:'),
  );

export function isAutomationAction(value: unknown): value is AutomationAction {
  const problems: string[] = [];
  validateAction(value, 'action', problems);
  return problems.length === 0;
}

function validateAction(
  value: unknown,
  where: string,
  problems: string[],
): void {
  if (!isRecord(value)) {
    problems.push(`${where}: must be an object`);
    return;
  }
  // #4513: `notify` was validated but never executed, so it is refused like
  // any other unknown kind instead of being stored as a promise.
  if (value.kind !== 'dispatch-task' && value.kind !== 'isolated-repair') {
    problems.push(`${where}: unknown action kind`);
    return;
  }
  const repair = value.kind === 'isolated-repair';
  unknownKeys(
    value,
    repair
      ? ['kind', 'projectId', 'agentId', 'profileId', 'instructions', 'budget']
      : DISPATCH_KEYS,
    where,
    problems,
  );
  if (repair && !boundedId(value.profileId))
    problems.push(`${where}: profileId invalid`);
  if (!boundedId(value.projectId)) problems.push(`${where}: projectId invalid`);
  if (!boundedId(value.agentId)) problems.push(`${where}: agentId invalid`);
  if (
    !nonBlank(value.instructions) ||
    value.instructions.length > LIMITS.maxInstructionsLength
  ) {
    problems.push(`${where}: instructions invalid`);
  }
  if (
    value.approvalMode !== undefined &&
    value.approvalMode !== 'ask' &&
    value.approvalMode !== 'auto' &&
    value.approvalMode !== 'connection-default'
  ) {
    problems.push(`${where}: approvalMode invalid`);
  }
  const budget = value.budget;
  if (!isRecord(budget)) {
    problems.push(`${where}.budget: required`);
    return;
  }
  if (repair) {
    unknownKeys(
      budget,
      ['maxProviderRequests', 'maxWallRuntimeMs'],
      `${where}.budget`,
      problems,
    );
    if (
      !boundedInteger(budget.maxProviderRequests, 1, 128) ||
      !boundedInteger(budget.maxWallRuntimeMs, 1, 3_600_000)
    )
      problems.push(`${where}.budget: out of range`);
    return;
  }
  unknownKeys(budget, BUDGET_KEYS, `${where}.budget`, problems);
  for (const key of BUDGET_KEYS) {
    if (!boundedInteger(budget[key], 1, LIMITS.maxBudget[key])) {
      problems.push(`${where}.budget.${key}: out of range`);
    }
  }
  if (
    value.responsibility !== undefined &&
    (!value.steps ||
      !automationResponsibilitySchema.safeParse(value.responsibility).success)
  )
    problems.push(
      `${where}: team responsibility requires steps and distinct owner and reviewer memberships`,
    );
  if (value.steps !== undefined) {
    validateSteps(value.steps, budget.maxTurns, `${where}.steps`, problems);
    // #5869: steps run only on engines that answer in text. Those never ask
    // for approval and take no approval mode, so a stepped rule states none.
    if (value.approvalMode !== undefined)
      problems.push(
        `${where}: a rule that runs in steps states no approvalMode; steps run only on engines that answer in text, which never ask for approval`,
      );
  }
}

/**
 * The two-keys rule: the rule's own action must also be granted by its
 * source, by a grant naming the same Project and Agent. This structural check
 * ignores revocation so that revoking a source never invalidates the stored
 * file; {@link sourceGrantsRuleAction} is the run-time answer.
 */
function grantsAction(source: AutomationSource, rule: AutomationRule): boolean {
  const grants = source.grants ?? [];
  const action = rule.action;
  return grants.some(
    (grant) =>
      grant.projectId === action.projectId &&
      grant.agentId === action.agentId &&
      grant.actions.includes(action.kind),
  );
}

/**
 * Whether a source authorizes a rule's action right now. A disabled or
 * revoked source grants nothing. Every dispatch path must ask this, never
 * the stored grant list directly.
 */
export function sourceGrantsRuleAction(
  source: AutomationSource,
  rule: AutomationRule,
): boolean {
  if (!source.enabled || source.revokedAt !== undefined) return false;
  return grantsAction(source, rule);
}

function validateRule(
  value: unknown,
  where: string,
  sources: ReadonlyMap<string, AutomationSource>,
  problems: string[],
): void {
  if (!isRecord(value)) {
    problems.push(`${where}: must be an object`);
    return;
  }
  const before = problems.length;
  unknownKeys(value, RULE_KEYS, where, problems);
  if (!boundedId(value.id)) problems.push(`${where}: id invalid`);
  if (!boundedName(value.name)) problems.push(`${where}: name invalid`);
  // The pre-#4509 `enabled` flag is migrated by the store before this runs,
  // so a stored rule reaching validation must carry `mode`.
  if (
    typeof value.mode !== 'string' ||
    !(AUTOMATION_RULE_MODES as readonly string[]).includes(value.mode)
  ) {
    problems.push(`${where}: mode must be one of off, observe, live`);
  }
  const type = validateMatcher(value.match, `${where}.match`, problems);
  if (isGitHubNewItemEventType(type)) {
    if (value.episode !== undefined)
      problems.push(
        `${where}: new GitHub item rules cannot have an episode policy`,
      );
    if (
      !isRecord(value.match) ||
      !isRecord(value.match.where) ||
      !Object.hasOwn(
        value.match.where,
        GITHUB_NEW_ITEM_EVENTS[type].associationField,
      )
    )
      problems.push(
        `${where}.match.where: ${GITHUB_NEW_ITEM_EVENTS[type].associationField} is required`,
      );
    if (
      isRecord(value.match) &&
      isRecord(value.match.where) &&
      admitsOutsideGitHubAuthors(type, value.match.where) &&
      isRecord(value.action) &&
      value.action.approvalMode !== undefined &&
      value.action.approvalMode !== 'ask'
    )
      problems.push(
        `${where}: rules that admit outside GitHub authors require approvalMode ask`,
      );
  } else if (value.episode !== undefined) {
    validateEpisode(value.episode, type, `${where}.episode`, problems);
  }
  validateAction(value.action, `${where}.action`, problems);
  if (
    isRecord(value.action) &&
    value.action.responsibility !== undefined &&
    isRecord(value.episode) &&
    value.episode.completeOnRecovery === true
  )
    problems.push(
      `${where}: a team run requires human review and cannot complete on recovery`,
    );
  if (
    isRecord(value.episode) &&
    value.episode.completeOnRecovery !== undefined &&
    (typeof value.episode.completeOnRecovery !== 'boolean' ||
      !boundedId(value.episode.recurringTaskId))
  )
    problems.push(
      `${where}.episode.completeOnRecovery requires a standing Task and a boolean value`,
    );
  if (isRecord(value.episode) && value.episode.recurringTaskId !== undefined) {
    if (
      !boundedId(value.episode.recurringTaskId) ||
      !value.episode.closeOn ||
      !isRecord(value.action) ||
      value.action.kind !== 'dispatch-task'
    )
      problems.push(
        `${where}.episode.recurringTaskId requires a Task id, a close matcher and a dispatch-task action`,
      );
  }
  if (
    isRecord(value.action) &&
    value.action.kind === 'isolated-repair' &&
    value.episode === undefined
  )
    problems.push(`${where}: isolated repairs require an episode policy`);
  if (!isRecord(value.rateLimit)) {
    problems.push(`${where}.rateLimit: required`);
  } else {
    unknownKeys(
      value.rateLimit,
      RATE_LIMIT_KEYS,
      `${where}.rateLimit`,
      problems,
    );
    if (
      !boundedInteger(
        value.rateLimit.maxStartsPerHour,
        1,
        LIMITS.maxStartsPerHour,
      )
    ) {
      problems.push(`${where}.rateLimit.maxStartsPerHour: out of range`);
    }
  }
  const source =
    typeof value.sourceId === 'string'
      ? sources.get(value.sourceId)
      : undefined;
  if (!source) {
    problems.push(`${where}: sourceId does not name a source`);
    return;
  }
  if (isGitHubNewItemEventType(type) && source.kind !== 'github-poll')
    problems.push(
      `${where}: new GitHub item rules require a github-poll source`,
    );
  // Only a shape-valid rule is checked against its source's grants.
  if (
    problems.length === before &&
    !grantsAction(source, value as AutomationRule)
  ) {
    problems.push(`${where}: action is not granted by source ${source.id}`);
  }
}

/** Every problem with a candidate configuration; empty means valid. */
export function automationConfigurationProblems(value: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(value)) return ['configuration must be an object'];
  unknownKeys(value, CONFIG_KEYS, 'configuration', problems);
  if (value.schemaVersion !== AUTOMATION_SCHEMA_VERSION) {
    problems.push('configuration: unsupported schemaVersion');
  }
  if (!Array.isArray(value.sources) || !Array.isArray(value.rules)) {
    problems.push('configuration: sources and rules must be lists');
    return problems;
  }
  if (value.sources.length > LIMITS.maxSources) {
    problems.push('configuration: too many sources');
  }
  if (value.rules.length > LIMITS.maxRules) {
    problems.push('configuration: too many rules');
  }
  const sources = new Map<string, AutomationSource>();
  value.sources.forEach((source, index) => {
    const where = `sources[${index}]`;
    const before = problems.length;
    validateSource(source, where, problems);
    if (problems.length !== before) return;
    const valid = source as AutomationSource;
    if (sources.has(valid.id)) problems.push(`${where}: duplicate id`);
    sources.set(valid.id, valid);
  });
  const ruleIds = new Set<string>();
  value.rules.forEach((rule, index) => {
    const where = `rules[${index}]`;
    validateRule(rule, where, sources, problems);
    if (isRecord(rule) && typeof rule.id === 'string') {
      if (ruleIds.has(rule.id)) problems.push(`${where}: duplicate id`);
      ruleIds.add(rule.id);
    }
  });
  return problems;
}
