import type {
  ConnectionRecoveryOutcomeReason,
  ConnectionRecoveryProjection,
} from '@kontourai/station-contracts/connection-recovery';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useEffect, useId, useRef, useState } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useUsageLimitRecovery } from '../../hooks/useUsageLimitRecovery';
import type { ChatSession } from '../../types';
import { clearSnooze, writeSnooze } from '../../utils/activity-snooze-store';
import { clockTime } from '../../utils/relativeTime';
import { somebodyElsesPart } from '../../utils/stationFailure';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { useWarningVisibility } from '../notifications/hidden-warnings';
import './UsageLimitBanner.css';

/**
 * #3157: how long a retired stop's reason stays up. The reason is information,
 * not a task: it clears itself, and Dismiss clears it sooner.
 */
const NOTICE_MS = 10_000;
/** Past the reset, the server settles the stop on its own timer; read it after. */
const SETTLE_MS = 1_500;
const MAX_TIMER_MS = 2 ** 31 - 1 - SETTLE_MS;

/**
 * "Continue on" changes the connection's active account: every chat that
 * starts or restarts on it without its own pinned profile uses it, including
 * other people's and restored chats.
 */
const SWITCH_DISCLOSURE =
  'Chats that start or restart on this connection use this account, for everyone.';

const RETIRED_COPY: Record<ConnectionRecoveryOutcomeReason, string> = {
  'auto-resume-off': 'Auto-resume is off.',
  superseded: 'Auto-resume canceled: a newer message was sent.',
  'request-pending':
    'Auto-resume canceled: the conversation was waiting on a request.',
  'session-ended': 'Auto-resume canceled: the session has ended.',
  'access-ended': 'Not continued by itself. Send a message to go on.',
  'user-canceled': 'Auto-resume canceled.',
};

/**
 * What a stop that was waiting (or being resumed) settled into, in words. Every
 * outcome that ends a wait says so: nothing settles silently. `succeeded` is
 * the resumed turn's own result, which the conversation shows.
 */
function settledNotice(recovery: ConnectionRecoveryProjection): string | null {
  switch (recovery.outcome) {
    case 'canceled':
      return recovery.outcomeReason
        ? RETIRED_COPY[recovery.outcomeReason]
        : 'Auto-resume was canceled.';
    case 'failed':
      return "Resume didn't go through. Send a message to continue.";
    case 'indeterminate':
    case 'compensation-required':
      return 'Resume may not have gone through. Check the conversation before trying again.';
    default:
      return null;
  }
}

const isWaiting = (recovery: ConnectionRecoveryProjection | null) =>
  recovery?.usageLimit === true &&
  (recovery.outcome === 'armed' || recovery.outcome === 'manual');

/**
 * The banner on a conversation whose latest turn ended on a provider usage
 * limit. It reads the server's recovery projection and renders only what that
 * projection says is still actionable: a settled stop never offers Resume now
 * or Cancel again. `active` is the snapshot's verdict that the conversation is
 * limited, and `refreshKey` changes with each snapshot update, which is the
 * only reason it re-reads besides the reset time passing.
 */
export function UsageLimitBanner({
  apiBase,
  scope,
  session,
  summary,
}: {
  apiBase: string;
  scope: ApiRequestScope | undefined;
  session: Pick<
    ChatSession,
    'id' | 'conversationId' | 'currentSessionId' | 'usageLimitStopped' | 'title'
  >;
  summary:
    | Pick<
        OrchestrationSessionSummary,
        | 'threadId'
        | 'eventCount'
        | 'updatedAt'
        | 'lastEventMethod'
        | 'lastRuntimeErrorUsageLimit'
      >
    | null
    | undefined;
}) {
  // The Session the limit stopped: the dock's own correlation (see
  // `useChatDockViewModel`), so the banner reads the intent the server armed.
  const threadId =
    summary?.threadId ??
    (session.currentSessionId || session.conversationId || session.id);
  // The chat's own hold flag (live `runtime.error`, snapshots) or the server
  // summary the dock already holds. A chat opened fresh gets no snapshot after
  // it exists, so the flag alone would miss a limit that stopped it earlier.
  const active =
    session.usageLimitStopped === true ||
    (summary?.lastEventMethod === 'runtime.error' &&
      summary.lastRuntimeErrorUsageLimit === true);
  const refreshKey = `${summary?.eventCount ?? ''}:${summary?.updatedAt ?? ''}`;
  return (
    <UsageLimitBannerFor
      key={threadId}
      apiBase={apiBase}
      scope={scope}
      threadId={threadId}
      chatTitle={session.title}
      snoozeId={session.conversationId || session.id}
      active={active}
      refreshKey={refreshKey}
    />
  );
}

function UsageLimitBannerFor({
  apiBase,
  scope,
  threadId,
  chatTitle,
  snoozeId,
  active,
  refreshKey,
}: {
  apiBase: string;
  scope: ApiRequestScope | undefined;
  threadId: string;
  chatTitle: string;
  /** The chat's inbox item id: "Resume at <reset>" snoozes it until then. */
  snoozeId: string;
  active: boolean;
  refreshKey: string;
}) {
  // A banner that showed a waiting or resuming stop keeps reading until that
  // stop settles, even after the conversation stops looking limited (a newer
  // message clears the hold), so the reason it settled for can be said.
  const { namespace } = useAuthorityPersistence();
  const [engaged, setEngaged] = useState(false);
  const enabled = active || engaged;
  const {
    recovery,
    refetch,
    resume,
    resumeAtReset,
    hold,
    continueOnProfiles,
    continueOnStopId,
    continueOn,
  } = useUsageLimitRecovery({
    apiBase,
    scope,
    threadId,
    enabled,
  });
  const [notSwitched, setNotSwitched] = useState(false);
  /**
   * The account a switch went to. A switch resumes its own stop, so it is
   * cleared as soon as any stop waits again: a later stop never reports it.
   */
  const [switched, setSwitched] = useState<{ label: string } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [notice, setNotice] = useState<string | null>(null);
  const wasEngaged = useRef(false);
  const titleId = useId();
  const { hidden, onHide } = useWarningVisibility(
    `usage-limit:${threadId}`,
    active && recovery?.usageLimit && recovery.outcome === 'armed'
      ? {
          label: `Usage limit reached · ${chatTitle}`,
          fingerprint: JSON.stringify([
            recovery.updatedAt,
            recovery.dueAt,
            recovery.outcome,
            recovery.autoResume,
            recovery.admission?.reason,
          ]),
        }
      : active && !recovery
        ? undefined
        : null,
  );

  const firstRefresh = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey is the trigger.
  useEffect(() => {
    if (firstRefresh.current) {
      firstRefresh.current = false;
      return;
    }
    if (enabled) void refetch();
  }, [refreshKey]);

  const dueMs = recovery?.dueAt ? Date.parse(recovery.dueAt) : Number.NaN;
  const refreshAt = recovery?.admission?.retryAt ?? recovery?.dueAt;
  const refreshMs = refreshAt ? Date.parse(refreshAt) : Number.NaN;
  useEffect(() => {
    if (!enabled || !Number.isFinite(refreshMs)) return;
    const wait = refreshMs - Date.now();
    if (wait <= 0) {
      setNowMs(Date.now());
      return;
    }
    // The server arms only within a day; a larger delay would overflow the
    // timer and fire at once.
    if (wait > MAX_TIMER_MS) return;
    const timer = setTimeout(() => {
      setNowMs(Date.now());
      void refetch();
    }, wait + SETTLE_MS);
    return () => clearTimeout(timer);
  }, [enabled, refreshMs, refetch]);

  // A stop this view watched wait, and that a read then shows no longer
  // waiting, says how it settled, briefly: that one read is the last. Engaging
  // only while the stop waits keeps a resumed stop (which a Claude or Codex
  // turn never moves past `resumed`) from re-reading on every summary update.
  // A settlement already in the past when the view opened is not news.
  useEffect(() => {
    if (recovery?.usageLimit === true && isWaiting(recovery)) {
      wasEngaged.current = true;
      setEngaged(true);
      setNotice(null);
      // A switch resumes its own stop, so a stop waiting again is a new one.
      setSwitched(null);
      return;
    }
    // A stop no longer waiting cannot still be "not switched".
    setNotSwitched(false);
    if (!wasEngaged.current || recovery?.usageLimit !== true) return;
    // `resumed` is not an ending: the dispatch is in flight and can still end
    // failed, indeterminate or canceled. Reads stop being forced, but the next
    // natural one (the hold coming back on, or a summary update while active)
    // still says how it ended.
    setEngaged(false);
    if (recovery.outcome === 'resumed') return;
    wasEngaged.current = false;
    setNotice(settledNotice(recovery));
  }, [recovery]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // Nobody may have been looking when it settled, and the work doesn't come
  // back by itself: this one stays until the conversation goes on.
  if (
    active &&
    recovery?.usageLimit &&
    recovery.outcome === 'canceled' &&
    recovery.outcomeReason === 'access-ended'
  )
    return (
      <section
        className="usage-limit-banner usage-limit-banner--notice"
        aria-label="Usage limit"
        data-testid="usage-limit-banner"
      >
        <p className="usage-limit-banner__body" role="status">
          {RETIRED_COPY['access-ended']}
        </p>
      </section>
    );

  if (notice)
    return (
      <section
        className="usage-limit-banner usage-limit-banner--notice"
        aria-label="Usage limit"
        data-testid="usage-limit-banner"
      >
        <p className="usage-limit-banner__body" role="status">
          {notice}
        </p>
        <div className="usage-limit-banner__actions">
          <Button size="sm" onClick={() => setNotice(null)}>
            Dismiss
          </Button>
        </div>
      </section>
    );

  // The actions and the resuming line speak for a conversation that still
  // looks limited; once a newer turn has started they would be stale.
  if (!active) return null;

  if (!isWaiting(recovery)) {
    if (recovery?.usageLimit && recovery.outcome === 'resumed')
      return (
        <section
          className="usage-limit-banner"
          aria-label="Usage limit"
          data-testid="usage-limit-banner"
        >
          <p className="usage-limit-banner__body" role="status">
            {switched
              ? `Resuming on ${switched.label}, now this connection’s account for everyone.`
              : 'Resuming this conversation…'}
          </p>
        </section>
      );
    return null;
  }

  if (hidden) return null;

  const dueKnown = Number.isFinite(dueMs) && recovery?.dueAt !== undefined;
  const resetPassed = dueKnown && dueMs <= nowMs;
  const resetLabel = dueKnown
    ? clockTime(Date.parse(recovery?.dueAt as string), nowMs)
    : undefined;
  const autoOn = recovery?.outcome === 'armed' && recovery.autoResume === true;
  // A stop still waiting for a known reset can be decided for this stop
  // alone: resume at the reset, or don't, whatever the setting says.
  const canChoose = recovery?.outcome === 'armed' && dueKnown && !resetPassed;
  const blocked = recovery?.admission?.state === 'blocked';
  const body = blocked
    ? recovery.admission?.reason === 'scan-unavailable'
      ? 'Automatic recovery is paused: saved credential recovery records cannot be read.'
      : 'Automatic recovery is paused: a previous credential change is unconfirmed.'
    : autoOn
      ? 'Resumes automatically.'
      : dueKnown
        ? null
        : 'Reset time unknown. Resume when your limit is back.';
  const failure =
    resume.error ?? resumeAtReset.error ?? hold.error ?? continueOn.error;
  const busy =
    resume.isPending ||
    resumeAtReset.isPending ||
    hold.isPending ||
    continueOn.isPending;
  const continueOnActions = continueOnProfiles.map((profile) => ({
    key: `continue-on:${profile.ref}`,
    label: `Continue on ${profile.label || profile.ref}`,
    ref: profile.ref,
    account: profile.label || profile.ref,
  }));
  const continueOnProfile = (profileRef: string, label: string) => {
    if (!continueOnStopId) return;
    setNotSwitched(false);
    continueOn.mutate(
      { profileRef, stopId: continueOnStopId },
      {
        onSuccess: ({ result }) => {
          setNotSwitched(result?.kind === 'not-switched');
          if (result?.kind === 'resumed') setSwitched({ label });
        },
      },
    );
  };
  const resumeNowButton = (
    <Button
      variant={canChoose && !autoOn ? 'secondary' : 'primary'}
      size="sm"
      pending={resume.isPending}
      pendingLabel="Resuming…"
      disabled={busy}
      title={
        dueKnown && !resetPassed
          ? 'Your limit may not have reset yet.'
          : undefined
      }
      onClick={() => {
        setNotSwitched(false);
        resume.mutate();
      }}
    >
      Resume now
    </Button>
  );
  const resumeAtButton =
    canChoose && !autoOn ? (
      <Button
        variant="primary"
        size="sm"
        pending={resumeAtReset.isPending}
        pendingLabel="Saving…"
        disabled={busy}
        onClick={() => {
          setNotSwitched(false);
          resumeAtReset.mutate(undefined, {
            onSuccess: () =>
              writeSnooze(snoozeId, dueMs, Date.now(), namespace),
          });
        }}
      >
        Resume at {resetLabel}
      </Button>
    ) : undefined;
  const dontResumeButton =
    canChoose && autoOn ? (
      <Button
        size="sm"
        pending={hold.isPending}
        pendingLabel="Saving…"
        disabled={busy}
        onClick={() => {
          setNotSwitched(false);
          hold.mutate(undefined, {
            onSuccess: () => clearSnooze(snoozeId, Date.now(), namespace),
          });
        }}
      >
        Don't resume
      </Button>
    ) : undefined;

  const secondary = resumeAtButton ? resumeNowButton : dontResumeButton;
  // "Continue on <label>" takes the free labelled slot when there is one;
  // otherwise, and for any further account, it waits behind the menu.
  const [firstContinueOn, ...moreContinueOn] = continueOnActions;
  const continueOnButton =
    !secondary && firstContinueOn ? (
      <Button
        size="sm"
        pending={continueOn.isPending}
        pendingLabel="Switching…"
        disabled={busy}
        title={SWITCH_DISCLOSURE}
        onClick={() =>
          continueOnProfile(firstContinueOn.ref, firstContinueOn.account)
        }
      >
        {firstContinueOn.label}
      </Button>
    ) : undefined;
  const overflow = (continueOnButton ? moreContinueOn : continueOnActions).map(
    ({ key, label, ref, account }) => ({
      key,
      label,
      disabled: busy,
      onSelect: () => continueOnProfile(ref, account),
    }),
  );

  return (
    <section
      className="usage-limit-banner"
      aria-labelledby={titleId}
      data-testid="usage-limit-banner"
    >
      <p id={titleId} className="usage-limit-banner__title">
        <strong>Usage limit reached</strong>
        {dueKnown ? (
          <>
            {' · '}
            {resetPassed ? 'Reset ' : 'Resets '}
            <time dateTime={recovery?.dueAt}>{resetLabel}</time>
          </>
        ) : null}
      </p>
      {body ? (
        <p
          className="usage-limit-banner__body"
          role={blocked ? 'status' : undefined}
        >
          {body}
          {blocked && recovery?.admission?.retryAt ? (
            <>
              {' '}
              Next check{' '}
              <time dateTime={recovery.admission.retryAt}>
                {clockTime(Date.parse(recovery.admission.retryAt), nowMs)}
              </time>
              .
            </>
          ) : null}
        </p>
      ) : null}
      {failure ? (
        <p className="usage-limit-banner__error" role="alert">
          {somebodyElsesPart(failure) ?? "That didn't go through. Try again."}
        </p>
      ) : notSwitched ? (
        <p className="usage-limit-banner__error" role="alert">
          Couldn't switch accounts, so nothing changed.
        </p>
      ) : null}
      {/* Two actions at most: the choice this stop offers, and Resume now. */}
      <ActionRow
        className="usage-limit-banner__actions"
        overflowLabel="More usage limit actions"
        primary={resumeAtButton ?? resumeNowButton}
        secondary={secondary ?? continueOnButton}
        overflow={[
          ...overflow,
          ...(onHide
            ? [
                {
                  key: 'hide-warning',
                  label: 'Hide until it changes',
                  onSelect: onHide,
                },
              ]
            : []),
        ]}
      />
    </section>
  );
}
