import { useEffect, useState } from 'react';
import { StatusGlyph } from '../status/StatusGlyph';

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
  state,
  startedAt,
  includesClone = true,
}: {
  step: Step;
  detail?: string;
  state: 'running' | 'failed' | 'done' | 'waiting';
  startedAt?: string;
  includesClone?: boolean;
}) {
  const current = steps.findIndex(({ key }) => key === step);
  const announcement = {
    running: 'In progress',
    done: 'Done',
    waiting: 'Not started',
    failed: "Didn't finish",
  }[state];
  return (
    <>
      <span className="sr-only" role="status">
        {steps[current]?.label}. {announcement}.
      </span>
      <ol className="new-project-steps" aria-label="Project setup steps">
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
                <StatusGlyph step={status} />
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
            </li>
          );
        })}
      </ol>
    </>
  );
}
