import type {
  FollowUpFields,
  WorkCommitment,
  WorkSettings,
  WorkSource,
} from '@kontourai/station-contracts/work-follow-up';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { DateField } from '../../components/DateField';
import { Dialog } from '../../components/Dialog';
import { ErrorState } from '../../components/state';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { errorText } from '../../utils/errorText';
import { useSaveWork } from './useWorkFollowUp';
import './WorkFollowUp.css';

export function WorkEditor({
  source,
  record,
  excerpt,
  onClose,
}: {
  source: WorkSource;
  record?: WorkCommitment;
  excerpt?: string;
  onClose: () => void;
}) {
  const latest = record?.history.at(-1);
  const [id] = useState(randomCorrelationId);
  const form = useId();
  const save = useSaveWork();
  const [fields, set] = useState<FollowUpFields>(() => ({
    next: latest?.next ?? excerpt?.trim().slice(0, 500) ?? '',
    owner: latest?.owner ?? 'Me',
    resume: latest?.resume ?? 'When I review my work',
    tracker: latest?.tracker,
    due: latest?.due,
  }));
  const [dirty, mark] = useState(false);
  const { guard, DiscardModal } = useUnsavedGuard(
    dirty && !save.isSuccess,
    () => {
      if (save.isPending) return false;
      onClose();
      return true;
    },
  );
  if (!useSurfaceVisibilityFlags().has('work-follow-up')) return null;
  const close = () => {
    if (!save.isPending) {
      if (dirty) guard(() => undefined);
      else onClose();
    }
  };
  const update = (change: Partial<FollowUpFields>) => {
    mark(true);
    set((previous) => ({ ...previous, ...change }));
  };
  const input = (
    key: 'owner' | 'resume' | 'tracker',
    label: string,
    max: number,
  ) => (
    <label>
      {label}
      <input
        maxLength={max}
        value={fields[key] ?? ''}
        required={key !== 'tracker'}
        onChange={(e) => update({ [key]: e.target.value })}
      />
    </label>
  );
  return (
    <>
      <Dialog
        title={record ? 'Edit follow-up' : 'Keep a follow-up'}
        closeLabel="Close follow-up"
        onClose={close}
        dismissible={!save.isPending}
        footer={
          <>
            <Button onClick={close} disabled={save.isPending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              form={form}
              disabled={
                save.isPending ||
                !fields.next.trim() ||
                !fields.resume.trim() ||
                !fields.owner.trim()
              }
            >
              Save follow-up
            </Button>
          </>
        }
      >
        <form
          id={form}
          className="work-editor"
          onSubmit={(event) => {
            event.preventDefault();
            if (save.isPending) return;
            const value = {
              ...fields,
              tracker: fields.tracker?.trim() || undefined,
            };
            save.mutate(
              record
                ? {
                    kind: 'update',
                    id: record.id,
                    revision: record.history.length,
                    fields: value,
                    complete: latest?.complete ?? false,
                  }
                : { kind: 'create', id, source, fields: value },
              { onSuccess: onClose },
            );
          }}
        >
          <label>
            Next action
            <textarea
              required
              rows={3}
              maxLength={500}
              value={fields.next}
              onChange={(e) => update({ next: e.target.value })}
            />
          </label>
          {input('owner', 'Responsible person or agent', 100)}
          {input('resume', 'When to resume', 200)}
          <label>
            Due date (UTC, optional)
            <DateField
              value={fields.due?.slice(0, 10) ?? ''}
              onChange={(e) =>
                update({
                  due: e.target.value
                    ? `${e.target.value}T23:59:59.000Z`
                    : undefined,
                })
              }
            />
          </label>
          {input(
            'tracker',
            'Tracker URL or namespaced issue key (optional)',
            500,
          )}
          <small>
            Private reminder only. Saving sends no messages and starts no
            agents.
          </small>
          {save.error && (
            <ErrorState
              variant="compact"
              title="Couldn’t save follow-up"
              description={errorText(save.error)}
            />
          )}
        </form>
      </Dialog>
      {DiscardModal}
    </>
  );
}
export function WorkPreferences({ settings }: { settings: WorkSettings }) {
  const save = useSaveWork();
  const id = useId();
  const change = (patch: Partial<WorkSettings>) =>
    save.mutate({ kind: 'settings', ...settings, ...patch });
  return (
    <details className="work-preferences">
      <summary>Notifications</summary>
      <label htmlFor={id}>
        Daily summary (UTC)
        <Select
          id={id}
          value={settings.digestHour ?? 'off'}
          disabled={save.isPending}
          onChange={(e) =>
            change({
              digestHour:
                e.target.value === 'off' ? null : Number(e.target.value),
            })
          }
        >
          <option value="off">Off</option>
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {String(h).padStart(2, '0')}:00
            </option>
          ))}
        </Select>
      </label>
      <label>
        <input
          type="checkbox"
          disabled={save.isPending}
          checked={settings.alerts}
          onChange={(e) => change({ alerts: e.target.checked })}
        />{' '}
        Alert me to new blockers and due follow-ups
      </label>
      {save.error && (
        <ErrorState
          variant="compact"
          title="Couldn’t update notifications"
          description={errorText(save.error)}
        />
      )}
    </details>
  );
}
