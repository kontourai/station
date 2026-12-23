import { type FormEvent, useCallback, useEffect, useRef } from 'react';
import { errorText, type RunSummary, refusalText } from './api';
import { useHostTheme } from './theme';

export function LaunchCard({
  pending,
  sourcePath,
  taskPath,
  setSourcePath,
  setTaskPath,
  submit,
}: {
  pending: boolean;
  sourcePath: string;
  taskPath: string;
  setSourcePath: (value: string) => void;
  setTaskPath: (value: string) => void;
  submit: (event: FormEvent) => void;
}) {
  return (
    <section
      className="fieldwork-review__card fieldwork-review__launch"
      aria-labelledby="fieldwork-launch-title"
    >
      <h3 id="fieldwork-launch-title">Start a review</h3>
      <form className="fieldwork-review__form" onSubmit={submit}>
        <label htmlFor="fieldwork-task-path">
          Task file
          <input
            id="fieldwork-task-path"
            data-testid="fieldwork-task-path"
            value={taskPath}
            onChange={(event) => setTaskPath(event.target.value)}
            required
            spellCheck={false}
          />
        </label>
        <label htmlFor="fieldwork-source-path">
          Source file <span>(optional)</span>
          <input
            id="fieldwork-source-path"
            data-testid="fieldwork-source-path"
            value={sourcePath}
            onChange={(event) => setSourcePath(event.target.value)}
            spellCheck={false}
          />
        </label>
        <button type="submit" data-testid="fieldwork-launch" disabled={pending}>
          {pending ? 'Starting…' : 'Start review'}
        </button>
      </form>
    </section>
  );
}

function RunList({
  runs,
  selectedRunId,
  selectRun,
}: {
  runs: RunSummary[] | undefined;
  selectedRunId: string | null;
  selectRun: (runId: string) => void;
}) {
  return (
    <ul className="fieldwork-review__run-list">
      {runs?.map((run) => (
        <li key={run.id}>
          <button
            type="button"
            className={
              run.id === selectedRunId
                ? 'fieldwork-review__run fieldwork-review__run--selected'
                : 'fieldwork-review__run'
            }
            onClick={() => selectRun(run.id)}
            aria-pressed={run.id === selectedRunId}
          >
            <span>{run.name ?? 'Review'}</span>
            <small>
              {run.proposalCount} item{run.proposalCount === 1 ? '' : 's'} ·{' '}
              {new Date(run.createdAt).toLocaleString()}
            </small>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function RunsCard({
  loading,
  refresh,
  runs,
  selectedRunId,
  selectRun,
}: {
  loading: boolean;
  refresh: () => void;
  runs: RunSummary[] | undefined;
  selectedRunId: string | null;
  selectRun: (runId: string) => void;
}) {
  return (
    <aside
      className="fieldwork-review__card fieldwork-review__runs"
      aria-labelledby="fieldwork-runs-title"
    >
      <div className="fieldwork-review__section-heading">
        <h3 id="fieldwork-runs-title">Recent reviews</h3>
        <button
          type="button"
          className="fieldwork-review__text-button"
          onClick={refresh}
        >
          Refresh
        </button>
      </div>
      {loading ? <p>Loading reviews…</p> : null}
      {!loading && runs?.length === 0 ? (
        <p className="fieldwork-review__muted">
          No reviews yet. Task and source files must be inside this Project.
        </p>
      ) : null}
      <RunList
        runs={runs}
        selectedRunId={selectedRunId}
        selectRun={selectRun}
      />
    </aside>
  );
}

function ReviewFrame({ reviewUrl }: { reviewUrl: string | null }) {
  const loaded = useRef<HTMLIFrameElement | null>(null);
  const theme = useHostTheme();
  // The review opens in the current theme. This keeps an open one in step,
  // without reloading it over a decision in progress.
  const sendTheme = useCallback(() => {
    if (reviewUrl)
      loaded.current?.contentWindow?.postMessage(
        { kind: 'FieldworkHostTheme', theme },
        new URL(reviewUrl).origin,
      );
  }, [reviewUrl, theme]);
  useEffect(sendTheme, [sendTheme]);
  return reviewUrl ? (
    <iframe
      key={reviewUrl}
      onLoad={(event) => {
        loaded.current = event.currentTarget;
        sendTheme();
      }}
      className="fieldwork-review__frame"
      data-testid="fieldwork-review-frame"
      src={reviewUrl}
      title="Fieldwork review"
      sandbox="allow-same-origin allow-scripts"
      referrerPolicy="no-referrer"
    />
  ) : (
    <div
      className="fieldwork-review__frame-placeholder"
      data-testid="fieldwork-review-placeholder"
    >
      Open a review to see it here.
    </div>
  );
}

export function ReviewCard({
  checkOutput,
  checkingOutput,
  outputError,
  outputAvailable,
  close,
  closePending,
  open,
  openPending,
  reviewUrl,
  selectedRun,
}: {
  checkOutput: () => void;
  checkingOutput: boolean;
  outputError: unknown;
  outputAvailable: boolean;
  close: () => void;
  closePending: boolean;
  open: () => void;
  openPending: boolean;
  reviewUrl: string | null;
  selectedRun: RunSummary | null;
}) {
  const status = !selectedRun
    ? 'Select a review to open it.'
    : checkingOutput
      ? 'Checking reviewed output…'
      : outputError
        ? (refusalText(outputError) ?? 'Could not read reviewed output.')
        : outputAvailable
          ? 'Reviewed output is available.'
          : 'Reviewed output has not been checked.';
  const heading = useRef<HTMLHeadingElement>(null);
  const reviewing = reviewUrl !== null;
  const wasReviewing = useRef(reviewing);
  // Opening and closing each remove the button just pressed, which would leave
  // keyboard focus nowhere. On a phone the opened review also comes to the top.
  useEffect(() => {
    if (wasReviewing.current === reviewing) return;
    wasReviewing.current = reviewing;
    if (document.activeElement === document.body)
      heading.current?.focus({ preventScroll: true });
    if (reviewing && window.matchMedia?.('(max-width: 760px)').matches)
      heading.current?.scrollIntoView({ block: 'start' });
  }, [reviewing]);
  return (
    <section
      className="fieldwork-review__card fieldwork-review__review"
      aria-labelledby="fieldwork-review-title"
    >
      <div className="fieldwork-review__section-heading">
        <div>
          <h3 id="fieldwork-review-title" ref={heading} tabIndex={-1}>
            {selectedRun?.name ?? 'Review'}
          </h3>
          <p className="fieldwork-review__muted" role="status">
            {status}
          </p>
        </div>
        {selectedRun ? (
          <div className="fieldwork-review__actions">
            {reviewing ? null : (
              <button type="button" onClick={open} disabled={openPending}>
                {openPending ? 'Opening…' : 'Open review'}
              </button>
            )}
            {reviewing || selectedRun.open ? (
              <button
                type="button"
                className="fieldwork-review__secondary"
                onClick={close}
                disabled={closePending}
              >
                Close review
              </button>
            ) : null}
            <button
              type="button"
              className="fieldwork-review__secondary"
              onClick={checkOutput}
              disabled={checkingOutput}
            >
              Check reviewed output
            </button>
          </div>
        ) : null}
      </div>
      <ReviewFrame reviewUrl={reviewUrl} />
    </section>
  );
}

export function Feedback({
  mutationError,
  notice,
  runsError,
}: {
  mutationError: unknown;
  notice: string | null;
  runsError: unknown;
}) {
  // One outcome at a time: a failure replaces the message before it.
  const error = mutationError || runsError;
  if (error)
    return (
      <p className="fieldwork-review__error" role="alert">
        {errorText(error)}
      </p>
    );
  return notice ? (
    <p className="fieldwork-review__notice" role="status">
      {notice}
    </p>
  ) : null;
}
