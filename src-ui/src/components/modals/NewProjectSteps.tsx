import { useEffect, useState } from 'react';
import { useLocale } from '../../i18n/LocaleContext';
import { glyph } from '../icons/Glyph';
import { StatusSpinner } from '../StatusChip';
import { ErrorState } from '../state';
import '../status/StatusGlyph.css';

const WaitingGlyph = /* @__PURE__ */ glyph(
  'M8 3a5 5 0 1 0 0 10a5 5 0 0 0 0-10',
);

const setupStatus = {
  done: { glyph: '✓', color: 'success', ariaLabel: 'Done' },
  waiting: { glyph: null, color: 'muted', ariaLabel: 'Not started' },
  failed: { glyph: '×', color: 'danger', ariaLabel: "Didn't finish" },
  unknown: { glyph: '◇', color: 'muted', ariaLabel: 'Not confirmed' },
} as const;
type SetupStepStatus = keyof typeof setupStatus | 'running';

function setupStepStatusLabel(step: SetupStepStatus): string {
  return step === 'running' ? 'In progress' : setupStatus[step].ariaLabel;
}

function SetupGlyph({ step }: { step: SetupStepStatus }) {
  if (step === 'running') {
    return <StatusSpinner label={setupStepStatusLabel(step)} />;
  }
  const presentation = setupStatus[step];
  return (
    <span
      className={`status-glyph status-glyph--${presentation.color}`}
      role="img"
      aria-label={presentation.ariaLabel}
    >
      {step === 'waiting' ? <WaitingGlyph /> : presentation.glyph}
    </span>
  );
}

const steps = [
  { key: 'check', label: 'Check the repository' },
  { key: 'clone', label: 'Clone' },
  { key: 'create', label: 'Create the project' },
] as const;

type Step = (typeof steps)[number]['key'];

function CloneElapsed({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return null;
  const elapsed = Math.max(0, Math.floor((now - started) / 1000));
  return (
    <time className="new-project-steps__elapsed" dateTime={`PT${elapsed}S`}>
      {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
    </time>
  );
}

export function NewProjectSteps({
  step,
  detail,
  errorDetail,
  state,
  startedAt,
  includesClone = true,
}: {
  step: Step;
  detail?: string;
  errorDetail?: string;
  state: SetupStepStatus;
  startedAt?: string;
  includesClone?: boolean;
}) {
  const locale = useLocale();
  const current = steps.findIndex(({ key }) => key === step);
  return (
    <>
      <span className="sr-only" role="status">
        {steps[current]?.label}. {setupStepStatusLabel(state)}.
      </span>
      <ol
        className="new-project-steps"
        aria-label={locale.ui('Project setup steps')}
      >
        {steps.map(({ key, label }, index) => {
          if (!includesClone && key !== 'create') return null;
          const status =
            index < current ? 'done' : index === current ? state : 'waiting';
          return (
            <li
              className="new-project-steps__step"
              key={key}
              data-state={status}
            >
              <div className="new-project-steps__row">
                <SetupGlyph step={status} />
                <span>{label}</span>
                {status === 'running' && key === 'clone' && startedAt && (
                  <CloneElapsed startedAt={startedAt} />
                )}
              </div>
              {index === current && detail && (
                <p className="new-project-steps__detail" role="status">
                  {detail}
                </p>
              )}
              {index === current && errorDetail && (
                <ErrorState
                  className="new-project-steps__detail"
                  variant="compact"
                  mark="glyph"
                  title={errorDetail}
                />
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}
