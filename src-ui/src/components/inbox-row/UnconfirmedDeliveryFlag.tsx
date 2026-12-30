import type { TurnDeliveryOutcome } from '@kontourai/station-contracts/orchestration';
import { useEffect, useRef, useState } from 'react';
import { toastStore } from '../../contexts/ToastContext';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { recheckChatMessageDelivery } from '../../hooks/useMessageDeliveryState';
import { describeStationFailure } from '../../utils/stationFailure';
import type { WorkFacts } from '../../views/home/work-facts';
import { Button } from '../Button';
import {
  deliveryCheckResult,
  LAST_MESSAGE_UNCONFIRMED_LABEL,
} from '../chat/deliveryLabels';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { WarningGlyph } from '../icons/Glyph';

const OPEN_TO_CHECK = 'Open the chat to check it.';

/** How long after a settling Check its answer is still news. */
const RESULT_FRESH_MS = 15_000;

/**
 * #5398: the inbox row's flag for a conversation that holds a message this
 * device sent whose delivery nothing can confirm. The row keeps the status
 * its ladder gives it (Done, Failed, Idle…) and its lane; this line says the
 * rest. Check asks Station once about the newest unconfirmed messages the
 * row lists (at most `CHECK_LIMIT`), each through the chat that holds it
 * (two chats can hold one conversation), and reports the most serious
 * answer (`inboxCheckResult`); it never resends. The message's own delivery
 * note in the chat has the same Check and the other recovery actions.
 *
 * A Check whose every answer settles its message removes the flag, and with
 * it this line. That answer is then said once more through the shared
 * notifications, which are announced. Only that: a flag that leaves the
 * screen for any other reason (navigation, a filter, a closed dock) says
 * nothing, and neither does an answer that leaves the flag in place.
 *
 * `checkable` is false for a row this Station cannot check from here (a
 * conversation on another Station): the flag says to open the chat instead.
 */
export default function UnconfirmedDeliveryFlag({
  turns,
  checkable,
  title,
  id,
  checkTurn,
  checkTabIndex,
}: {
  checkTabIndex?: number;
  turns: NonNullable<WorkFacts['unconfirmedDelivery']>;
  checkable: boolean;
  checkTurn?: (
    turn: NonNullable<WorkFacts['unconfirmedDelivery']>[number],
    byItself?: boolean,
  ) => Promise<TurnDeliveryOutcome | undefined>;
  /** The row's title, so each row's Check has its own accessible name. */
  title: string;
  /** The flag text's id, which the row's open button is described by. */
  id: string;
}) {
  const connection = useOptionalConversationConnection()?.station;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const titleRef = useRef(title);
  titleRef.current = title;
  /** The last Check's answer, when every message it asked about settled. */
  const settled = useRef<{ text: string; at: number } | null>(null);
  const flagRef = useRef<HTMLDivElement>(null);
  const checkRef = useRef<HTMLButtonElement>(null);
  /** A press while a Check runs is ignored, so one press is one lookup each. */
  const running = useRef(false);
  /** Check held keyboard focus when its answer settled the message. */
  const focusedAtSettle = useRef(false);
  const checkDeliveries = async (byItself = false) => {
    const { checkInboxDeliveries } = await import('../../lib/deliveryLookup');
    return checkInboxDeliveries(turns, (turn) =>
      checkTurn
        ? checkTurn(turn, byItself)
        : recheckChatMessageDelivery(
            turn.chatSessionId,
            turn.clientTurnId,
            connection,
            byItself,
          ),
    );
  };
  useEffect(() => {
    // The row outlives its flag; it takes focus back when the flag goes.
    const row = flagRef.current?.closest('.inbox-row');
    return () => {
      const answer = settled.current;
      if (!answer || Date.now() - answer.at >= RESULT_FRESH_MS) return;
      toastStore.show(
        `${titleRef.current.replace(/[.!?]+$/, '')}: ${answer.text}`,
      );
      if (
        focusedAtSettle.current &&
        row?.isConnected &&
        (!document.activeElement || document.activeElement === document.body)
      )
        row.querySelector<HTMLButtonElement>('.inbox-row__open')?.focus();
    };
  }, []);
  useBackgroundStatusReconciliation({
    active: checkable && turns.length > 0,
    resetKey: turns.map((turn) => turn.clientTurnId).join(','),
    initialDelayMs: 2_500,
    intervalsMs: [4_000, 8_000],
    check: async () => {
      if (running.current) return 'pending';
      running.current = true;
      try {
        return (await checkDeliveries(true)).settled ? 'settled' : 'pending';
      } finally {
        running.current = false;
      }
    },
  });
  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setResult(null);
    settled.current = null;
    try {
      const result = await checkDeliveries();
      const text = inboxCheckResult(result.outcomes, result.remaining);
      setResult(text);
      if (text && result.settled) {
        settled.current = { text, at: Date.now() };
        focusedAtSettle.current = document.activeElement === checkRef.current;
      }
    } catch (error) {
      // The same translation the message's own Check uses.
      setResult(describeStationFailure(error).body);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <div
      ref={flagRef}
      className="inbox-row__flag"
      data-testid="inbox-row-unconfirmed-flag"
    >
      <WarningGlyph className="inbox-row__flag-glyph" />
      <span id={id} className="inbox-row__flag-text">
        {LAST_MESSAGE_UNCONFIRMED_LABEL}
        {checkable ? '' : `. ${OPEN_TO_CHECK}`}
      </span>
      {checkable && (
        // Never `disabled` while it runs: a disabled button drops keyboard
        // focus to the page, and the next Tab would start from the top.
        <Button
          ref={checkRef}
          tabIndex={checkTabIndex}
          variant="ghost"
          tone="link"
          className="inbox-row__flag-action"
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          aria-label={`Check delivery in ${title}`}
          onClick={() => void run()}
        >
          Check
        </Button>
      )}
      <span className="inbox-row__flag-result" role="status">
        {result}
      </span>
    </div>
  );
}

/** One Check answer's weight for the inbox row: most serious first. */
const CHECK_ANSWER_ORDER = [
  'not-received',
  'cannot-confirm',
  'received',
  'started',
] as const;
type CheckAnswer = (typeof CHECK_ANSWER_ORDER)[number];

/** `undefined` is no answer (nothing to check): it is left out. */
function checkAnswer(
  outcome: TurnDeliveryOutcome | undefined,
): CheckAnswer | undefined {
  if (outcome === undefined) return undefined;
  if (outcome === 'not-received' || outcome === 'started') return outcome;
  if (outcome === 'received' || outcome === 'queued') return 'received';
  return 'cannot-confirm';
}

function oneOrMany(count: number) {
  return count === 1 ? 'it' : 'them';
}

/** The answer, then where to act on it: one sentence each. */
function answerSentences(
  worst: CheckAnswer,
  count: number,
  total: number,
): { answer: string; action?: string } {
  const some = `${count === total ? total : `${count} of ${total}`} ${
    total === 1 ? 'message' : 'messages'
  }`;
  const them = oneOrMany(count);
  switch (worst) {
    case 'not-received':
      return {
        answer: `Station did not receive ${some}.`,
        action: `Open the chat to retry ${them}`,
      };
    case 'cannot-confirm':
      return {
        answer: `Station still can’t confirm ${some}.`,
        action: `Open the chat to discard ${them}`,
      };
    case 'received':
      return {
        answer: `Station has ${some}; the agent has not started ${them}.`,
      };
    default:
      return { answer: `The agent started ${some}.` };
  }
}

/**
 * What one inbox-row Check found across the messages it asked about (#5398),
 * oldest first. A single answer reads as the message note's sentence.
 * Several name the most serious answer first, with its count, and where to
 * act, so a message Station never received is never hidden behind another
 * one's good news. `remaining` counts the messages left unchecked; the line
 * stays at two sentences.
 */
function inboxCheckResult(
  outcomes: readonly (TurnDeliveryOutcome | undefined)[],
  remaining = 0,
): string | null {
  const answered = outcomes.filter((outcome) => outcome !== undefined);
  const answers = answered.map(checkAnswer);
  const more = remaining > 0 ? ` and check ${remaining} more` : '';
  const checkMore = `Open the chat to check ${remaining} more.`;
  if (answered.length === 0) {
    const nothing = deliveryCheckResult(undefined);
    return remaining > 0 ? `${nothing} ${checkMore}` : nothing;
  }
  const worst =
    CHECK_ANSWER_ORDER.find((answer) => answers.includes(answer)) ??
    'cannot-confirm';
  if (answered.length === 1 && remaining === 0) {
    const sentence = deliveryCheckResult(answered[0]);
    return worst === 'cannot-confirm'
      ? `${sentence} Open the chat to discard it.`
      : sentence;
  }
  const count = answers.filter((answer) => answer === worst).length;
  const { answer, action } = answerSentences(worst, count, answered.length);
  if (action) return `${answer} ${action}${more}.`;
  return remaining > 0 ? `${answer} ${checkMore}` : answer;
}
