import {
  AUTOMATION_POLL_STREAMS,
  type AutomationPollRecord,
  type AutomationPollStream,
  type AutomationPollStreamRecord,
  type AutomationRule,
  type AutomationSourceProjection,
  armedAutomationPollStreams,
  type GitHubNewItemResource,
} from '@kontourai/station-contracts/automation';
import { useResetAutomationPollStream } from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { StatusChip } from '../../components/StatusChip';
import { errorText } from '../../utils/errorText';
import { clockTime, relativeTimeAgoFromIso } from '../../utils/relativeTime';
import {
  AUTOMATION_STREAM_IDLE_WORDS,
  AUTOMATION_STREAM_LABELS,
  AUTOMATION_STREAM_REASON_WORDS,
  behindWords,
  type StreamStateWords,
} from './automationReasons';

/**
 * #5869: one row per stream a GitHub poll source can look at (workflow runs,
 * new issues, new pull requests), with the new item triggers preview on.
 * Whether a stream is armed comes from the configuration and the preview,
 * the same rule the poller follows (`armedAutomationPollStreams`), never
 * from its last record: a stream whose rules were removed keeps its last
 * record but says nothing about the source now.
 */

export type StreamState = Readonly<{
  stream: AutomationPollStream;
  armed: boolean;
  words: StreamStateWords;
  record?: AutomationPollStreamRecord;
  /** Stopped until a person starts it again from now. */
  stopped: boolean;
}>;

export function streamStates(
  source: AutomationSourceProjection,
  rules: readonly AutomationRule[],
  poll: AutomationPollRecord | undefined,
): StreamState[] {
  const armed = armedAutomationPollStreams(source, rules, true);
  return AUTOMATION_POLL_STREAMS.map((stream) => {
    const record = poll?.streams?.find((entry) => entry.stream === stream);
    const isArmed = armed.includes(stream);
    const stopped =
      record?.reason === 'invalid_cursor' ||
      record?.reason === 'repository_changed';
    const words: StreamStateWords =
      !source.enabled || source.revokedAt !== undefined
        ? AUTOMATION_STREAM_IDLE_WORDS.sourceOff
        : !isArmed
          ? AUTOMATION_STREAM_IDLE_WORDS.noRule
          : !record
            ? AUTOMATION_STREAM_IDLE_WORDS.firstLook
            : record.reason
              ? AUTOMATION_STREAM_REASON_WORDS[record.reason]
              : AUTOMATION_STREAM_IDLE_WORDS.working;
    return {
      stream,
      armed: isArmed,
      words,
      ...(record ? { record } : {}),
      stopped: isArmed && stopped,
    };
  });
}

const TONE_RANK = { negative: 3, caution: 2 } as const;

/**
 * The source's health from its armed streams only: the worst of them, or
 * nothing when none is armed.
 */
export function sourceHealth(
  states: readonly StreamState[],
): StreamStateWords | undefined {
  const armed = states.filter((state) => state.armed);
  if (armed.length === 0) return undefined;
  const worst = armed.reduce((a, b) =>
    (TONE_RANK[b.words.tone as keyof typeof TONE_RANK] ?? 0) >
    (TONE_RANK[a.words.tone as keyof typeof TONE_RANK] ?? 0)
      ? b
      : a,
  );
  return worst.words.tone === 'negative'
    ? { label: 'Needs you', tone: 'negative' }
    : worst.words.tone === 'caution'
      ? { label: 'Needs a look', tone: 'caution' }
      : { label: 'Working', tone: 'positive' };
}

function lookTimes(state: StreamState, now: number): string | undefined {
  const record = state.record;
  if (!record) return undefined;
  const last = `Looked ${relativeTimeAgoFromIso(record.lastPolledAt, now)}`;
  if (!state.armed || !record.nextDueAt) return last;
  const next = Date.parse(record.nextDueAt);
  return `${last} · next ${next <= now ? 'now' : clockTime(next, now)}`;
}

function detailOf(state: StreamState): string | undefined {
  if (state.record?.reason === 'incomplete')
    return behindWords(state.record.behind) ?? state.words.detail;
  if (state.record?.reason === 'rate_limited' && state.record.retryAt)
    return `GitHub’s request allowance is used up until ${clockTime(Date.parse(state.record.retryAt), Date.now())}.`;
  return state.words.detail;
}

export function AutomationStreamRows({
  source,
  states,
}: {
  source: AutomationSourceProjection;
  states: readonly StreamState[];
}) {
  const reset = useResetAutomationPollStream();
  const [confirming, setConfirming] = useState<GitHubNewItemResource>();
  const now = Date.now();
  const label = confirming ? AUTOMATION_STREAM_LABELS[confirming] : '';
  return (
    <>
      <ul
        className="automations__streams"
        aria-label={`Streams of ${source.name}`}
      >
        {states.map((state) => {
          const times = lookTimes(state, now);
          const detail = detailOf(state);
          return (
            <li
              key={state.stream}
              className="automations__stream"
              data-testid={`automation-stream-${source.id}-${state.stream}`}
            >
              <span className="automations__stream-name">
                {AUTOMATION_STREAM_LABELS[state.stream]}
              </span>
              <StatusChip tone={state.words.tone}>
                {state.words.label}
              </StatusChip>
              {times ? (
                <span className="automations__note">{times}</span>
              ) : null}
              {detail ? (
                <span className="automations__note automations__stream-detail">
                  {detail}
                </span>
              ) : null}
              {state.stopped && state.stream !== 'workflow_run' ? (
                <Button
                  onClick={() =>
                    setConfirming(state.stream as GitHubNewItemResource)
                  }
                >
                  Start again from now
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <ConfirmModal
        isOpen={confirming !== undefined}
        variant="warning"
        title={`Start ${label.toLowerCase()} again from now?`}
        message="Items opened while it was stopped won’t start runs. The next look starts from the newest one."
        confirmLabel="Start again"
        pending={reset.isPending}
        error={reset.isError ? errorText(reset.error) : null}
        onCancel={() => {
          reset.reset();
          setConfirming(undefined);
        }}
        onConfirm={() => {
          if (!confirming) return;
          reset.mutate(
            { sourceId: source.id, stream: confirming },
            { onSuccess: () => setConfirming(undefined) },
          );
        }}
      />
    </>
  );
}
