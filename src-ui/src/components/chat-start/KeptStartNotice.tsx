import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { useOnline } from '../../hooks/useOnline';
import { missingFrom } from '../../lib/missing-files';
import { LONGEST_WAIT_MS } from '../../lib/queryDefaults';
import { type ApprovalMode, approvalModeLabel } from '../../utils/approvalMode';
import { TEXT_HAS_NO_ROOM } from '../../utils/storage-is-full';
import type { AttachedNoticeMessage } from '../state/AttachedNotice';
import {
  type KeptStart,
  STARTS_WHEN_READY,
  type useKeptStart,
} from './useKeptStart';

/** One failed look among several is no answer yet. */
const REFUSED_AFTER_MS = 1_000;

/** Asked by every press: `false` if files it was written with are gone. */
export type CompleteCheck = () => boolean;

/**
 * Says on the box's own line how a kept press on Start stands, and ends one
 * that cannot start or waited too long. Loaded once the first view is there.
 */
export default function KeptStartNotice({
  kept,
  given,
  prompt,
  files,
  canStart,
  checking,
  reasonShown,
  cannotBecause,
  textHasRoom = true,
  approvalPick,
  complete,
  startNow,
  onCancel,
  onNotice,
}: {
  kept: ReturnType<typeof useKeptStart>;
  given?: KeptStart;
  prompt: string;
  files: readonly File[];
  canStart: boolean;
  checking: boolean;
  /** The box says already why it cannot start. */
  reasonShown: boolean;
  /** Why what Start was pressed for cannot start, if that is known. */
  cannotBecause?: string;
  textHasRoom?: boolean;
  /** The person's own permission for this start; the box hides it in a menu. */
  approvalPick?: ApprovalMode;
  complete: RefObject<CompleteCheck | null>;
  /** Presses Start again, for the person. */
  startNow: () => void;
  onCancel: () => void;
  onNotice: (notice: AttachedNoticeMessage | null) => void;
}) {
  const { since, ended, said, standsStill } = kept;
  const online = useOnline();
  const waits = since !== undefined;
  const refused = waits && !standsStill && !canStart && !checking;
  const refuse = useEffectEvent(() => kept.end('cannot'));
  useEffect(() => {
    if (!refused) return;
    const timer = setTimeout(refuse, REFUSED_AFTER_MS);
    return () => clearTimeout(timer);
  }, [refused]);
  const giveUp = useEffectEvent(() => kept.end('late'));
  useEffect(() => {
    if (since === undefined || standsStill) return;
    const timer = setTimeout(giveUp, LONGEST_WAIT_MS - (Date.now() - since));
    return () => clearTimeout(timer);
  }, [since, standsStill]);

  // Outlives the wait: another text does not bring the files back.
  const [lost, setLost] = useState<readonly string[]>([]);
  const [refusals, setRefusals] = useState(0);
  useEffect(() => {
    setLost(given?.lostFiles ?? []);
    setRefusals(0);
  }, [given]);
  const empty = !prompt.trim();
  useEffect(() => {
    if (empty) setLost([]);
  }, [empty]);
  const missing = empty
    ? []
    : missingFrom(
        lost,
        files.map(({ name }) => name),
      );
  useImperativeHandle(complete, () => () => {
    if (missing.length) setRefusals((count) => count + 1);
    return !missing.length;
  });

  const one = missing.length === 1;
  // What Start now would do must be seen before it is pressed.
  const lowered = given?.loweredFrom;
  const [loweredSeen, setLoweredSeen] = useState(false);
  const permission = lowered
    ? `${approvalModeLabel(lowered)} isn’t allowed here any more. The usual approvals apply.`
    : approvalPick && `Permissions: ${approvalModeLabel(approvalPick)}`;
  const kind = missing.length
    ? 'files'
    : said
      ? 'waits'
      : ended === 'cannot' && !cannotBecause && (canStart || reasonShown)
        ? undefined
        : (ended ??
          (lowered && !approvalPick && !loweredSeen
            ? 'lowered'
            : textHasRoom
              ? undefined
              : 'no room'));
  // Of a text that was only typed, nothing was to start yet.
  const before = ended || refusals ? 'Not started. ' : '';
  const notice = (): AttachedNoticeMessage | null => {
    switch (kind) {
      case 'files':
        return {
          tone: 'warning',
          text: one
            ? `${before}“${missing[0]}” is no longer attached.`
            : `${before}${missing.length} files are no longer attached.`,
          detail:
            [one ? '' : missing.join(', '), permission]
              .filter(Boolean)
              .join(' · ') || undefined,
          attempt: refusals || undefined,
          action: {
            label: one ? 'Start without it' : 'Start without them',
            onClick: () => {
              // The press right after it must not find them missing.
              flushSync(() => setLost([]));
              startNow();
            },
          },
        };
      case 'waits':
        return {
          tone: 'info',
          text: online
            ? STARTS_WHEN_READY
            : 'You’re offline. Starts when you’re back online.',
          action: {
            label: 'Cancel',
            onClick: () => {
              kept.end();
              onCancel();
            },
          },
        };
      case 'cannot':
        return {
          tone: 'warning',
          text: `${cannotBecause ?? 'This can’t start with the current choices.'} Your message is kept.`,
          onDismiss: () => kept.end(),
        };
      case 'lowered':
        return {
          tone: 'warning',
          text: permission ?? '',
          onDismiss: () => setLoweredSeen(true),
        };
      case 'late':
      case 'closed':
        return {
          tone: 'warning',
          text: 'Not started. Your message is kept.',
          detail: permission,
          action: { label: 'Start now', onClick: startNow },
        };
      case 'no room':
        return TEXT_HAS_NO_ROOM;
      default:
        return null;
    }
  };
  const tell = useEffectEvent(() => onNotice(notice()));
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are all that its words depend on.
  useEffect(
    () => tell(),
    [kind, missing.join('\n'), refusals, online, cannotBecause, permission],
  );
  return null;
}
