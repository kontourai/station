import {
  type ReactNode,
  type Ref,
  type RefObject,
  useContext,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useOptionalVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { useFixedMenuPlacement } from '../../hooks/useFixedMenuPlacement';
import { useMenuTriggerToggle } from '../../hooks/useMenuTriggerToggle';
import { useTTS } from '../../hooks/useTTS';
import { countWords } from '../../utils/text-display';
import type { OverflowMenuHandle } from '../ActionOverflowMenu';
import { AnchoredMenu } from '../AnchoredMenu';
import { Dialog } from '../Dialog';
import { LazyBoundary } from '../LazyBoundary';
import { CheckpointRestoreButton } from './CheckpointRestoreButton';
import type { ForkTurnSource } from './fork-turn-source';
import { MessageDetailsCloseContext } from './MessageDetails';
import { MoreActionsGlyph } from './MoreActionsGlyph';
import type { TurnProvenanceStatedInRow } from './TurnProvenanceCard';
import { TurnProvenanceCard } from './TurnProvenanceCard';
import './TurnActionsMenu.css';

const loadConnectedAttachUserInputToTaskButton = () =>
  import('./AttachAnswerToTaskButton').then((module) => ({
    default: module.ConnectedAttachUserInputToTaskButton,
  }));
const loadReplySignatureCustomization = () =>
  import('./ReplySignatureCustomization');

const loadWorkReview = () =>
  import('../../views/work-follow-up/WorkReviewDialog');
const loadFollowUp = () =>
  import('../../views/work-follow-up/WorkEditor').then((m) => ({
    default: m.WorkEditor,
  }));
const ANSWER_TASK_LABEL = 'Add to Task';
const ANSWER_TASK_UNAVAILABLE = 'Add to Task is unavailable.';

/**
 * #5869: rows a held chat's Station refuses for it (an automation chat).
 * Listed disabled, with the one reason, where the person looks for them.
 */
export interface WithheldTurnActions {
  reason: string;
  addToTask?: boolean;
  fork?: boolean;
  regenerate?: boolean;
  editAndResend?: boolean;
}

/**
 * A row the chat's Station refuses: plain and disabled, described by the one
 * reason line the menu shows above its withheld rows.
 */
function withheldRow(
  key: string,
  label: string,
  reasonId: string,
  itemRole: 'menuitem' | undefined,
) {
  return (
    <button
      key={key}
      type="button"
      role={itemRole}
      aria-disabled="true"
      aria-describedby={reasonId}
      className="turn-footer__withheld-item"
    >
      {label}
    </button>
  );
}

/** The reason, once per menu, above its withheld rows. */
function withheldReason(reasonId: string, reason: string) {
  return (
    <p
      key="withheld-reason"
      id={reasonId}
      className="turn-footer__withheld-reason"
    >
      {reason}
    </p>
  );
}

const loadConnectedAttachAnswerToTaskButton = () =>
  import('./AttachAnswerToTaskButton').then((module) => ({
    default: module.ConnectedAttachAnswerToTaskButton,
  }));

/**
 * The bubble's right-click opens its ⋯ (`OverflowMenuHandle`): the same rows,
 * anchored to the same trigger. Focus goes to the trigger first so the menu
 * returns it there on close. No trigger (the phone sheet's inline rows) means
 * no menu to open. An open, not a toggle: asked again while the menu is open,
 * it leaves focus in the menu.
 */
function useMenuHandle(
  handleRef: Ref<OverflowMenuHandle> | undefined,
  triggerRef: RefObject<HTMLButtonElement | null>,
  isOpen: boolean,
  openMenu: () => void,
) {
  useImperativeHandle(handleRef, () => ({
    open: () => {
      const trigger = triggerRef.current;
      if (!trigger) return false;
      if (isOpen) return true;
      trigger.focus();
      openMenu();
      return true;
    },
  }));
}

/**
 * `.turn-footer__overflow-menu`'s `min-width`. The placement math needs the
 * menu's widest guaranteed extent before the portalled box has been laid out,
 * so the two must move together (the CSS rule records the twin).
 */
const MENU_MIN_WIDTH_PX = 180;
/**
 * Estimated row box (`[role="menuitem"]` padding 8px 10px over one text line).
 * Like the dock More menu's estimate, this only has to pick the correct side
 * of the trigger, not equal the rendered height.
 */
const MENU_ROW_PX = 36;

/**
 * Placement of this file's portalled overflow menus (`useFixedMenuPlacement`).
 *
 * These menus open from inside a message bubble. Absolutely positioned there,
 * they were clipped by the surfaces around them — the side-mode transcript
 * rules give `.message` itself `overflow-x: hidden`, so the menu was cut off
 * at the bubble's own edge.
 *
 * Opens ABOVE the trigger, where the in-bubble menu always sat; a short
 * answer in a narrow left dock pins the viewport gutter instead of
 * right-aligning.
 */
const TURN_MENU_PLACEMENT = {
  preferredSide: 'above',
  minWidthPx: MENU_MIN_WIDTH_PX,
  rowPx: MENU_ROW_PX,
} as const;

type RestorePoint = { sessionId: string; turnId: string; time?: number };

export interface TurnActionsMenuProps {
  restorePoint?: RestorePoint;
  onAboutAnswer?: (trigger?: HTMLElement) => void;
  onCopyText?: () => void;
  redesigned?: boolean;
  taskTarget?: {
    followUpMessageId?: string;
    sessionId: string;
    turnId: string;
    projectId?: string;
    excerpt?: string;
  };
  forkSource?: ForkTurnSource | null;
  onForkFromTurn?: (source: ForkTurnSource) => void;
  /**
   * #4406: send the message that produced this answer again, in a fork that
   * keeps this answer where it is.
   */
  onRegenerate?: () => void;
  readText?: string;
  readAgent?: string;
  /**
   * #2211: the per-turn record surfaces. The transcript stays focused on the
   * answer; provenance and reasoning open as dialogs from this menu instead
   * of occupying disclosure rows inside the bubble.
   */
  provenance?: {
    /** The envelope exactly as the row received it; the card decides readability. */
    envelope: unknown;
    /** What the row's own chips already state, so the card can stand down. */
    statedInRow: TurnProvenanceStatedInRow;
    accountableHuman?: string | null;
    /** Share affordance, composed by the row and mounted only in the dialog. */
    shareContent?: React.ReactNode;
  };
  reasoning?: { content: string };
  customizeSignature?: boolean;
  /** Opens the menu from the bubble it belongs to (a right-click on it). */
  handleRef?: Ref<OverflowMenuHandle>;
  /**
   * #4404 (A40): the phone's answer sheet lists these rows itself, as the
   * user bubble's sheet does, instead of a second ⋯ whose popup clipped the
   * sheet's title.
   */
  inline?: boolean;
  withheld?: WithheldTurnActions;
}

function ReadAnswer({
  agent,
  text,
  close,
  role,
}: {
  agent?: string;
  text: string;
  close: () => void;
  role?: 'menuitem';
}) {
  const tts = useTTS(agent);
  if (!tts.supported) return null;
  return (
    <button
      type="button"
      role={role}
      onClick={() => {
        close();
        if (tts.speaking) tts.cancel();
        else tts.speak(text);
      }}
    >
      {tts.speaking ? 'Stop reading' : 'Read aloud'}
    </button>
  );
}

/** Lazy per-turn overflow, using the same focus primitive as app header menus. */
export default function TurnActionsMenu({
  restorePoint,
  onAboutAnswer,
  onCopyText,
  redesigned = false,
  readText,
  readAgent,
  taskTarget,
  forkSource,
  onForkFromTurn,
  onRegenerate,
  provenance,
  reasoning,
  customizeSignature,
  handleRef,
  inline = false,
  withheld,
}: TurnActionsMenuProps) {
  const withheldId = useId();
  const [view, setView] = useState<
    | 'closed'
    | 'menu'
    | 'picker'
    | 'restore'
    | 'provenance'
    | 'reasoning'
    | 'customize'
    | 'review'
    | 'follow'
  >('closed');
  const open = view === 'menu';
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = () =>
    setView((current) => (current === 'menu' ? 'closed' : current));
  const closeDialog = () => setView('closed');
  // Inside the phone's answer sheet: Regenerate leaves the chat, so it
  // closes the sheet too.
  const closeSheet = useContext(MessageDetailsCloseContext);

  const reasoningContent = reasoning?.content;
  const reasoningWordCount = useMemo(
    () => (reasoningContent ? countWords(reasoningContent) : 0),
    [reasoningContent],
  );
  const voice = useOptionalVoiceProviderContext();
  const canRead =
    voice?.stationVoice && voice.activeTTS?.isSupported && readText;
  const follow = taskTarget?.followUpMessageId;
  const rowCount =
    (canRead ? 1 : 0) +
    (customizeSignature ? 1 : 0) +
    (provenance || onAboutAnswer ? 1 : 0) +
    Number(Boolean(restorePoint)) +
    Number(Boolean(onCopyText)) +
    (reasoning && reasoningWordCount > 0 ? 1 : 0) +
    (taskTarget ? 1 : 0) +
    (follow ? 2 : 0) +
    (onRegenerate ? 1 : 0) +
    (forkSource && onForkFromTurn ? 1 : 0) +
    (withheld
      ? Number(Boolean(withheld.addToTask)) +
        Number(Boolean(withheld.regenerate)) +
        Number(Boolean(withheld.fork)) +
        Number(
          Boolean(withheld.addToTask || withheld.regenerate || withheld.fork),
        )
      : 0);
  const { position, place } = useFixedMenuPlacement(triggerRef, open, {
    ...TURN_MENU_PLACEMENT,
    rowCount,
  });

  /**
   * #2081. The trigger is NOT inside the menu container — portalled or not,
   * pressing it moves focus out of the container and `useMenuFocus` dismisses
   * the menu before the press becomes a click — after which `setView(open ? …)`
   * read the flushed `closed` and re-opened it. The menu could not be shut
   * from the control that opened it. The hook decides from the state at press
   * time. The open branch records the placement first: the trigger is the
   * anchor, and its rect is cheapest to read at the click that opens.
   */
  const triggerProps = useMenuTriggerToggle(
    open,
    () => {
      place();
      setView('menu');
    },
    close,
  );
  useMenuHandle(handleRef, triggerRef, open, () => {
    place();
    setView('menu');
  });

  // Menu items in the ⋯ popup; plain buttons in the phone sheet (`inline`),
  // where "Answer details" would repeat the sheet's own title. One list,
  // so the two presentations cannot offer different actions.
  const rows = (itemRole?: 'menuitem') => {
    const item = (key: string, label: ReactNode, onSelect: () => void) => (
      <button key={key} type="button" role={itemRole} onClick={onSelect}>
        {label}
      </button>
    );
    const taskAction = taskTarget ? (
      <LazyBoundary
        key="task"
        load={loadConnectedAttachAnswerToTaskButton}
        componentProps={{
          ...taskTarget,
          triggerLabel: ANSWER_TASK_LABEL,
          menuItem: itemRole === 'menuitem',
          onOpen: () => setView('picker'),
          onClose: () => setView('closed'),
          returnFocusTarget: triggerRef.current,
        }}
        pending={null}
        unavailable={() => (
          <span className="turn-footer__unavailable-note">
            {ANSWER_TASK_UNAVAILABLE}
          </span>
        )}
      />
    ) : null;
    const list = [
      canRead ? (
        <ReadAnswer
          agent={readAgent}
          key="listen"
          role={itemRole}
          close={close}
          text={canRead}
        />
      ) : null,
      customizeSignature
        ? item('customize', 'Customize', () => setView('customize'))
        : null,
      onAboutAnswer
        ? item('about-answer', 'About this answer', () => {
            close();
            closeSheet();
            onAboutAnswer(triggerRef.current ?? undefined);
          })
        : provenance && !redesigned
          ? item('provenance', itemRole ? 'Answer details' : 'Provenance', () =>
              setView('provenance'),
            )
          : null,
      reasoning && reasoningWordCount > 0
        ? item(
            'reasoning',
            `${redesigned ? 'Show reasoning' : 'Reasoning'} (${reasoningWordCount.toLocaleString()} ${reasoningWordCount === 1 ? 'word' : 'words'})`,
            () => setView('reasoning'),
          )
        : null,
      withheld?.addToTask && !taskAction
        ? withheldRow(
            'task-withheld',
            ANSWER_TASK_LABEL,
            `${withheldId}-reason`,
            itemRole,
          )
        : null,
      follow
        ? item('review', 'Review blocked Tasks…', () => setView('review'))
        : null,
      follow
        ? item('follow', 'Keep follow-up…', () => setView('follow'))
        : null,
      inline && taskAction ? (
        <div key="task" className="message-details__task-row">
          <span aria-hidden="true" className="message-details__task-measure">
            {ANSWER_TASK_LABEL}
          </span>
          <span aria-hidden="true" className="message-details__task-measure">
            {ANSWER_TASK_UNAVAILABLE}
          </span>
          {taskAction}
        </div>
      ) : (
        taskAction
      ),
      onRegenerate
        ? item('regenerate', 'Regenerate', () => {
            close();
            closeSheet();
            onRegenerate();
          })
        : null,
      withheld?.regenerate && !onRegenerate
        ? withheldRow(
            'regenerate-withheld',
            'Regenerate',
            `${withheldId}-reason`,
            itemRole,
          )
        : null,
      forkSource && onForkFromTurn
        ? item(
            'fork',
            redesigned ? 'New chat from here' : 'Fork from here…',
            () => {
              close();
              onForkFromTurn(forkSource);
            },
          )
        : withheld?.fork
          ? withheldRow(
              'fork-withheld',
              redesigned ? 'New chat from here' : 'Fork from here…',
              `${withheldId}-reason`,
              itemRole,
            )
          : null,
    ];
    if (restorePoint)
      list.push(
        <CheckpointRestoreButton
          key="restore"
          {...restorePoint}
          redesigned
          menuItem={itemRole === 'menuitem'}
          onStart={() => setView('restore')}
          onFinish={closeDialog}
        />,
      );
    if (onCopyText)
      list.push(
        item('copy', 'Copy text', () => {
          close();
          onCopyText();
        }),
      );
    if (redesigned) {
      const order = [
        'regenerate',
        'fork',
        'restore',
        'about-answer',
        'reasoning',
        'task',
        'copy',
      ];
      const rank = (node: ReactNode) => {
        const key =
          node && typeof node === 'object' && 'key' in node
            ? String(node.key)
            : '';
        const position = order.indexOf(key);
        return position < 0 ? order.length : position;
      };
      list.sort((a, b) => rank(a) - rank(b));
    }
    // The reason once, above the first row the chat's Station refuses.
    const firstWithheld = list.findIndex(
      (row) =>
        row !== null &&
        typeof row === 'object' &&
        'key' in row &&
        String(row.key).endsWith('-withheld'),
    );
    if (withheld && firstWithheld >= 0)
      list.splice(
        firstWithheld,
        0,
        withheldReason(`${withheldId}-reason`, withheld.reason),
      );
    return list;
  };

  const dialogs = (
    <>
      {view === 'review' && follow && taskTarget && (
        <LazyBoundary
          load={loadWorkReview}
          opens={{ title: 'Review blocked Tasks', closeLabel: 'Close review' }}
          componentProps={{
            projectSlug: taskTarget.projectId,
            onClose: closeDialog,
          }}
        />
      )}
      {view === 'follow' && follow && taskTarget && (
        <LazyBoundary
          load={loadFollowUp}
          opens={{ title: 'Keep a follow-up', closeLabel: 'Close follow-up' }}
          componentProps={{
            source: {
              sessionId: taskTarget.sessionId,
              turnId: taskTarget.turnId,
              messageId: follow,
            },
            excerpt: taskTarget.excerpt,
            onClose: closeDialog,
          }}
        />
      )}
      {view === 'customize' && (
        <LazyBoundary
          load={loadReplySignatureCustomization}
          opens={{
            title: 'Reply signature',
            closeLabel: 'Close reply signature',
          }}
          componentProps={{
            onClose: closeDialog,
            returnFocusTarget: triggerRef.current ?? undefined,
          }}
        />
      )}
      {view === 'provenance' && provenance && (
        <Dialog
          title="Provenance"
          subtitle="What Station observed about how this answer was produced."
          closeLabel="Close provenance"
          onClose={closeDialog}
          size="md"
          returnFocusTarget={triggerRef.current ?? undefined}
        >
          <TurnProvenanceCard
            provenance={provenance.envelope}
            statedInRow={provenance.statedInRow}
            accountableHuman={provenance.accountableHuman}
            shareContent={provenance.shareContent}
            defaultOpen
          />
        </Dialog>
      )}
      {view === 'reasoning' && reasoning && (
        <Dialog
          title="Reasoning"
          subtitle={`${reasoningWordCount.toLocaleString()} ${reasoningWordCount === 1 ? 'word' : 'words'} recorded for this turn.`}
          closeLabel="Close reasoning"
          onClose={closeDialog}
          size="md"
          returnFocusTarget={triggerRef.current ?? undefined}
        >
          <div
            className="turn-reasoning-dialog__body"
            style={{
              color: 'var(--text-secondary)',
              fontStyle: 'italic',
              lineHeight: 1.5,
              whiteSpace: 'pre-wrap',
            }}
          >
            {reasoning.content}
          </div>
        </Dialog>
      )}
    </>
  );

  if (inline)
    return (
      <>
        <fieldset className="message-details__menu" aria-label="Answer actions">
          {rows()}
        </fieldset>
        {dialogs}
      </>
    );

  return (
    <span className="turn-footer__actions-menu">
      <button
        ref={triggerRef}
        type="button"
        className="message__copy-btn turn-footer__overflow-trigger"
        aria-label="More answer actions"
        aria-haspopup="menu"
        aria-expanded={open}
        {...triggerProps}
      >
        <MoreActionsGlyph />
      </button>
      {/* The menu portals to the document — see `useFixedMenuPlacement` for
          why an in-bubble anchor cannot hold it. The picker and the #2211
          dialogs portal their own surfaces, and they keep this owner mounted
          after the menu closes on focus transfer, until the surface itself
          settles. */}
      {view !== 'closed' && (
        <>
          <AnchoredMenu
            open={open}
            keepMounted
            anchorRef={triggerRef}
            retainAnchorFocus={false}
            className="turn-footer__overflow-menu"
            label="Answer actions"
            style={position}
            onClose={close}
          >
            {rows('menuitem')}
          </AnchoredMenu>
          {dialogs}
        </>
      )}
    </span>
  );
}

const loadReviewDraft = () => import('../../views/work-follow-up/ReviewDraft');

export interface UserMessageActionsMenuProps {
  reviewMessage?: string;
  restorePoint?: RestorePoint;
  onCopyText?: () => void;
  redesigned?: boolean;
  forkSource?: ForkTurnSource | null;
  onForkFromTurn?: (source: ForkTurnSource) => void;
  onNewChatFromMessage?: () => void;
  /**
   * #4406: a fork before this message, opened with it in the composer. It
   * stands in for "New chat from this message" on a message that opened the
   * conversation, where the fork would be that same empty chat.
   */
  onEditAndResend?: () => void;
  /**
   * The message was not sent: its Edit lives here, beside the bubble's other
   * actions. "Send now" and "Discard" stand at the message itself.
   */
  onEditUnsent?: () => void;
  /**
   * Rewind the live engine's context to before this message
   * (`SessionRewind`). Present only where the session's engine declares an
   * in-place rewind and this turn can be its point.
   */
  onRewindToHere?: () => void;
  /**
   * A durable authored input that can be pinned to a Task. Listed here, like
   * an answer's "Add to Task", instead of as a standing button on every
   * user bubble. Not used inline: the phone sheet lists its own Task row.
   */
  taskTarget?: {
    sessionId: string;
    eventId: string;
    projectId?: string;
    excerpt?: string;
  };
  /**
   * Already inside a surface of its own (the phone's message sheet): the rows
   * render in place, with no second ⋯ to open.
   */
  inline?: boolean;
  /** Opens the menu from the bubble it belongs to (a right-click on it). */
  handleRef?: Ref<OverflowMenuHandle>;
  withheld?: WithheldTurnActions;
}

/** Overflow for a user bubble: fork or a new-chat seed (#2216). Copy is the
 * bubble's own icon button, never a second entry here. */
export function UserMessageActionsMenu({
  reviewMessage,
  restorePoint,
  onCopyText,
  redesigned = false,
  forkSource,
  onForkFromTurn,
  onNewChatFromMessage,
  onEditAndResend,
  onEditUnsent,
  onRewindToHere,
  taskTarget,
  inline = false,
  handleRef,
  withheld,
}: UserMessageActionsMenuProps) {
  const withheldId = useId();
  // 'picker': the Task dialog is open and this owner stays mounted (with the
  // menu hidden) until it settles, exactly as the answer menu does.
  const [view, setView] = useState<
    'closed' | 'menu' | 'picker' | 'restore' | 'review'
  >('closed');
  const open = view === 'menu';
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = () =>
    setView((current) => (current === 'menu' ? 'closed' : current));
  const closeSheet = useContext(MessageDetailsCloseContext);
  const canFork = Boolean(forkSource && onForkFromTurn);
  const pinsToTask = Boolean(taskTarget) && !inline;
  const newChatFromMessage =
    !canFork && (redesigned || !onEditAndResend)
      ? onNewChatFromMessage
      : undefined;
  const rowCount =
    Number(Boolean(reviewMessage)) +
    (pinsToTask ? 1 : 0) +
    (onEditAndResend ? 1 : 0) +
    (canFork ? 1 : 0) +
    (newChatFromMessage ? 1 : 0) +
    (onRewindToHere ? 1 : 0) +
    (onEditUnsent ? 1 : 0) +
    Number(Boolean(restorePoint)) +
    Number(Boolean(onCopyText)) +
    (withheld
      ? Number(Boolean(withheld.addToTask && !inline)) +
        Number(Boolean(withheld.editAndResend)) +
        Number(Boolean(withheld.fork)) +
        Number(
          Boolean(
            (withheld.addToTask && !inline) ||
              withheld.editAndResend ||
              withheld.fork,
          ),
        )
      : 0);
  const { position, place } = useFixedMenuPlacement(triggerRef, open, {
    ...TURN_MENU_PLACEMENT,
    rowCount,
  });
  const triggerProps = useMenuTriggerToggle(
    open,
    () => {
      place();
      setView('menu');
    },
    close,
  );
  useMenuHandle(handleRef, triggerRef, open, () => {
    place();
    setView('menu');
  });

  // In the ⋯ popup the rows are menu items (with the menu's arrow-key
  // focus); inline in the phone's sheet they are plain buttons in a group,
  // since nothing there gives them menu keyboard behaviour.
  const rows = (close: () => void, itemRole?: 'menuitem') => {
    const item = (label: string, onSelect: () => void) => (
      <button type="button" role={itemRole} onClick={onSelect}>
        {label}
      </button>
    );
    if (redesigned && onEditUnsent)
      return (
        <>
          {onCopyText &&
            item('Copy text', () => {
              close();
              onCopyText();
            })}
          {item('Edit', () => {
            close();
            closeSheet();
            onEditUnsent();
          })}
        </>
      );
    return (
      <>
        {reviewMessage && item('Draft review…', () => setView('review'))}
        {pinsToTask && taskTarget && (
          <LazyBoundary
            load={loadConnectedAttachUserInputToTaskButton}
            componentProps={{
              ...taskTarget,
              menuItem: true,
              onOpen: () => setView('picker'),
              onClose: () => setView('closed'),
              returnFocusTarget: triggerRef.current,
            }}
            pending={null}
            unavailable={() => (
              <span className="turn-footer__unavailable-note">
                Add to Task is unavailable.
              </span>
            )}
          />
        )}
        {withheld &&
          ((!pinsToTask && !inline && withheld.addToTask) ||
            (!onEditAndResend && withheld.editAndResend) ||
            (!canFork && withheld.fork)) &&
          withheldReason(`${withheldId}-reason`, withheld.reason)}
        {!pinsToTask &&
          !inline &&
          withheld?.addToTask &&
          withheldRow(
            'task-withheld',
            'Add to Task',
            `${withheldId}-reason`,
            itemRole,
          )}
        {onEditAndResend &&
          item('Edit and resend', () => {
            close();
            // In the phone sheet the fork's draft replaces the chat.
            closeSheet();
            onEditAndResend();
          })}
        {!onEditAndResend &&
          withheld?.editAndResend &&
          withheldRow(
            'edit-withheld',
            'Edit and resend',
            `${withheldId}-reason`,
            itemRole,
          )}
        {canFork &&
          forkSource &&
          onForkFromTurn &&
          item(redesigned ? 'New chat from here' : 'Fork from here…', () => {
            close();
            onForkFromTurn(forkSource);
          })}
        {!canFork &&
          withheld?.fork &&
          withheldRow(
            'fork-withheld',
            'Fork from here…',
            `${withheldId}-reason`,
            itemRole,
          )}
        {newChatFromMessage &&
          item(
            redesigned ? 'New chat from here' : 'New chat from this message',
            () => {
              close();
              newChatFromMessage();
            },
          )}
        {onRewindToHere &&
          item(
            redesigned ? 'Rewind chat to here…' : 'Rewind conversation to here',
            () => {
              close();
              closeSheet();
              onRewindToHere();
            },
          )}
        {restorePoint && (
          <CheckpointRestoreButton
            {...restorePoint}
            phase="baseline"
            redesigned
            menuItem={itemRole === 'menuitem'}
            onRewind={onRewindToHere}
            onStart={() => setView('restore')}
            onFinish={() => setView('closed')}
          />
        )}
        {onCopyText &&
          item('Copy text', () => {
            close();
            onCopyText();
          })}
        {onEditUnsent &&
          item('Edit', () => {
            close();
            closeSheet();
            onEditUnsent();
          })}
      </>
    );
  };
  const review = view === 'review' && reviewMessage && (
    <LazyBoundary
      load={loadReviewDraft}
      opens={{ title: 'Draft review', closeLabel: 'Close review' }}
      componentProps={{
        message: reviewMessage,
        onClose: () => setView('closed'),
      }}
    />
  );
  if (inline)
    return (
      <>
        <fieldset
          className="message-details__menu"
          aria-label="Message actions"
        >
          {rows(() => {})}
        </fieldset>
        {review}
      </>
    );
  return (
    <span className="turn-footer__actions-menu">
      <button
        ref={triggerRef}
        type="button"
        className="message__copy-btn turn-footer__overflow-trigger"
        aria-label="More message actions"
        aria-haspopup="menu"
        aria-expanded={open}
        {...triggerProps}
      >
        <MoreActionsGlyph />
      </button>
      {review}
      {view !== 'closed' && (
        <AnchoredMenu
          open={open}
          keepMounted
          anchorRef={triggerRef}
          retainAnchorFocus={false}
          className="turn-footer__overflow-menu"
          label="Message actions"
          style={position}
          onClose={close}
        >
          {rows(close, 'menuitem')}
        </AnchoredMenu>
      )}
    </span>
  );
}
