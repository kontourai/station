import {
  MAX_RUNNER_CONCURRENCY,
  type RunnerCapacitySnapshot,
} from '@kontourai/station-contracts/contribution';
import {
  type ApiRequestScope,
  StationHttpError,
  useRunnerCapacity,
} from '@kontourai/station-sdk';
import { Field, Input, Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';

import { ErrorState, SkeletonBlock } from '../../components/state';

function edit(snapshot: RunnerCapacitySnapshot) {
  return {
    expectedRevision: snapshot.revision,
    limit: snapshot.maxConcurrent?.toString() ?? '',
    draining: snapshot.draining,
  };
}

export function RunnerCapacityControls({ scope }: { scope: ApiRequestScope }) {
  const { query, update } = useRunnerCapacity(scope);
  const id = useId();
  const [draft, setDraft] = useState<ReturnType<typeof edit>>();
  const snapshot = query.data;
  if (query.isError) {
    if (
      query.error instanceof StationHttpError &&
      [403, 404].includes(query.error.status)
    )
      return null;
    return (
      <ErrorState
        variant="compact"
        title="Task capacity unavailable"
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (!snapshot)
    return <SkeletonBlock count={1} label="Checking task capacity" />;
  const { maxConcurrent, active, unresolved, draining } = snapshot;
  // A number input reports both an incomplete edit like "2e" and a cleared
  // field as empty. Only an intentionally empty field can remove the limit.
  const raw = draft?.limit ?? '';
  const limit = raw === '' ? null : Number(raw);
  const invalid =
    limit !== null &&
    (!/^\d+$/.test(raw) || limit < 1 || limit > MAX_RUNNER_CONCURRENCY);
  const conflict =
    draft &&
    (draft.expectedRevision !== snapshot.revision ||
      (update.error instanceof StationHttpError &&
        update.error.status === 409));
  return (
    <section
      className="station-fleet__engine-section station-fleet__capacity content-stack"
      aria-labelledby={id}
    >
      <h4 id={id}>Incoming Project tasks</h4>
      <div className="station-fleet__load">
        {maxConcurrent !== null && (
          <meter
            aria-label="Incoming tasks in progress"
            max={maxConcurrent}
            value={Math.min(maxConcurrent, active)}
          />
        )}
        <span>
          {active}
          {maxConcurrent !== null ? ` of ${maxConcurrent}` : ''} active
        </span>
      </div>
      <p role="status">
        {draining
          ? 'Paused. Current work can finish.'
          : maxConcurrent === null
            ? 'No task limit set.'
            : snapshot.available === 0
              ? 'At capacity.'
              : `${snapshot.available} available.`}
      </p>
      {unresolved > 0 && (
        <p>
          {unresolved} awaiting confirmation. These still count toward the
          limit.
        </p>
      )}
      <DisclosureToggle
        expanded={Boolean(draft)}
        controls={`${id}-edit`}
        onToggle={() => {
          if (update.isPending) return;
          update.reset();
          setDraft(draft ? undefined : edit(snapshot));
        }}
      >
        Manage capacity
      </DisclosureToggle>
      {draft && (
        <div className="content-stack" id={`${id}-edit`}>
          <Field label="New tasks and replies" htmlFor={`${id}-accept`}>
            <Select
              id={`${id}-accept`}
              value={draft.draining ? 'pause' : 'allow'}
              disabled={update.isPending}
              onChange={(event) =>
                setDraft({ ...draft, draining: event.target.value === 'pause' })
              }
            >
              <option value="allow">Accept from connected Stations</option>
              <option value="pause">Pause incoming work</option>
            </Select>
          </Field>
          <Field label="Simultaneous tasks" htmlFor={`${id}-count`}>
            <Input
              type="text"
              inputMode="numeric"
              id={`${id}-count`}
              aria-describedby={`${id}-hint`}
              value={draft.limit}
              placeholder="Unlimited"
              disabled={update.isPending}
              aria-invalid={invalid}
              onChange={(event) =>
                setDraft({ ...draft, limit: event.target.value })
              }
            />
          </Field>
          <p id={`${id}-hint`}>
            Leave blank for no task limit. Only incoming work across shared
            Project folders counts.
          </p>
          {invalid && (
            <ErrorState
              variant="compact"
              title={`Enter a whole number from 1 to ${MAX_RUNNER_CONCURRENCY}.`}
            />
          )}
          {conflict ? (
            <ErrorState
              variant="compact"
              title="Settings changed elsewhere."
              action={
                <Button
                  size="sm"
                  onClick={() => {
                    update.reset();
                    setDraft(edit(snapshot));
                  }}
                >
                  Load current settings
                </Button>
              }
            />
          ) : (
            update.isError && (
              <ErrorState
                variant="compact"
                title="Couldn’t confirm the change."
                description="Check the current settings before trying again."
              />
            )
          )}
          <ActionRow
            overflowLabel="Manage capacity"
            secondary={
              <Button
                disabled={update.isPending}
                onClick={() => setDraft(undefined)}
              >
                Cancel
              </Button>
            }
            primary={
              <Button
                variant="primary"
                disabled={
                  invalid ||
                  Boolean(conflict) ||
                  update.isPending ||
                  (limit === maxConcurrent && draft.draining === draining)
                }
                onClick={() =>
                  update.mutate(
                    {
                      maxConcurrent: limit,
                      draining: draft.draining,
                      expectedRevision: draft.expectedRevision,
                    },
                    { onSuccess: () => setDraft(undefined) },
                  )
                }
              >
                {update.isPending ? 'Saving…' : 'Save capacity'}
              </Button>
            }
          />
        </div>
      )}
      {!draft && update.isSuccess && <p role="status">Capacity saved.</p>}
    </section>
  );
}
