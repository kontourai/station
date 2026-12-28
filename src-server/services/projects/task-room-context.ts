import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { canonicalJson } from '@kontourai/relay';
import { isWellFormedUnicode } from '@kontourai/station-contracts/task-graph';
import {
  type SharedContextSelection,
  type SharedContextSnapshot,
  type SharedTaskIdentity,
  TASK_ROOM_CONTEXT_VERSION,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  type TaskRoomContextSnapshot,
} from '@kontourai/station-contracts/task-room-work';

type Scope = SharedTaskIdentity;
type TaskRoomContextSource = Pick<
  TaskRoomContextSnapshot,
  'title' | 'description' | 'documentRevision' | 'text'
>;
function validSource(value: unknown): value is TaskRoomContextSource {
  if (!value || typeof value !== 'object') return false;
  const source = value as Record<string, unknown>;
  return (
    typeof source.title === 'string' &&
    source.title.length > 0 &&
    source.title.length <= 512 &&
    typeof source.description === 'string' &&
    source.description.length <= 12000 &&
    typeof source.documentRevision === 'string' &&
    source.documentRevision.length > 0 &&
    source.documentRevision.length <= 256 &&
    typeof source.text === 'string' &&
    source.text.length <= 16000
  );
}
/**
 * A Task has one text. The description is where it begins; once the Plan has
 * text, the Plan alone says what to do, and an agent never reads both.
 */
export function taskDescriptionBeforePlan(
  description: string,
  plan: string,
): string {
  return plan.trim() ? '' : description;
}
export function createTaskRoomContext(
  scope: Scope,
  source: TaskRoomContextSource,
): TaskRoomContextSnapshot | undefined {
  if (typeof source.text === 'string' && source.text.length > 16000) {
    let shortened = '';
    for (const point of source.text) {
      if (shortened.length + point.length > 15700) break;
      shortened += point;
    }
    source = {
      ...source,
      text: `${shortened}\n\n> Brief shortened to fit the agent context limit (16,000 characters). Read the full Brief tab for the remaining text.`,
    };
  }
  if (!validSource(source)) return undefined;
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        TASK_ROOM_CONTEXT_VERSION,
        scope.projectId,
        scope.taskId,
        scope.taskCreatedAt,
        source.title,
        source.description,
        source.documentRevision,
        source.text,
      ]),
    )
    .digest('hex');
  return Object.freeze({
    version: TASK_ROOM_CONTEXT_VERSION,
    digest,
    title: source.title,
    description: source.description,
    documentRevision: source.documentRevision,
    text: source.text,
  });
}
export function validTaskRoomContext(
  value: unknown,
  scope: Scope,
): value is TaskRoomContextSnapshot {
  if (!validSource(value)) return false;
  const row = value as TaskRoomContextSnapshot;
  return (
    Object.keys(row).length === 6 &&
    row.version === TASK_ROOM_CONTEXT_VERSION &&
    row.digest === createTaskRoomContext(scope, row)?.digest
  );
}

export function formatTaskRoomPrompt(
  prompt: string,
  context: TaskRoomContextSnapshot,
): string {
  return [
    `${prompt}\n\n---\n# Task brief: ${context.title}`,
    // An earlier snapshot can still hold both texts.
    taskDescriptionBeforePlan(context.description, context.text),
    context.text,
  ]
    .filter((part) => part.trim())
    .join('\n\n');
}

export type PublishedTaskRoomContext = Pick<
  SharedContextSnapshot,
  'brief' | 'results'
>;

/** Check the publisher's exact response, including order and any shortening notice. */
export function captureSharedTaskRoomContext(
  scope: Scope,
  selection: SharedContextSelection,
  source: unknown,
): SharedContextSnapshot | undefined {
  if (
    !source ||
    typeof source !== 'object' ||
    !('brief' in source) ||
    !('results' in source)
  )
    return;
  const { brief, results } = source;
  if (
    !validTaskRoomContext(brief, scope) ||
    brief.digest !== selection.brief.digest ||
    brief.documentRevision !== selection.brief.documentRevision ||
    !Array.isArray(results) ||
    results.length !== selection.results.length
  )
    return;
  for (const [index, result] of results.entries()) {
    const expected = selection.results[index];
    if (
      !expected ||
      expected.projectId !== scope.projectId ||
      expected.taskId !== scope.taskId ||
      expected.taskCreatedAt !== scope.taskCreatedAt ||
      !result ||
      Object.keys(result).length !== 2 ||
      !isDeepStrictEqual(result.reference, expected) ||
      typeof result.markdown !== 'string' ||
      !isWellFormedUnicode(result.markdown) ||
      createHash('sha256').update(result.markdown).digest('hex') !==
        expected.contentDigest
    )
      return;
  }
  const published = {
    version: TASK_ROOM_SHARED_CONTEXT_VERSION,
    brief,
    results,
  } as const;
  return {
    ...published,
    digest: createHash('sha256').update(canonicalJson(published)).digest('hex'),
  };
}
