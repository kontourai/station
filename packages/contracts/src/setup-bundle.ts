import type { AgentSpec, AgentTools } from './agent.js';
import { CLEAN_ID_PATTERN } from './agent-identity.js';
import type { LayoutConfig } from './layout.js';
import { LAYOUT_TYPE_REGISTRY_KEYS } from './layout.js';
import type { ProjectConfig } from './project.js';
import {
  PROJECT_GOAL_MAX_CHARS,
  PROJECT_INSTRUCTIONS_MAX_CHARS,
} from './project-session-context.js';
import type {
  SchedulerAutomationTarget,
  SchedulerJob,
  SchedulerSchedule,
} from './scheduler.js';
import { isSchedulerJobDisplayName } from './scheduler.js';
import type { SerializableSkill } from './skill-markdown.js';

export const SETUP_BUNDLE_SUFFIX = '.station-setup.json';
export const SETUP_BUNDLE_MAX_BYTES = 1024 * 1024;
export const SETUP_BUNDLE_API_PATH = '/api/setup-bundles';
const MAX_ENTRIES = 64;

export interface SetupBundleLayout
  extends Pick<LayoutConfig, 'slug' | 'name' | 'description'> {
  type: 'custom' | (typeof LAYOUT_TYPE_REGISTRY_KEYS)[number];
}

export interface SetupBundleProject
  extends Pick<
    ProjectConfig,
    'slug' | 'name' | 'description' | 'goal' | 'agents'
  > {
  starterBrief?: ProjectConfig['instructions'];
  layouts?: SetupBundleLayout[];
}

export interface SetupBundleAgent
  extends Pick<
    AgentSpec,
    'name' | 'description' | 'prompt' | 'model' | 'project' | 'skills'
  > {
  slug: string;
  tools?: AgentTools['available'];
}

export type SetupBundleSkill = Pick<
  SerializableSkill,
  'name' | 'description' | 'body' | 'category' | 'tags'
>;

export interface SetupBundleSchedule
  extends Pick<SchedulerJob, 'name' | 'displayName' | 'prompt' | 'agent'> {
  schedule: Exclude<SchedulerSchedule, { kind: 'at' }>;
  target?: Omit<
    Extract<SchedulerAutomationTarget, { kind: 'dedicated' }>,
    'conversationId'
  >;
}

export interface SetupBundle {
  schemaVersion: 1;
  kind: 'station.setup-bundle';
  metadata: { name: string; description?: string; createdAt: string };
  projects: SetupBundleProject[];
  agents: SetupBundleAgent[];
  skills: SetupBundleSkill[];
  schedules: SetupBundleSchedule[];
}

export type SetupBundleExportOptions = Pick<
  SetupBundle['metadata'],
  'name' | 'description'
> &
  Partial<Record<'projects' | 'agents' | 'skills' | 'schedules', string[]>>;

export type SetupBundleConflictPolicy = 'skip' | 'overwrite';

export interface SetupBundlePlanEntry {
  kind: 'project' | 'layout' | 'agent' | 'skill' | 'schedule';
  name: string;
  project?: string;
  availableTools?: string[];
  brief?: {
    name?: string;
    goal?: string;
    instructions?: string;
    replaces: boolean;
  };
  action: 'create' | 'skip-existing' | 'overwrite' | 'conflict';
  reason?: string;
}

export interface SetupBundlePlan {
  digest: string;
  entries: SetupBundlePlanEntry[];
  warnings: string[];
}

type Check = (value: unknown) => boolean;
type Fields<T> = { [K in keyof T]-?: Check };

function hasOwnKey(value: object, key: string): boolean {
  return Object.getOwnPropertyDescriptor(value, key) !== undefined;
}

function closed<T>(fields: Fields<T>): Check {
  const shape: Record<string, Check> = fields;
  return (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return false;
    const record = value as Record<string, unknown>;
    return (
      Object.keys(record).every((key) => hasOwnKey(shape, key)) &&
      Object.entries(shape).every(([key, check]) =>
        check(hasOwnKey(record, key) ? record[key] : undefined),
      )
    );
  };
}

const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
const text =
  (max: number, blank = false): Check =>
  (value) =>
    typeof value === 'string' &&
    value.length <= max &&
    !value.includes('\0') &&
    (blank || value.trim() !== '');
const list =
  (check: Check): Check =>
  (value) =>
    Array.isArray(value) && value.length <= MAX_ENTRIES && value.every(check);
const id: Check = (value) =>
  typeof value === 'string' && CLEAN_ID_PATTERN.test(value);
const name = text(128);
const description = optional(text(4096, true));
const prompt = text(64 * 1024);
const layout = closed<SetupBundleLayout>({
  slug: name,
  name,
  description,
  type: (value) =>
    value === 'custom' ||
    LAYOUT_TYPE_REGISTRY_KEYS.some((type) => type === value),
});
const project = closed<SetupBundleProject>({
  slug: name,
  name,
  description,
  goal: optional(
    (value) =>
      typeof value === 'string' &&
      text(PROJECT_GOAL_MAX_CHARS, true)(value) &&
      !/[\r\n]/.test(value),
  ),
  starterBrief: optional(text(PROJECT_INSTRUCTIONS_MAX_CHARS, true)),
  agents: optional(list(id)),
  layouts: optional(list(layout)),
});
const agent = closed<SetupBundleAgent>({
  slug: id,
  name,
  description,
  prompt,
  model: optional(name),
  project: optional(name),
  skills: optional(list(name)),
  tools: optional(
    list(
      (value) =>
        typeof value === 'string' &&
        /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value),
    ),
  ),
});
const skill = closed<SetupBundleSkill>({
  name,
  description,
  body: text(256 * 1024, true),
  category: optional(name),
  tags: optional(list(name)),
});
const cron = closed<Extract<SchedulerSchedule, { kind: 'cron' }>>({
  kind: (value) => value === 'cron',
  expr: name,
  timezone: optional(name),
});
const interval = closed<Extract<SchedulerSchedule, { kind: 'every' }>>({
  kind: (value) => value === 'every',
  everyMs: (value) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0,
});
const schedule = closed<SetupBundleSchedule>({
  name,
  displayName: optional(
    (value) => typeof value === 'string' && isSchedulerJobDisplayName(value),
  ),
  prompt,
  agent: optional(id),
  schedule: (value) => cron(value) || interval(value),
  target: optional(
    closed<NonNullable<SetupBundleSchedule['target']>>({
      kind: (value) => value === 'dedicated',
      agent: id,
      workspace: optional(
        closed<
          NonNullable<NonNullable<SetupBundleSchedule['target']>['workspace']>
        >({
          kind: (value) => value === 'project',
          projectSlug: name,
        }),
      ),
    }),
  ),
});
const bundle = closed<SetupBundle>({
  schemaVersion: (value) => value === 1,
  kind: (value) => value === 'station.setup-bundle',
  metadata: closed<SetupBundle['metadata']>({
    name,
    description,
    createdAt: (value) =>
      typeof value === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
  }),
  projects: list(project),
  agents: list(agent),
  skills: list(skill),
  schedules: list(schedule),
});
const selection = optional(list(name));
const exportOptions = closed<SetupBundleExportOptions>({
  name,
  description,
  projects: selection,
  agents: selection,
  skills: selection,
  schedules: selection,
});
interface SetupBundleImportRequest {
  bundle: SetupBundle;
  conflictPolicy?: SetupBundleConflictPolicy;
  expectedPlanDigest?: string;
  /** Bring earlier Projects back under their short names, with what they left. */
  takeBack?: boolean;
}

export function isSetupBundlePlanDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

const importRequest = closed<SetupBundleImportRequest>({
  bundle,
  conflictPolicy: optional(
    (value) => value === 'skip' || value === 'overwrite',
  ),
  expectedPlanDigest: optional(isSetupBundlePlanDigest),
  takeBack: optional((value) => typeof value === 'boolean'),
});

export interface SetupBundleApplyResult extends SetupBundlePlan {
  complete: boolean;
  completed: SetupBundlePlanEntry[];
}

export class InvalidSetupBundleError extends Error {}

/** The bundle's closed JSON contract. Unknown fields, including account, credential and history fields, are refused. */
export function parseSetupBundle(value: unknown): SetupBundle {
  if (!bundle(value))
    throw new InvalidSetupBundleError(
      'Invalid Setup Bundle v1 fields or values.',
    );
  return value as SetupBundle;
}

export function parseSetupBundleExportOptions(
  value: unknown,
): SetupBundleExportOptions {
  if (!exportOptions(value))
    throw new InvalidSetupBundleError('Invalid Setup Bundle export selection.');
  return value as SetupBundleExportOptions;
}

export function parseSetupBundleImportRequest(
  value: unknown,
): SetupBundleImportRequest {
  if (!importRequest(value))
    throw new InvalidSetupBundleError(
      'Invalid Setup Bundle v1 fields, values, or conflict policy.',
    );
  return value as SetupBundleImportRequest;
}
