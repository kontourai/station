import {
  KnowledgeLearningError,
  type KnowledgeLearningList,
  type KnowledgeLearningRecord,
} from '@kontourai/flow-agents/knowledge-learning-contract';
import type {
  PublishedLesson,
  PublishedLessonsView,
} from '@kontourai/station-contracts/learning-review';

export function isProjectLesson(record: KnowledgeLearningRecord) {
  return record.proposal.targets.some(
    (target) => target.kind === 'project-lesson',
  );
}

/** The owner has already checked every evidence reference for this reader. */
export function publishedLessons(
  projectId: string,
  authority: string,
  result: KnowledgeLearningList,
  sources: ReadonlyMap<string, Pick<PublishedLesson, 'author' | 'source'>>,
  selected?: { id: string; revision: string },
): PublishedLessonsView {
  if (result.coverage === 'unavailable')
    throw new KnowledgeLearningError('unavailable');
  const view: PublishedLessonsView = { projectId, lessons: [] };
  const ref = (record: KnowledgeLearningRecord) => ({
    authority,
    kind: 'learning',
    id: record.id,
    revision: record.contentRevision,
  });
  const published = result.records.filter(
    ({ record }) =>
      isProjectLesson(record) &&
      record.activation?.revision === record.contentRevision &&
      record.proposal.scope.kind === 'project' &&
      record.proposal.scope.id === projectId,
  );
  for (const { record, receipts, active } of published) {
    if (!active) continue;
    const supporting = record.proposal.supporting[0];
    const source = supporting && sources.get(supporting.id);
    const activation = receipts.find(
      (receipt) =>
        receipt.action === 'activate' &&
        receipt.id === record.activation?.receiptId,
    );
    if (
      !activation ||
      !source ||
      source.source.revision !== supporting.revision
    )
      continue;
    const summary = { ref: ref(record), title: record.proposal.title };
    view.lessons.push(summary);
    if (
      selected?.id === record.id &&
      selected.revision === record.contentRevision
    ) {
      view.selected = {
        ...summary,
        ...source,
        body: record.proposal.body,
        publishedAt: activation.at,
        curator: activation.actorId,
        replaces: published
          .filter(
            ({ record: prior }) =>
              prior.supersededBy?.id === record.id &&
              prior.supersededBy.revision === record.contentRevision,
          )
          .map(({ record: prior }) => ref(prior)),
      };
    }
  }
  return view;
}
