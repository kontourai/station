import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import {
  clearLastChosenModel,
  getLastChosenModelMap,
  trackLastChosenModel,
  useLastChosenModelMap,
} from '../../hooks/lastChosenModel';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useModelPickerPreferences } from '../../settings/modelPickerPreferences';
import {
  modelChoiceKey,
  visibleModelChoices,
} from '../../settings/modelPickerSelection';
import type { SelectableModel } from '../../utils/modelCapabilities';
import { PROJECT_COORDINATION_PREVIEW_ID } from '../../views/project-settings/projectCoordinationPreview';

const jobs = ['Coding', 'Research', 'Writing', 'Review'] as const;

function identity(model: SelectableModel) {
  return JSON.stringify([
    modelChoiceKey(model),
    model.executionAgentId,
    model.expectedDefinitionFingerprint,
  ]);
}

export function WorkModelDefaults({
  binding,
  models,
  current,
  onApply,
}: {
  binding: string;
  models: SelectableModel[];
  current?: SelectableModel;
  onApply: (model: SelectableModel, kind: string) => void;
}) {
  const { namespace } = useAuthorityPersistence();
  const enabled = useSurfaceVisibilityFlags().has(
    PROJECT_COORDINATION_PREVIEW_ID,
  );
  const preferences = useModelPickerPreferences();
  const saved = useLastChosenModelMap();
  const [notice, setNotice] = useState<{ namespace: string; text: string }>();
  if (!namespace || !enabled) return null;
  const offered = visibleModelChoices(models, preferences, '').filter(
    (model) =>
      model.available !== false &&
      !model.unlisted &&
      (!model.environmentId || model.environmentId === 'current'),
  );
  const canSave = current && offered.includes(current);
  const choices = jobs.map((job) => {
    const key = JSON.stringify(['work-model', namespace, binding, job]);
    const value = saved[key];
    const matches = offered.filter((model) => identity(model) === value);
    return {
      job,
      key,
      value,
      model: matches.length === 1 ? matches[0] : undefined,
    };
  });
  const stored = choices.filter((entry) => entry.value);
  return (
    <>
      <Select
        aria-label="Model defaults by task"
        value=""
        onChange={({ target }) => {
          const [action, kind] = target.value.split(':');
          const row = choices.find((entry) => entry.job === kind);
          if (!row) return;
          if (action === 'use') {
            if (row.model) onApply(row.model, row.job);
            return;
          }
          if (action === 'save' && canSave)
            trackLastChosenModel(row.key, identity(current));
          else if (action === 'clear') clearLastChosenModel(row.key);
          else return;
          const changed = getLastChosenModelMap()[row.key];
          setNotice({
            namespace,
            text:
              changed ===
              (action === 'save' && current ? identity(current) : undefined)
                ? action === 'save'
                  ? `${kind} default saved on this device.`
                  : `${kind} default cleared.`
                : 'Could not save this preference on this device.',
          });
        }}
      >
        <option value="">Work defaults</option>
        {stored.length > 0 && (
          <optgroup label="Use a default">
            {stored.map(({ job, model }) => (
              <option key={job} value={`use:${job}`} disabled={!model}>
                {job} · {model?.name ?? 'Unavailable'}
              </option>
            ))}
          </optgroup>
        )}
        {canSave && (
          <optgroup label={`Save ${current.name} for this Project and Agent`}>
            {choices.map(({ job }) => (
              <option key={job} value={`save:${job}`}>
                Save for {job}
              </option>
            ))}
          </optgroup>
        )}
        {stored.length > 0 && (
          <optgroup label="Forget a default">
            {stored.map(({ job }) => (
              <option key={job} value={`clear:${job}`}>
                Forget {job}
              </option>
            ))}
          </optgroup>
        )}
        {!canSave && !stored.length && (
          <option disabled>Choose a model first</option>
        )}
      </Select>
      {notice?.namespace === namespace && <p role="status">{notice.text}</p>}
    </>
  );
}
