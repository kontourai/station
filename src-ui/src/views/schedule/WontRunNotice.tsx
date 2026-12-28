import {
  SCHEDULER_JOB_AGENT_UNKNOWN,
  SCHEDULER_JOB_RUNNING,
  type SchedulerJob,
} from '@kontourai/station-contracts/scheduler';
import {
  StationHttpError,
  usePairedDeviceInventoryQuery,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageCallout } from '../../components/PageCallout';
import { jobLabel } from '../../components/scheduler/jobName';
import { AttachedNotice } from '../../components/state/AttachedNotice';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useTakeOverJob } from '../../hooks/useScheduler';
import { errorText } from '../../utils/errorText';
import { runInstant } from '../../utils/runTime';
import { LoginOwnerDestination } from '../station/TailscaleSignIns';
import { unansweredJobLogin } from './automationRow';

function SignInQuestion({
  pending,
  scope,
}: {
  pending: NonNullable<ReturnType<typeof unansweredJobLogin>>;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const inventory = usePairedDeviceInventoryQuery(scope);
  if (
    inventory.isError ||
    !inventory.data?.loginAnswers?.some(
      (answer) => answer.login === pending.login && answer.decision === 'open',
    )
  )
    return <span>{pending.message}</span>;
  return (
    <>
      <span>{pending.linkedMessage}</span> <LoginOwnerDestination />
    </>
  );
}

const WHY = {
  'another-person': {
    owner: 'Somebody else set this up, and an agent answers only you.',
    other:
      "An agent answers only this Station's owner, who can take this over.",
  },
  'no-creator': {
    owner:
      "Station doesn't know who set this up, so it can't tell whether it's yours.",
    other:
      "Station doesn't know who set this up. Its owner can take this over.",
  },
} satisfies Record<
  NonNullable<SchedulerJob['wontRun']>,
  { owner: string; other: string }
>;

const TAKE_OVER_ELSEWHERE =
  'Take it over on the computer Station runs on, or on a phone of yours with full access.';

/** A refused take-over, said as what to do next. */
function takeOverMessage(error: unknown): string {
  const code = error instanceof StationHttpError ? error.code : undefined;
  if (code === SCHEDULER_JOB_RUNNING)
    return 'It’s running. Take it over when it’s done.';
  if (code === SCHEDULER_JOB_AGENT_UNKNOWN)
    return 'Station can’t tell which agent answers in its chat. Create it again as your own.';
  if (error instanceof StationHttpError && error.status === 403)
    return TAKE_OVER_ELSEWHERE;
  return errorText(error);
}

/**
 * Why an automation won't run, and the owner's one way to change that, on its
 * own page: what it does stands right below, to be read before taking it over.
 */
export function WontRunNotice({
  job,
  owner,
  mayTakeOver,
}: {
  job: SchedulerJob;
  owner: boolean;
  mayTakeOver: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  const pending = unansweredJobLogin(job);
  const takeOver = useTakeOverJob();
  const [asking, setAsking] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const jobId = job.unattendedPrincipal?.jobId;
  if (!job.wontRun) return null;
  return (
    <>
      <PageCallout
        calloutId="automation-wont-run"
        className="automation-page__callout"
        tone="warning"
        title="Won't run"
        ariaLabel="Why this automation won't run"
        action={
          !pending && mayTakeOver && jobId ? (
            <Button
              variant="ghost"
              tone="link"
              onClick={() => {
                takeOver.reset();
                setAttempt(0);
                setAsking(true);
              }}
            >
              Take over
            </Button>
          ) : undefined
        }
      >
        {pending ? (
          scope ? (
            <SignInQuestion scope={scope} pending={pending} />
          ) : (
            <span>{pending.message}</span>
          )
        ) : (
          <>
            {WHY[job.wontRun][owner ? 'owner' : 'other']}
            {owner && !mayTakeOver && ` ${TAKE_OVER_ELSEWHERE}`}
          </>
        )}
      </PageCallout>
      {!pending && asking && jobId && (
        <ConfirmModal
          isOpen
          title={`Take over “${jobLabel(job)}”?`}
          message={[
            'It becomes yours: the agent does what is written here, as you.',
            job.enabled
              ? 'It runs at its next time.'
              : 'It stays paused until you resume it.',
            ...(job.target
              ? ["It doesn't write in somebody else's chat: it gets its own."]
              : []),
          ].join(' ')}
          confirmLabel="Take over"
          confirmDisabled={!mayTakeOver}
          pending={takeOver.isPending}
          details={
            <AttachedNotice
              notice={
                takeOver.isError
                  ? {
                      tone: 'warning',
                      attempt,
                      text: takeOverMessage(takeOver.error),
                    }
                  : null
              }
            />
          }
          onConfirm={() => {
            setAttempt((count) => count + 1);
            takeOver.mutate(
              { target: job.name, jobId },
              { onSuccess: () => setAsking(false) },
            );
          }}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}

/** How an automation somebody else, or nobody, was recorded for became the owner's. */
export function OwnerSince({
  job,
  mine,
}: {
  job: SchedulerJob;
  /** Whether the owner is the one reading. */
  mine: boolean;
}) {
  if (!job.ownerSince) return null;
  const { at, how } = job.ownerSince;
  const said =
    how === 'taken-over'
      ? `${mine ? 'You' : 'The owner'} took this over.`
      : mine
        ? 'Recorded as yours, because you were alone on this Station.'
        : "Recorded as the owner's, because they were alone on this Station.";
  return (
    <p className="automation-page__muted">
      {runInstant(Date.parse(at), { date: true })} · {said}
    </p>
  );
}
