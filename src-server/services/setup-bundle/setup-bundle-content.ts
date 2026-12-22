import { validateSchedule } from '@kontourai/ephemeris';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  InvalidSetupBundleError,
  parseSetupBundle,
  type SetupBundle,
  type SetupBundleSchedule,
} from '@kontourai/station-contracts/setup-bundle';
import { containsKnownCredential } from '@kontourai/station-shared/redaction';
import {
  isSafeSkillName,
  PROTOTYPE_AFFECTING_KEYS,
} from '@kontourai/station-shared/setup-import-bounds';
import { isSafePathSegment } from '../../knowledge-index/path-safety.js';
import { SCHEDULER_STARTER_CHECK_JOB_NAME } from '../scheduling/scheduler-ledger.js';

function credentialText(text: string): boolean {
  return (
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/.test(text) ||
    containsKnownCredential(text)
  );
}

export function portableText(text: string): string;
export function portableText(text: string | undefined): string | undefined;
export function portableText(text: string | undefined): string | undefined {
  return text !== undefined && credentialText(text) ? '[REDACTED]' : text;
}

export function validatePortableText(value: unknown): void {
  if (typeof value === 'string' && credentialText(value))
    throw new InvalidSetupBundleError(
      'Setup Bundle contains recognizable credential material.',
    );
  if (value && typeof value === 'object')
    for (const field of Object.values(value)) validatePortableText(field);
}

function portablePathName(name: string, safe: (name: string) => boolean): void {
  if (
    !safe(name) ||
    PROTOTYPE_AFFECTING_KEYS.includes(name.toLowerCase()) ||
    name !== name.trim() ||
    /[<>:"|?*\p{Cc}]|\.$/u.test(name) ||
    /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i.test(
      name,
    )
  )
    throw new InvalidSetupBundleError(
      'Setup Bundle contains an unsafe resource name.',
    );
}

function uniqueNames(names: readonly string[]): void {
  if (
    new Set(names.map((name) => name.normalize('NFC').toLowerCase())).size !==
    names.length
  )
    throw new InvalidSetupBundleError(
      'Setup Bundle contains duplicate resource names.',
    );
}

export function validateBundle(input: unknown): SetupBundle {
  const bundle = parseSetupBundle(input);
  validatePortableText(bundle);
  for (const group of [
    bundle.projects.map(({ slug }) => slug),
    bundle.agents.map(({ slug }) => slug),
    bundle.skills.map(({ name }) => name),
    bundle.schedules.map(({ name }) => name),
  ])
    uniqueNames(group);
  for (const project of bundle.projects) {
    portablePathName(project.slug, isSafePathSegment);
    uniqueNames((project.layouts ?? []).map(({ slug }) => slug));
    for (const layout of project.layouts ?? [])
      portablePathName(layout.slug, isSafePathSegment);
  }
  for (const agent of bundle.agents) {
    portablePathName(agent.slug, isSafePathSegment);
    if (agent.project) portablePathName(agent.project, isSafePathSegment);
    for (const name of agent.skills ?? [])
      portablePathName(name, isSafeSkillName);
  }
  for (const skill of bundle.skills)
    portablePathName(skill.name, isSafeSkillName);
  for (const schedule of bundle.schedules) {
    if (
      !/^[a-z0-9-]+$/.test(schedule.name) ||
      schedule.name === SCHEDULER_STARTER_CHECK_JOB_NAME
    )
      throw new InvalidSetupBundleError(
        'Setup Bundle contains an invalid or reserved schedule name.',
      );
    if (schedule.target?.workspace)
      portablePathName(
        schedule.target.workspace.projectSlug,
        isSafePathSegment,
      );
    if (schedule.agent && schedule.target)
      throw new InvalidSetupBundleError(
        'Choose one Agent target per schedule.',
      );
    if (validateSchedule(schedule.schedule) !== null)
      throw new InvalidSetupBundleError(
        'Setup Bundle contains an invalid schedule.',
      );
  }
  return bundle;
}

export function scheduleSettings(
  job: SchedulerJob,
): SetupBundleSchedule | undefined {
  const schedule =
    job.schedule ??
    (job.cron ? { kind: 'cron' as const, expr: job.cron } : undefined);
  if (
    !schedule ||
    schedule.kind === 'at' ||
    job.monitor ||
    // A bundle never carries a command, and without its check the schedule
    // would start an agent on every run.
    job.check ||
    job.projectId ||
    job.target?.kind === 'conversation' ||
    job.name === SCHEDULER_STARTER_CHECK_JOB_NAME
  )
    return undefined;
  const target = job.target && {
    kind: job.target.kind,
    agent: job.target.agent,
    workspace: job.target.workspace && {
      kind: job.target.workspace.kind,
      projectSlug: job.target.workspace.projectSlug,
    },
  };
  return {
    name: job.name,
    displayName: job.displayName,
    prompt: job.prompt,
    agent: target ? undefined : job.agent,
    schedule,
    target,
  };
}
