import type {
  TaskHistory,
  TaskHistoryActor,
  TaskHistoryPerson,
  TaskHistoryText,
  TaskStatus,
} from '@kontourai/station-contracts/task-graph';
import type {
  ChangedTask,
  ChangeText,
  HistoryRow,
  RecordedChange,
  RecordedChangesStore,
} from '../orchestration/recorded-changes-store.js';

/**
 * The Task's own fields, which whoever reads the Task reads anyway. Every other
 * text is an id of something with its own rules: a chat, a Session, a Task.
 */
const SAID = new Set([
  'title',
  'description',
  'status',
  'priority',
  'agent',
  'skill',
  'work_item',
  'close_on_merge',
  'pull_request_watch',
]);

/** Old and new texts in one answer. A client reads no more than 2 MiB. */
const TEXT_BYTES = 1024 * 1024;

/**
 * A Task's history as one reader sees it. People come out as names and "you",
 * never as their number or their sign-in.
 */
export function readTaskHistory(input: {
  store: RecordedChangesStore;
  task: ChangedTask;
  /** The signed-in reader, and this Station's operator. */
  readerId: string;
  operatorId: string;
  limit: number;
  before?: number;
  canRemoveTexts: boolean;
  /** The Plan has a reading rule of its own. */
  showsPlan: boolean;
  /** What a linked chat or Task is, if this reader may open it. */
  opens?(change: ChangeText): TaskHistoryText['opens'];
  /** Whether this reader sees that kept pull request on the Task itself. */
  showsPullRequest(reference: string): boolean;
}): TaskHistory {
  const { store, task } = input;
  const reader = store.person(input.readerId);
  const operator = store.person(input.operatorId);
  const names = new Map<string, Readonly<Record<string, string>>>();
  const namesOf = (id: string) => {
    const known = names.get(id) ?? store.names(id);
    names.set(id, known);
    return known;
  };
  const person = (
    number: string | undefined,
    name: string | undefined,
  ): TaskHistoryPerson | undefined =>
    number === undefined
      ? undefined
      : number === reader
        ? { you: true, ...(name ? { name } : {}) }
        : !store.knows(number)
          ? { former: true }
          : {
              ...(name ? { name } : {}),
              ...(number === operator ? { owner: true as const } : {}),
            };
  // A removal keeps no names of its own: whoever removed a text is known by
  // their number only.
  const actor = (row: RecordedChange, named = true): TaskHistoryActor => {
    const known = named ? namesOf(row.id) : {};
    switch (row.authorKind) {
      case 'person':
        return { kind: 'person', ...person(row.person, known.person) };
      case 'agent': {
        const forPerson = person(row.actingFor, known.acting_for);
        return {
          kind: 'agent',
          ...(row.agent ? { id: row.agent } : {}),
          ...(known.agent ? { name: known.agent } : {}),
          ...(forPerson ? { for: forPerson } : {}),
          ...(row.credential ? { unverified: true as const } : {}),
        };
      }
      case 'automation': {
        const setUpBy = person(row.owner, known.owner);
        return {
          kind: 'automation',
          ...(known.automation ? { name: known.automation } : {}),
          ...(setUpBy ? { setUpBy } : {}),
        };
      }
      case 'station':
        return {
          kind: 'station',
          ...(row.reason ? { reason: row.reason } : {}),
        };
      default:
        return { kind: 'unknown' };
    }
  };
  const common = (row: RecordedChange) => ({
    at: row.at,
    by: actor(row),
    ...(row.heldByAgent ? { agent: { id: row.heldByAgent } } : {}),
    ...(row.statusAfter
      ? {
          status: {
            ...(row.statusBefore
              ? { before: row.statusBefore as TaskStatus }
              : {}),
            after: row.statusAfter as TaskStatus,
          },
        }
      : {}),
  });
  const page = store.history(task, {
    limit: input.limit,
    before: input.before,
  });
  /** Everything a reader of the Task reads there; of the rest, only that it was. */
  const said = (change: ChangeText): TaskHistoryText => {
    if (
      SAID.has(change.field) ||
      (change.field === 'plan' && input.showsPlan) ||
      (change.field === 'kept_pull_request' &&
        input.showsPullRequest(change.after ?? change.before ?? ''))
    )
      return change;
    const opens = change.removed ? undefined : input.opens?.(change);
    return {
      field: change.field,
      ...(opens ? { opens } : {}),
      ...(change.removed ? { removed: true } : {}),
      ...(change.after !== undefined || change.field === 'plan'
        ? { link: 'added' as const }
        : change.before !== undefined
          ? { link: 'taken_off' as const }
          : {}),
    };
  };
  // Very long texts make a page shorter, never too large to read.
  let bytes = 0;
  const rows: { row: HistoryRow; texts: TaskHistoryText[] }[] = [];
  for (const row of page.rows) {
    const texts = store.texts(row.id).map(said);
    bytes += Buffer.byteLength(JSON.stringify(texts));
    if (bytes > TEXT_BYTES && rows.length > 0) break;
    rows.push({ row, texts });
  }
  const oldest = rows.at(-1)?.row;
  const more =
    oldest !== undefined &&
    store.history(task, { limit: 1, before: oldest.seq }).rows.length > 0;
  return {
    task: { taskId: task.id, taskCreatedAt: task.createdAt },
    total: page.total,
    ...(more ? { before: oldest.seq } : {}),
    states: store.states(task).map(common),
    complete: page.begins,
    canRemoveTexts: input.canRemoveTexts,
    ...(input.showsPlan && store.planKeptForReview(task)
      ? { planKeptForReview: true as const }
      : {}),
    entries: rows.map(({ row, texts }) => ({
      id: row.id,
      kind:
        row.event === 'restored' || row.event === 'gap' ? row.event : 'change',
      ...common(row),
      texts,
      ...(row.open ? { unconfirmed: true as const } : {}),
      ...(row.textsRemoved
        ? { textsRemovedBy: actor(row.textsRemoved, false) }
        : {}),
    })),
  };
}
