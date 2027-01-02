import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isInboxPinned } from '../../utils/inbox-pin-store';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';
import { Button } from '../Button';
import { CheckGlyph, MoreGlyph, PinGlyph, TimeGlyph } from '../icons/Glyph';
import { snoozeChoices } from '../inbox-row/snooze-presets';
import {
  useChangeInboxPin,
  useInboxPins,
  useInboxRowCopy,
} from '../inbox-row/useInboxRowIdentityActions';
import { ChatDeleteConfirm, type ChatToDelete } from './ChatDeleteConfirm';
import { offerInboxUndo } from './inbox-dismissals';
import type { MobileActivityGroup } from './mobile-activity-groups';
import { inboxResolutionId } from './mobile-inbox-selection';
import { useConversationWorkState } from './useConversationWorkState';
import type { useCutOffDone } from './useCutOffDone';

type Entry = { item: HomeWorkItem; group: MobileActivityGroup['id'] };
/** How one selected row was marked done, so Undo reverses exactly that. */
type Done =
  | { kind: 'settled'; conversationId: string }
  | { kind: 'dismissed'; item: HomeWorkItem };
export function MobileInboxSelection({
  selected,
  groups,
  facts,
  onChange,
  snooze,
  dismiss,
  cutOff,
  restore,
  isCurrent,
  details,
  deletable: mayDelete,
}: {
  selected: ReadonlySet<string>;
  groups: MobileActivityGroup[];
  facts?: WorkFactsById;
  onChange(ids: Set<string> | null): void;
  isCurrent(): boolean;
  snooze(item: HomeWorkItem, wakeAt: number, trigger: HTMLButtonElement): void;
  /** Mark done on this device, or hide a third-party Session on the host. */
  dismiss(item: HomeWorkItem): Promise<void>;
  /** Mark done for work a restart cut off, with its own notice and Undo. */
  cutOff?: ReturnType<typeof useCutOffDone>;
  /** Reopen a row `dismiss` marked done. */
  restore(item: HomeWorkItem): void;
  details(item: HomeWorkItem): void;
  /** The chat behind a row, where Station can delete it. */
  deletable(item: HomeWorkItem): ChatToDelete | undefined;
}) {
  const copy = useInboxRowCopy();
  const work = useConversationWorkState();
  const changePin = useChangeInboxPin();
  const busy = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const available = new Map<string, Entry>();
  for (const group of groups) {
    for (const root of [...group.items, ...(group.older ?? [])]) {
      for (const item of [root, ...(group.childrenById?.get(root.id) ?? [])])
        if (selected.has(item.id))
          available.set(item.id, { item, group: group.id });
    }
  }
  const entries = [...available.values()];
  const selectable = useMemo(
    () =>
      groups.flatMap((group) =>
        [...group.items, ...(group.older ?? [])].flatMap((root) => [
          root,
          ...(group.childrenById?.get(root.id) ?? []),
        ]),
      ),
    [groups],
  );
  const { enabled: rowActionsEnabled, pins } = useInboxPins(selectable, facts);
  const allPinned =
    entries.length > 0 &&
    entries.every(({ item }) => isInboxPinned(item, pins));
  const copyActions =
    rowActionsEnabled && entries.length === 1 ? copy(entries[0].item) : [];
  const updatePins = () => {
    if (!isCurrent()) return;
    for (const { item } of entries)
      changePin(item, !allPinned, facts?.get(item.id));
    onChange(null);
  };
  /** The settlement Mark done uses for this row, when it reaches it. */
  const settleId = (entry: Entry) =>
    inboxResolutionId(entry.item, facts?.get(entry.item.id), work.supported);
  // Mark done: settle where settlement reaches the row, else dismiss on this
  // device. A row already done (settled, or marked done here) has nothing
  // to do. The record decides, not the shelf: without the preview the
  // shelf id `settled` is Just finished, whose rows are not done.
  const markDoneReason = (entry: Entry) => {
    if (
      work.taskInboxScope &&
      entry.item.kind === 'task' &&
      entry.item.lifecycleLabel === 'Needs attention'
    )
      return 'A selected Task still needs you.';
    const conversationId = settleId(entry);
    if (
      entry.group === 'dismissed' ||
      (conversationId && Object.hasOwn(work.settled, conversationId))
    )
      return 'Some of these are already done.';
    if (conversationId && !work.change.mutateAsync)
      return 'Mark done is unavailable.';
    return '';
  };
  const mayMarkDone = (entry: Entry) => !markDoneReason(entry);
  const blocked = entries.find(markDoneReason);
  const canMarkDone = !!entries.length && !work.change.isPending && !blocked;
  const canSnooze =
    !!entries.length &&
    entries.every(
      (entry) => entry.group !== 'snoozed' && entry.group !== 'dismissed',
    );
  const asked = entries.map(
    ({ item }): ChatToDelete =>
      mayDelete(item) ?? {
        kind: 'other',
        rowId: item.id,
        title: item.title,
        reason:
          item.kind === 'task'
            ? 'This is a Task, not a chat.'
            : 'Station can’t delete this one here.',
      },
  );
  const deletable = asked.filter(({ kind }) => kind !== 'other');
  const [asking, setAsking] = useState(false);
  const current = useRef({ available, mayMarkDone, settleId, isCurrent });
  current.current = { available, mayMarkDone, settleId, isCurrent };
  const stillSelected = (id: string) =>
    mounted.current &&
    current.current.isCurrent() &&
    current.current.available.has(id);
  const apply = async (
    operation: 'done' | 'snooze',
    trigger: HTMLButtonElement,
    wakeAt?: number,
  ) => {
    if (busy.current || !entries.length) return;
    busy.current = true;
    setPending(true);
    setNotice('');
    const failed = new Set<string>();
    const done: Done[] = [];
    const interrupted: HomeWorkItem[] = [];
    for (const { item } of entries) {
      if (!mounted.current) return;
      const fresh = current.current.available.get(item.id);
      if (!current.current.isCurrent() || !fresh) continue;
      try {
        const conversationId = current.current.settleId(fresh);
        if (operation === 'done' && current.current.mayMarkDone(fresh)) {
          if (conversationId && work.change.mutateAsync) {
            await work.change.mutateAsync({ conversationId, settled: true });
            done.push({ kind: 'settled', conversationId });
          } else if (cutOff?.is(fresh.item)) interrupted.push(fresh.item);
          else {
            await dismiss(fresh.item);
            done.push({ kind: 'dismissed', item: fresh.item });
          }
        } else if (
          operation === 'snooze' &&
          wakeAt !== undefined &&
          fresh.group !== 'snoozed' &&
          fresh.group !== 'dismissed'
        )
          snooze(fresh.item, wakeAt, trigger);
        else failed.add(item.id);
      } catch {
        failed.add(item.id);
      }
    }
    // What was marked done stays undoable, with its notice and ⌘Z, even
    // when some of the selection failed.
    if (done.length)
      offerInboxUndo(bulkDoneNotice(done, work.supported), () => {
        for (const entry of done) {
          if (entry.kind === 'settled')
            work.change.mutate({
              conversationId: entry.conversationId,
              settled: false,
            });
          else restore(entry.item);
        }
      });
    const remaining = interrupted.filter((item) => stillSelected(item.id));
    if (remaining.length) cutOff?.done(remaining);
    if (!mounted.current) return;
    busy.current = false;
    setPending(false);
    if (!current.current.isCurrent()) return;
    for (const id of failed) if (!stillSelected(id)) failed.delete(id);
    if (failed.size) {
      onChange(failed);
      setNotice(`Couldn’t update ${failed.size} selected. Try again.`);
    } else onChange(null);
  };
  const more: OverflowAction[] = [
    // One chat's sheet and its IDs, so they go when several are selected.
    ...(entries.length === 1
      ? [
          {
            key: 'details',
            label: 'Details',
            onSelect: () => details(entries[0].item),
          },
        ]
      : []),
    ...copyActions,
    ...(deletable.length
      ? [
          {
            key: 'delete',
            label: 'Delete…',
            tone: 'danger' as const,
            onSelect: () => setAsking(true),
          },
        ]
      : []),
  ];
  const snoozeLabel = (
    <>
      <TimeGlyph />
      <span>Snooze</span>
    </>
  );
  return (
    <section
      className="mobile-inbox-selection"
      aria-label="Selected conversations"
    >
      {/* More goes when it has nothing to offer. Its place stays, so nothing
          moves under the finger that chooses. */}
      <div
        className="mobile-inbox-selection__commands"
        data-pin={rowActionsEnabled || undefined}
      >
        <ActionOverflowMenu
          disabled={pending || !canSnooze}
          label="Snooze selected conversations"
          triggerClassName="mobile-inbox-selection__action"
          triggerGlyph={snoozeLabel}
          actions={snoozeChoices(Date.now()).map((choice) => ({
            key: choice.label,
            label: `${choice.label} · ${choice.hint}`,
            onSelect: (trigger) => {
              if (trigger instanceof HTMLButtonElement)
                void apply('snooze', trigger, choice.wakeAt);
            },
          }))}
        />

        <Button
          variant="ghost"
          className="mobile-inbox-selection__action"
          disabled={pending || !canMarkDone}
          onClick={(e) => void apply('done', e.currentTarget)}
        >
          <span>
            <CheckGlyph />
            <span>Mark done</span>
          </span>
        </Button>
        {rowActionsEnabled && (
          <Button
            variant="ghost"
            className="mobile-inbox-selection__action"
            disabled={pending || !entries.length}
            onClick={updatePins}
          >
            <span>
              <PinGlyph />
              <span>{allPinned ? 'Unpin' : 'Pin'}</span>
            </span>
          </Button>
        )}
        <ActionOverflowMenu
          disabled={pending || !more.length}
          label="More for selected conversations"
          triggerClassName="mobile-inbox-selection__action"
          triggerGlyph={
            <>
              <MoreGlyph />
              <span>More</span>
            </>
          }
          actions={more}
        />
      </div>
      <div className="mobile-inbox-selection__meta">
        <small role="status">
          {notice ||
            (!entries.length
              ? 'Select conversations to update.'
              : blocked
                ? markDoneReason(blocked)
                : '')}
        </small>
      </div>
      {asking && (
        <ChatDeleteConfirm
          chats={asked}
          stillSelected={stillSelected}
          onClose={() => setAsking(false)}
          onDeleted={(failures) => {
            if (!mounted.current || !current.current.isCurrent()) return;
            setAsking(false);
            const failed = new Set([...failures].filter(stillSelected));
            onChange(failed.size ? failed : null);
            if (failed.size)
              setNotice(
                `Couldn’t delete ${failed.size} of ${deletable.length}.`,
              );
          }}
        />
      )}
    </section>
  );
}

/**
 * What a bulk Mark done did, in its own words: a settled row is done for the
 * person everywhere; with settlement on, a row it could only put away on this
 * device was hidden here, not done, and the notice says so (as a single
 * row's does). Without settlement, putting it away is Mark done.
 */
function bulkDoneNotice(done: readonly Done[], settlementOn: boolean): string {
  const hidden = settlementOn
    ? done.filter((entry) => entry.kind === 'dismissed').length
    : 0;
  const settled = done.length - hidden;
  const parts = [
    settled === 1 && !hidden
      ? 'Marked done'
      : settled
        ? `${settled} marked done`
        : '',
    hidden ? `${hidden} hidden on this device` : '',
  ].filter(Boolean);
  const notice = parts.join(', ');
  return notice.charAt(0).toUpperCase() + notice.slice(1);
}
