import type { LayoutConfig } from '@kontourai/station-contracts/layout';
import type { ProjectWorkFacts } from '@kontourai/station-contracts/work-follow-up';
import { compareWorkReview } from '@kontourai/station-contracts/work-review';
import { z } from 'zod';

const reference = z
  .object({ id: z.string().min(1), slug: z.string().min(1) })
  .strict();
const definition = z
  .object({
    version: z.literal(1),
    projects: z.array(reference).min(1).max(2),
    order: z.enum(['downstream-impact', 'oldest-first']).nullable(),
    presentation: z.enum(['compact', 'grouped']),
    rankedOnly: z.boolean(),
    evidence: z.boolean(),
    app: reference.optional(),
  })
  .strict();

export type ReviewView = z.infer<typeof definition>;
export type ProjectRef = ReviewView['projects'][number];
export type Policy = Parameters<typeof compareWorkReview>[1];

export function savedReview(layout: LayoutConfig) {
  const result = definition.safeParse(layout.config.workReview);
  if (layout.owner?.kind !== 'principal' || !result.success) return;
  const [first, second] = result.data.projects;
  if (
    second
      ? layout.subject || first.id === second.id || first.slug === second.slug
      : layout.subject?.kind !== 'project' ||
        layout.subject.projectSlug !== first.slug
  )
    return;
  return result.data;
}

export function reviewRows(facts: ProjectWorkFacts, policy: Policy | null) {
  if (!policy)
    return facts.tasks
      .filter((task) => task.status === 'blocked')
      .map((task) => ({
        task,
        rank: null,
        reason: 'unranked' as const,
        linkedPullWaits: null,
        waitSince: null,
      }));
  const { selected } = compareWorkReview(facts, policy);
  const tasks = new Map(facts.tasks.map((task) => [task.taskId, task]));
  return [...selected.ranked, ...selected.deferred].map((row, index) => ({
    ...row,
    task: tasks.get(row.taskId)!,
    rank: index < selected.ranked.length ? index + 1 : null,
  }));
}
