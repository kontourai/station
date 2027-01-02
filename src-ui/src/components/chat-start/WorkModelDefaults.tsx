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
import {
  modelListLabels,
  resolvedModelLabel,
  type SelectableModel,
} from '../../utils/modelCapabilities';
import { PROJECT_COORDINATION_PREVIEW_ID } from '../../views/project-settings/projectCoordinationPreview';
import { ActionOverflowMenu, type OverflowAction } from '../ActionOverflowMenu';
import {
  ArrowRightGlyph,
  ChecklistGlyph,
  CloseGlyph,
  CodeGlyph,
  EditGlyph,
  SearchGlyph,
} from '../icons/Glyph';

import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../state/AttachedNotice';

const jobs = [
  { job: 'Coding', glyph: CodeGlyph },
  { job: 'Research', glyph: SearchGlyph },
  { job: 'Writing', glyph: EditGlyph },
  { job: 'Review', glyph: ChecklistGlyph },
] as const;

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
  const [notice, setNotice] = useState<{
    namespace: string;
    message: AttachedNoticeMessage;
  }>();
  if (!namespace || !enabled) return null;
  const offered = visibleModelChoices(models, preferences, '').filter(
    (model) =>
      model.available !== false &&
      !model.unlisted &&
      (!model.environmentId || model.environmentId === 'current'),
  );
  const option = modelListLabels(offered);
  const nameOf = (model: SelectableModel) =>
    resolvedModelLabel(model, models) ?? option(model);
  const canSave = current && offered.includes(current);
  const choices = jobs.map(({ job, glyph: Glyph }) => {
    const key = JSON.stringify(['work-model', namespace, binding, job]);
    const value = saved[key];
    const matches = offered.filter((model) => identity(model) === value);
    return {
      job,
      Glyph,
      key,
      value,
      model: matches.length === 1 ? matches[0] : undefined,
    };
  });
  const stored = choices.filter((entry) => entry.value);
  const change = ({ job, key }: (typeof choices)[number], value?: string) => {
    if (value) trackLastChosenModel(key, value);
    else clearLastChosenModel(key);
    const changed = getLastChosenModelMap()[key] === value;
    setNotice((previous) => ({
      namespace,
      message: {
        tone: changed ? 'success' : 'warning',
        text: changed
          ? `${job} default ${value ? 'saved on this device' : 'cleared'}.`
          : 'Could not save this preference on this device.',
        attempt:
          previous?.namespace === namespace &&
          previous.message.tone === 'warning' &&
          !changed
            ? (previous.message.attempt ?? 0) + 1
            : 1,
        onDismiss: () => setNotice(undefined),
      },
    }));
  };
  const actions: OverflowAction[] = stored.map(({ job, model }, index) => ({
    heading: index === 0 ? 'Use a saved model' : undefined,
    glyph: <ArrowRightGlyph />,
    key: `use:${job}`,
    label: `${job} · ${model ? nameOf(model) : 'Unavailable'}`,
    disabled: !model,
    onSelect: () => model && onApply(model, job),
  }));
  if (canSave) {
    for (const row of choices)
      actions.push({
        key: `save:${row.job}`,
        glyph: <row.Glyph />,
        separatorBefore: row === choices[0] && stored.length > 0,
        label: `Save for ${row.job}`,
        heading:
          row === choices[0]
            ? `Save ${nameOf(current)} for this Project and Agent`
            : undefined,
        onSelect: () => change(row, identity(current)),
      });
  }
  for (const row of stored)
    actions.push({
      key: `clear:${row.job}`,
      glyph: <CloseGlyph />,
      label: `Forget ${row.job}`,
      separatorBefore: row === stored[0],
      onSelect: () => change(row),
    });
  return (
    <>
      <ActionOverflowMenu
        label="Work defaults"
        triggerText={actions.length ? 'Work defaults' : 'Choose a model first'}
        triggerClassName="choice-trigger"
        disabled={!actions.length}
        actions={actions}
      />
      <AttachedNotice
        place="over"
        side="top"
        notice={notice?.namespace === namespace ? notice.message : null}
      />
    </>
  );
}
