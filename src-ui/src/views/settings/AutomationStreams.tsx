import {
  AUTOMATION_EXECUTION_LIMITS,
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
import { useCoarseNow } from '../../hooks/useCoarseNow';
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

type StreamState = Readonly<{
  stream: AutomationPollStream;
  armed: boolean;
  words: StreamStateWords;
  record?: AutomationPollStreamRecord;
  /** Stopped until a person starts it again from now. */
  stopped: boolean;
}>;

/** Whether a source is looked at at all: on, and not revoked. */
export function sourceIsOn(source: AutomationSourceProjection): boolean {
  return source.enabled && source.revokedAt === undefined;
}

/**
 * The rows a source shows: a stream that is armed, or that has a record to
 * report. A stream with neither says nothing a person needs.
 */
export function streamStates(
  source: AutomationSourceProjection,
  rules: readonly AutomationRule[],
  poll: AutomationPollRecord | undefined,
): StreamState[] {
  const armed = armedAutomationPollStreams(source, rules, true);
  return AUTOMATION_POLL_STREAMS.flatMap((stream) => {
    const record = poll?.streams?.find((entry) => entry.stream === stream);
    const isArmed = armed.includes(stream);
    const stopped =
      record?.reason === 'invalid_cursor' ||
      record?.reason === 'repository_changed';
    if (!isArmed && !record) return [];
    const words: StreamStateWords = !sourceIsOn(source)
      ? AUTOMATION_STREAM_IDLE_WORDS.sourceOff
      : !isArmed
        ? AUTOMATION_STREAM_IDLE_WORDS.noRule
        : !record
          ? AUTOMATION_STREAM_IDLE_WORDS.firstLook
          : record.reason
            ? AUTOMATION_STREAM_REASON_WORDS[record.reason]
            : AUTOMATION_STREAM_IDLE_WORDS.working;
    return [
      {
        stream,
        armed: isArmed,
        words,
        ...(record ? { record } : {}),
        stopped: isArmed && stopped,
      },
    ];
  });
}

/**
 * The source's health from its armed streams only, or nothing when none is
 * armed: a person must act ("Needs you"), something to watch ("Needs a
 * look"), at least one stream working, or, when every armed stream is
 * neutral (not looked at yet, waiting), that neutral state.
 */
export function sourceHealth(
  states: readonly StreamState[],
): StreamStateWords | undefined {
  const armed = states.filter((state) => state.armed);
  if (armed.length === 0) return undefined;
  const tones = new Set(armed.map((state) => state.words.tone));
  if (tones.has('negative')) return { label: 'Needs you', tone: 'negative' };
  if (tones.has('caution')) return { label: 'Needs a look', tone: 'caution' };
  if (tones.has('positive')) return { label: 'Working', tone: 'positive' };
  const labels = new Set(armed.map((state) => state.words.label));
  return {
    label: labels.size === 1 ? armed[0].words.label : 'Waiting',
    tone: 'neutral',
  };
}

/** How often the rows' relative times move on. */
export const AUTOMATION_STREAM_CLOCK_MS = 30_000;

/** How often the section reads the streams' records again while shown. */
export const AUTOMATION_STREAM_REFRESH_MS = 60_000;

function lookTimes(
  state: StreamState,
  now: number,
  intervalMs: number,
): string | undefined {
  const record = state.record;
  if (!record) return undefined;
  const last = `Looked ${relativeTimeAgoFromIso(record.lastPolledAt, now)}`;
  if (!state.armed || !record.nextDueAt) return last;
  const next = Date.parse(record.nextDueAt);
  // A look more than one interval late has not happened as planned.
  if (now - next > intervalMs) return `${last} · Overdue`;
  return `${last} · next ${next <= now ? 'now' : clockTime(next, now)}`;
}

function detailOf(state: StreamState, now: number): string | undefined {
  if (state.record?.reason === 'incomplete')
    return behindWords(state.record.behind) ?? state.words.detail;
  if (state.record?.reason === 'rate_limited' && state.record.retryAt)
    return `GitHub’s request allowance is used up until ${clockTime(Date.parse(state.record.retryAt), now)}.`;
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
  const now = useCoarseNow(undefined, {
    intervalMs: AUTOMATION_STREAM_CLOCK_MS,
  });
  const intervalMs =
    (source.kind === 'github-poll' ? source.pollIntervalMs : undefined) ??
    AUTOMATION_EXECUTION_LIMITS.defaultPollIntervalMs;
  const label = confirming ? AUTOMATION_STREAM_LABELS[confirming] : '';
  return (
    <>
      <ul
        className="automations__streams"
        aria-label={`Streams of ${source.name}`}
      >
        {states.map((state) => {
          const times = lookTimes(state, now, intervalMs);
          const detail = detailOf(state, now);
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
