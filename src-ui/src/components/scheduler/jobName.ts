import {
  type SchedulerJob,
  schedulerJobSlugCandidates,
} from '@kontourai/station-contracts/scheduler';

/** The name a person reads: the display name, or the slug when it has none. */
export function jobLabel(job: Pick<SchedulerJob, 'name' | 'displayName'>) {
  return job.displayName ?? job.name;
}

/**
 * The slug the form names for a host that cannot pick one itself (it has no
 * `schedulerJobDisplayName`): the first of the scheduler's own candidates
 * that none of `taken` has. `taken` is only the jobs this person can see, so
 * that host may still refuse it.
 */
export function slugForJobName(
  name: string,
  taken: ReadonlySet<string> = new Set(),
): string {
  const candidates = schedulerJobSlugCandidates(name);
  return (
    candidates.find((candidate) => !taken.has(candidate)) ?? candidates[0]!
  );
}

/**
 * The first free "{name} 2", "{name} 3", … among the automations loaded,
 * compared as a person compares names (case and spacing aside). Absent while
 * the list is not loaded: nothing is suggested from a list nobody has read.
 */
export function freeAutomationName(
  name: string,
  jobs: readonly Pick<SchedulerJob, 'name' | 'displayName'>[] | undefined,
): string | undefined {
  if (!jobs) return undefined;
  const taken = new Set(jobs.map((job) => jobLabel(job).trim().toLowerCase()));
  const base = name.trim();
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return undefined;
}

export function suggestAutomationName(prompt: string): string {
  const first = prompt.trim().split(/[.!?](?:\s|$)|\r?\n/, 1)[0];
  const words = first
    .replace(/^please\b[\s,:-]*/i, '')
    .trim()
    .split(/\s+/);
  const short = words.slice(0, 6).join(' ');
  const capped =
    short.length > 48
      ? short.slice(0, 49).replace(/\S+$/, '').trimEnd()
      : short;
  const name = capped.replace(/[\p{P}\s]+$/u, '');
  return name ? name[0].toLocaleUpperCase() + name.slice(1) : '';
}
