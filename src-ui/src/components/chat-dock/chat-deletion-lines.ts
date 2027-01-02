import type { EngineId } from '@kontourai/station-contracts/agent-identity';
import type {
  ConversationDeletionPreview,
  EngineCopyStays,
} from '@kontourai/station-contracts/orchestration';

export type ChatDeletionIcon =
  | 'message'
  | 'agent'
  | 'waiting'
  | 'engine'
  | 'link'
  | 'automation'
  | 'folder'
  | 'task'
  | 'memory'
  | 'station'
  | 'stays';

/** One line of the question before a chat is deleted. */
export interface ChatDeletionLine {
  icon: ChatDeletionIcon;
  /** Whose copy it is; its own mark stands for it. */
  engineId?: EngineId;
  label: string;
  note?: string;
  /** Something a person would want to look at first. */
  caution?: boolean;
}

export interface ChatDeletionFacts {
  /** Station was asked, and keeps no older data these chats could still be in. */
  forGood: boolean;
  gone: ChatDeletionLine[];
  stops: ChatDeletionLine[];
  stays: ChatDeletionLine[];
}

/** One chat that would go, as Station describes it. */
export interface DescribedChat {
  preview: ConversationDeletionPreview;
  /** The engine's own name, as in "Claude Code". */
  engine?: string;
  engineId?: EngineId;
}

const counted = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** The first three by name; beyond that, how many more. */
export function namedList(list: readonly string[]): string {
  const shown = list.slice(0, 3).map((name) => `“${name}”`);
  const more = list.length - shown.length;
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(
    more > 0 ? [...shown, `${more} more`] : shown,
  );
}

const some = (there: unknown, line: () => ChatDeletionLine) =>
  there ? [line()] : [];

const WHY_IT_STAYS: Record<EngineCopyStays, (it: string) => string> = {
  'other-messages': (it) => `Not every message in ${it} came from Station.`,
  'began-outside': () => 'It began outside Station.',
  'no-way': () => 'Station can’t delete it there.',
  'not-found': (it) => `Station didn’t find ${it}.`,
  unreadable: (it) => `Station couldn’t check ${it}.`,
};

/** Checked for Claude Code 2.1: `cleanupPeriodDays`, 30 unless it is set. */
const CLEARS_ITSELF: Readonly<Record<string, string>> = {
  'Claude Code':
    'Claude Code clears old chats itself, after 30 days unless you changed that.',
};

function engineCopyNote(
  chats: readonly DescribedChat[],
  engine: string | undefined,
): string | undefined {
  const reasons = new Set(chats.map(({ preview }) => preview.engineCopyStays));
  const [reason] = reasons;
  return (
    [
      reasons.size === 1 &&
        reason &&
        WHY_IT_STAYS[reason](chats.length === 1 ? 'it' : 'them'),
      engine && CLEARS_ITSELF[engine],
    ]
      .filter(Boolean)
      .join(' ') || undefined
  );
}

function grouped<T, K>(list: readonly T[], keyOf: (item: T) => K): [K, T[]][] {
  const groups = new Map<K, T[]>();
  for (const item of list) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups];
}
/** These chats, by the engine that keeps a copy of each. */
const byEngine = (chats: readonly DescribedChat[]) =>
  grouped(chats, ({ engine }) => engine);

/**
 * What a person decides by: what is gone for good, what stops working and what
 * stays, summed over all of them. Only what there is. `asFiles` counts older
 * chats that are nothing but their messages.
 */
export function describeChatDeletion(
  chats: readonly DescribedChat[],
  asFiles = 0,
): ChatDeletionFacts {
  const total = chats.length + asFiles;
  const previews = chats.map(({ preview }) => preview);
  const sum = (count: (preview: ConversationDeletionPreview) => number) =>
    previews.reduce((all, preview) => all + count(preview), 0);
  const subagents = sum(({ subagentChats }) => subagentChats);
  const waiting = sum(({ waitingMessages }) => waitingMessages);
  const shared = sum(({ sharedAnswers = 0 }) => sharedAnswers);
  const memories = sum(({ memories: count = 0 }) => count);
  const notes = sum(({ projectNotes = 0 }) => projectNotes);
  const automations = [...new Set(previews.flatMap((p) => p.automations))];
  const tasks = [...new Set(previews.flatMap((p) => p.closedTasks))];
  const own = chats.filter(({ preview }) => !preview.copiedFrom);
  const continued = previews.flatMap(
    ({ continuedChats = [] }) => continuedChats,
  );
  const olderData = new Set(previews.map((p) => p.olderDataCopies));
  const copies = (list: readonly DescribedChat[], engine?: string) =>
    list.length === 1 && total === 1
      ? `${engine ?? 'Its engine'}’s own copy`
      : `${engine ?? 'Their engine'}’s own ${list.length === 1 ? 'copy' : 'copies'} of ${counted(list.length, 'chat')}`;
  const olderDataKept =
    olderData.has('in-updates') || olderData.has('somewhere');
  return {
    forGood: chats.length > 0 && !olderDataKept,
    gone: [
      {
        icon: 'message',
        label:
          total > 1
            ? `${counted(total, 'chat')} with their messages and files`
            : previews[0]?.copiedFrom
              ? 'Station’s copy of its messages and files'
              : 'Its messages and files',
      },
      ...some(subagents, () => ({
        icon: 'agent',
        label: `${counted(subagents, 'chat')} of ${total > 1 ? 'their' : 'its'} subagents`,
      })),
      ...some(waiting, () => ({
        icon: 'waiting',
        label: `${counted(waiting, 'message')} not sent yet`,
      })),
      ...byEngine(
        own.filter(({ preview }) => preview.engineCopy === 'deleted'),
      ).map(
        ([engine, list]): ChatDeletionLine => ({
          icon: 'engine',
          engineId: list[0]?.engineId,
          label: copies(list, engine),
        }),
      ),
    ],
    stops: [
      ...some(shared, () => ({
        icon: 'link',
        label: `${counted(shared, 'link')} to shared answers`,
        note: `Nobody can open ${shared === 1 ? 'it' : 'them'} any more`,
      })),
      ...some(automations.length, () => ({
        icon: 'automation',
        label: `${counted(automations.length, 'automation')} will be paused`,
        note: namedList(automations),
      })),
    ],
    stays: [
      ...previews
        .flatMap(({ separateCopies = [] }) => separateCopies)
        .map(
          ({ path, uncommittedChanges }): ChatDeletionLine => ({
            icon: 'folder',
            label: `${total > 1 ? 'A' : 'Its'} separate copy${
              uncommittedChanges
                ? ', with changes that aren’t committed'
                : ' of the repository'
            }`,
            note: path,
            caution: uncommittedChanges,
          }),
        ),
      ...byEngine(chats.filter(({ preview }) => preview.copiedFrom)).map(
        ([engine = 'the other tool', list]): ChatDeletionLine => ({
          icon: 'engine',
          engineId: list[0]?.engineId,
          label:
            total === 1
              ? `The original in ${engine}`
              : `${counted(list.length, 'original')} in ${engine}`,
        }),
      ),
      ...byEngine(
        own.filter(({ preview }) => preview.engineCopy === 'stays'),
      ).map(
        ([engine, list]): ChatDeletionLine => ({
          icon: 'engine',
          engineId: list[0]?.engineId,
          label: copies(list, engine),
          note: engineCopyNote(list, engine),
        }),
      ),
      ...some(continued.length, () => ({
        icon: 'message',
        label: `The ${continued.length === 1 ? 'chat' : `${continued.length} chats`} continued from ${total > 1 ? 'them' : 'it'}`,
        note: namedList(continued),
      })),
      ...some(tasks.length, () => ({
        icon: 'task',
        label: `${counted(tasks.length, 'finished Task')} ${total > 1 ? 'they' : 'it'} led`,
        note: namedList(tasks),
      })),
      ...some(memories, () => ({
        icon: 'memory',
        label: `${counted(memories, 'memory', 'memories')} from ${total > 1 ? 'them' : 'it'}`,
      })),
      ...some(notes, () => ({
        icon: 'memory',
        label: `${counted(notes, 'note')} in the Project’s memory`,
      })),
      ...grouped(
        previews.flatMap(({ otherStations }) => otherStations),
        ({ station }) => station,
      ).map(
        ([station, work]): ChatDeletionLine => ({
          icon: 'station',
          label: `What ${total > 1 ? 'they' : 'it'} sent to ${station}`,
          ...(work.some(({ state }) => state === 'unknown')
            ? { note: 'It didn’t answer, so work there may still run' }
            : {}),
        }),
      ),
      ...some(olderDataKept, () => ({
        icon: 'folder',
        label: 'Copies of older data from a failed update',
        note: `They can still contain ${total > 1 ? 'these chats' : 'this chat'}${
          olderData.has('in-updates') ? ' (see Updates)' : ''
        }`,
      })),
    ],
  };
}
