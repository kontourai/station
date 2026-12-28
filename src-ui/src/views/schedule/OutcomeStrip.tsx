import type {
  SchedulerJob,
  SchedulerRunOutcome,
} from '@kontourai/station-contracts/scheduler';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import './outcome-strip.css';

const OUTCOME_LABELS: Record<SchedulerRunOutcome, string> = {
  worked: 'Worked',
  failed: 'Failed',
  skipped: 'Skipped',
  interrupted: WORK_STATUS_WORDS.interrupted,
  unknown: 'Unknown',
};

/** The strip's squares: shape as well as colour, one per run, oldest first. */
export function OutcomeCells({
  outcomes,
  label,
  className,
}: {
  outcomes: readonly SchedulerRunOutcome[];
  label: string;
  className?: string;
}) {
  return (
    <span
      className={['automations-strip', className].filter(Boolean).join(' ')}
      role="img"
      aria-label={label}
    >
      {outcomes.map((outcome, index) => (
        <span
          // Position is the identity: the strip is a fixed window.
          key={index}
          className={`automations-strip__cell automations-strip__cell--${outcome}`}
          title={OUTCOME_LABELS[outcome]}
        />
      ))}
    </span>
  );
}

/** The legend for every strip; the rarer outcomes only when one is shown. */
export function OutcomeLegend({ jobs }: { jobs: readonly SchedulerJob[] }) {
  const shown = new Set(
    jobs.flatMap((job) => job.recentOutcomes?.outcomes ?? []),
  );
  const entries = (
    ['worked', 'failed', 'interrupted', 'skipped', 'unknown'] as const
  ).filter(
    (outcome) =>
      (outcome !== 'unknown' && outcome !== 'interrupted') ||
      shown.has(outcome),
  );
  return (
    <ul className="automations-legend" aria-label="Run outcomes">
      {entries.map((outcome) => (
        <li key={outcome} className="automations-legend__item">
          <span
            className={`automations-strip__cell automations-strip__cell--${outcome}`}
            aria-hidden="true"
          />
          {OUTCOME_LABELS[outcome]}
        </li>
      ))}
    </ul>
  );
}
