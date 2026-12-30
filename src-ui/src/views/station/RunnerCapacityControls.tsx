import {
  MAX_RUNNER_CONCURRENCY,
  type RunnerCapacitySnapshot,
} from '@kontourai/station-contracts/contribution';
import {
  type ApiRequestScope,
  StationHttpError,
  useRunnerCapacity,
} from '@kontourai/station-sdk';
import { Field, Input } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { SAVE_WORDS } from '../../components/SettledOutcome';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { AttachedNotice } from '../../components/state/AttachedNotice';
import { Toggle } from '../../components/Toggle';
import { useWriteNotice } from '../../components/writeNotice';
import { useSettledWrite } from '../../hooks/useSettledWrite';

function edit(snapshot: RunnerCapacitySnapshot) {
  return {
    expectedRevision: snapshot.revision,
    limit: snapshot.maxConcurrent?.toString() ?? '',
    draining: snapshot.draining,
  };
}

function taskLimit(raw: string) {
  return raw === '' ? null : Number(raw);
}

export function RunnerCapacityControls({
  scope,
}: {
  scope: ApiRequestScope & { isCurrent: () => boolean };
}) {
  const { query, update } = useRunnerCapacity(scope);
  const id = useId();
  const [draft, setDraft] = useState<ReturnType<typeof edit>>();
  const write = useSettledWrite({
    write: (change: ReturnType<typeof edit>) =>
      update.mutateAsync({
        expectedRevision: change.expectedRevision,
        maxConcurrent: taskLimit(change.limit),
        draining: change.draining,
      }),
    readBack: async (change) => {
      const now = await query.refetch();
      if (now.isError || !now.data) return 'unknown';
      const { revision, maxConcurrent, draining } = now.data;
      if (revision === change.expectedRevision) return 'absent';
      // Somebody else changed it as well: the current settings are shown.
      return revision === change.expectedRevision + 1 &&
        maxConcurrent === taskLimit(change.limit) &&
        draining === change.draining
        ? 'applied'
        : 'not-applied';
    },
    // It names the revision it was made on, so it applies at most once. A 409
    // may mean that the first try worked, so the settings are read.
    replayable: true,
    isCurrent: scope.isCurrent,
    what: () => 'The change to incoming Project tasks',
    onSaved: (_result, change) =>
      setDraft((current) => (current === change ? undefined : current)),
  });
  const notice = useWriteNotice(write.state, SAVE_WORDS);
  const snapshot = query.data;
  if (query.isError) {
    if (
      query.error instanceof StationHttpError &&
      [403, 404].includes(query.error.status)
    )
      return null;
    if (!snapshot || !write.pending)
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
  const limit = taskLimit(raw);
  const invalid =
    limit !== null &&
    (!/^\d+$/.test(raw) || limit < 1 || limit > MAX_RUNNER_CONCURRENCY);
  // While a save is on its way the newer revision is probably its own.
  const conflict =
    draft &&
    !write.pending &&
    write.state.kind !== 'waited' &&
    draft.expectedRevision !== snapshot.revision;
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
      <AttachedNotice
        notice={
          !draft && write.state.kind === 'saved'
            ? { tone: 'success', text: 'Capacity saved.' }
            : null
        }
      >
        <p role="status">
          {draining
            ? 'Paused. Current work can finish.'
            : maxConcurrent === null
              ? 'No task limit set.'
              : snapshot.available === 0
                ? 'At capacity.'
                : `${snapshot.available} available.`}
        </p>
      </AttachedNotice>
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
          if (write.pending) return;
          write.reset();
          setDraft(draft ? undefined : edit(snapshot));
        }}
      >
        Manage capacity
      </DisclosureToggle>
      {draft && (
        <div className="content-stack" id={`${id}-edit`}>
          <Toggle
            checked={!draft.draining}
            disabled={write.pending}
            onChange={(accept) => setDraft({ ...draft, draining: !accept })}
          >
            Accept new tasks and replies from connected Stations
          </Toggle>
          <Field label="Simultaneous tasks" htmlFor={`${id}-count`}>
            <Input
              type="text"
              inputMode="numeric"
              id={`${id}-count`}
              aria-describedby={`${id}-hint`}
              value={draft.limit}
              placeholder="Unlimited"
              disabled={write.pending}
              aria-invalid={invalid}
              onChange={(event) =>
                setDraft({ ...draft, limit: event.target.value })
              }
            />
          </Field>
          <AttachedNotice
            notice={
              conflict
                ? {
                    tone: 'warning',
                    text: 'Settings changed elsewhere.',
                    action: {
                      label: 'Load current settings',
                      onClick: () => {
                        write.reset();
                        setDraft(edit(snapshot));
                      },
                    },
                  }
                : notice
            }
          >
            <p id={`${id}-hint`}>
              Leave blank for no task limit. Only incoming work across shared
              Project folders counts.
            </p>
          </AttachedNotice>
          {invalid && (
            <ErrorState
              variant="compact"
              title={`Enter a whole number from 1 to ${MAX_RUNNER_CONCURRENCY}.`}
            />
          )}
          <ActionRow
            align="end"
            overflowLabel="Manage capacity"
            secondary={
              <Button
                disabled={write.pending}
                onClick={() => {
                  write.reset();
                  setDraft(undefined);
                }}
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
                  write.pending ||
                  (limit === maxConcurrent && draft.draining === draining)
                }
                onClick={() => void write.run(draft)}
              >
                Save capacity
              </Button>
            }
          />
        </div>
      )}
    </section>
  );
}
