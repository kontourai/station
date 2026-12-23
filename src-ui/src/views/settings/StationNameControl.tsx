import {
  useConfigProvenanceQuery,
  useConfigQuery,
  useUpdateConfigMutation,
} from '@kontourai/station-sdk';
import { Field, Input } from '@kontourai/ui/react';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { Button } from '../../components/Button';
import { AttachedNotice } from '../../components/state/AttachedNotice';
import {
  describeFailedAction,
  describeStationFailure,
} from '../../utils/stationFailure';
import { isManagedLock, ManagedSettingBadge } from './SettingRowStatus';
import './StationNameControl.css';

/** The longest name the Station accepts (`stationName` in the registry). */
const STATION_NAME_MAX_LENGTH = 64;

/**
 * The one editor for this Station's name, the setting every device shows
 * (`stationName`). Settings › System and the Station page's Rename both
 * render it, so a rename from either reads back as one name.
 *
 * Only this Station's local operator can save; the server refuses anyone
 * else and its sentence is shown as given. A name the machine's managed
 * policy locks is shown disabled.
 */
export function StationNameControl({
  currentName,
  onDone,
  autoFocus = false,
}: {
  /** The name every device shows now (the saved one, else the computer's). */
  currentName: string;
  /** Called after a saved rename, or when the person cancels. */
  onDone?: () => void;
  autoFocus?: boolean;
}) {
  const config = useConfigQuery();
  const update = useUpdateConfigMutation();
  const queryClient = useQueryClient();
  const [tries, setTries] = useState(0);
  const managed = useConfigProvenanceQuery(undefined, { refetchOnMount: true })
    .data?.stationName;
  const [draft, setDraft] = useState<string>();
  // Opened by Rename: the person starts typing without finding the field.
  useEffect(() => {
    if (autoFocus) document.getElementById('station-name-input')?.focus();
  }, [autoFocus]);
  const value = draft ?? currentName;
  const trimmed = value.trim();
  const locked = isManagedLock(managed);
  const unchanged = trimmed === currentName;
  const invalid =
    trimmed.length === 0 || trimmed.length > STATION_NAME_MAX_LENGTH;

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (invalid || unchanged || locked || update.isPending) return;
    setTries((count) => (update.isError ? count + 1 : 1));
    update.mutate(
      { stationName: trimmed },
      {
        onSuccess: () => {
          // The name every surface reads comes from the Station's status.
          void queryClient.invalidateQueries({ queryKey: ['system-status'] });
          onDone?.();
        },
      },
    );
  };

  return (
    <form className="station-name-control" onSubmit={save}>
      <div className="station-name-control__managed">
        <ManagedSettingBadge provenance={managed} />
      </div>
      <Field label="Station name" htmlFor="station-name-input">
        <Input
          id="station-name-input"
          type="text"
          aria-describedby="station-name-hint"
          value={value}
          maxLength={STATION_NAME_MAX_LENGTH}
          invalid={draft !== undefined && invalid}
          disabled={config.isError || update.isPending || locked}
          onChange={(event) => setDraft(event.target.value)}
        />
      </Field>
      <AttachedNotice
        notice={
          update.isError
            ? {
                tone: 'warning',
                text: describeFailedAction(
                  'The name wasn’t saved.',
                  describeStationFailure(update.error),
                ),
                attempt: tries,
              }
            : null
        }
      >
        <p id="station-name-hint" className="field__hint">
          {locked
            ? `Set by ${managed?.organization ?? 'your organization'}’s policy.`
            : 'Every device sees this name for this Station. Only this Station’s local operator can change it.'}
        </p>
      </AttachedNotice>
      <div className="station-name-control__actions">
        {/* A locked name cannot be saved, so the button is not offered. */}
        {!locked && (
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={invalid || unchanged}
            pending={update.isPending}
            pendingLabel="Saving…"
          >
            Save name
          </Button>
        )}
        {onDone && (
          <Button type="button" size="sm" onClick={onDone}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
