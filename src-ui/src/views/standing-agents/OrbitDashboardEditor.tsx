import {
  isOrbitDashboard,
  ORBIT_SECTIONS,
  type OrbitDashboard,
  type StandingAgentRecord,
} from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { Field } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state';
import { describeStationFailure } from '../../utils/stationFailure';
import { defaultDashboard, sectionNames } from './orbitDashboardLayout';
import { useStandingAgentMutation } from './useStandingAgents';

export function OrbitDashboardEditor({
  agent,
  scope,
  suggestion,
  onDirty,
  close,
  cancel,
}: {
  agent: StandingAgentRecord;
  scope: ApiRequestScope;
  suggestion?: OrbitDashboard;
  onDirty: (dirty: boolean) => void;
  close: () => void;
  cancel: () => void;
}) {
  const id = useId();
  const initial = agent.dashboard ?? defaultDashboard;
  const [value, setValue] = useState(suggestion ?? initial);
  const { sections, shortcuts } = value;
  const update = useStandingAgentMutation(scope);
  const change = (next: OrbitDashboard) => {
    setValue(next);
    onDirty(JSON.stringify(next) !== JSON.stringify(initial));
  };
  const valid = isOrbitDashboard(value);
  const move = (index: number) => {
    const next = sections.slice();
    next.splice(index - 1, 0, ...next.splice(index, 1));
    change({ ...value, sections: next });
  };
  return (
    <form
      className="orbit-panel-editor content-stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || update.isPending || !scope.isCurrent()) return;
        update.mutate(
          {
            method: 'PATCH',
            path: `/${encodeURIComponent(agent.id)}`,
            body: { dashboard: value },
          },
          {
            onSuccess: () => {
              onDirty(false);
              close();
            },
          },
        );
      }}
    >
      <h3>{suggestion ? 'Review suggestion' : 'Customize dashboard'}</h3>
      {suggestion ? (
        <p>Check the layout and every draft before replacing your dashboard.</p>
      ) : null}
      <fieldset disabled={update.isPending} className="content-stack">
        <legend>Cards</legend>
        {[
          ...sections,
          ...ORBIT_SECTIONS.filter((key) => !sections.includes(key)),
        ].map((key, index) => {
          const checked = sections.includes(key);
          return (
            <div className="orbit-panel-line" key={key}>
              <label>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    change({
                      ...value,
                      sections: checked
                        ? sections.filter((item) => item !== key)
                        : [...sections, key],
                    })
                  }
                />
                {sectionNames[key]}
              </label>
              {checked && index > 0 ? (
                <Button
                  variant="ghost"
                  type="button"
                  aria-label={`Move ${sectionNames[key]} up`}
                  onClick={() => move(index)}
                >
                  Move up
                </Button>
              ) : null}
            </div>
          );
        })}
      </fieldset>
      <fieldset disabled={update.isPending} className="content-stack">
        <legend>Shortcuts</legend>
        <p className="orbit-panel-meta">
          Each shortcut adds a draft to this chat for you to review.
        </p>
        {shortcuts.map((item, index) => {
          const edit = (part: Partial<typeof item>) =>
            change({
              ...value,
              shortcuts: shortcuts.map((row, i) =>
                i === index ? { ...row, ...part } : row,
              ),
            });
          return (
            <div
              className="orbit-panel-item content-stack"
              key={`${id}-${index}`}
            >
              <Field label="Button name" htmlFor={`${id}-label-${index}`}>
                <input
                  id={`${id}-label-${index}`}
                  maxLength={48}
                  required
                  value={item.label}
                  onChange={(event) => edit({ label: event.target.value })}
                />
              </Field>
              <Field label="Draft message" htmlFor={`${id}-prompt-${index}`}>
                <textarea
                  id={`${id}-prompt-${index}`}
                  rows={3}
                  maxLength={800}
                  required
                  value={item.prompt}
                  onChange={(event) => edit({ prompt: event.target.value })}
                />
              </Field>
              <Button
                variant="ghost"
                type="button"
                onClick={() =>
                  change({
                    ...value,
                    shortcuts: shortcuts.filter((_, i) => i !== index),
                  })
                }
              >
                Remove shortcut
              </Button>
            </div>
          );
        })}
        {shortcuts.length < 6 ? (
          <Button
            type="button"
            onClick={() =>
              change({
                ...value,
                shortcuts: [...shortcuts, { label: '', prompt: '' }],
              })
            }
          >
            Add shortcut
          </Button>
        ) : null}
      </fieldset>
      {!valid ? (
        <p role="status">
          Keep at least one card or shortcut. Give each shortcut a unique name
          and a message.
        </p>
      ) : null}
      {update.isError ? (
        <ErrorState
          variant="compact"
          title="Could not save dashboard"
          description={describeStationFailure(update.error).body}
        />
      ) : null}
      <div className="orbit-panel-line">
        <Button
          variant="primary"
          type="submit"
          disabled={!valid || update.isPending}
        >
          Save dashboard
        </Button>
        <Button type="button" disabled={update.isPending} onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
