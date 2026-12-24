import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { projectLegacyRulesResolved } from '@kontourai/station-contracts/project';
import { useProjectIconCandidatesQuery } from '@kontourai/station-sdk';
import { type Dispatch, type SetStateAction, useId, useState } from 'react';
import {
  displayableProjectIcon,
  ProjectIcon,
} from '../../components/icons/ProjectIcon';
import { PageSection } from '../../components/PageSection';
import { ProjectIconPicker } from '../../components/project-icon/ProjectIconPicker';
import { Empty, SkeletonBlock } from '../../components/state';
import { useShowSurface } from '../../contexts/useShowSurface';
import { InstructionsCard } from './InstructionsCard';
import { ProjectLifecycleSection } from './ProjectLifecycleSection';
import type { ProjectForm, SetProjectField } from './types';

export default function GeneralSection({
  project,
  form,
  savedForm,
  setForm,
  setField,
  instructionsAvailable,
  graduated,
  pauseEnabled,
}: {
  project: ProjectConfig;
  form: ProjectForm;
  savedForm: ProjectForm;
  setForm: Dispatch<SetStateAction<ProjectForm | null>>;
  setField: SetProjectField;
  instructionsAvailable?: boolean;
  graduated: boolean;
  pauseEnabled: boolean;
}) {
  const showSurface = useShowSurface();
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const iconLabelId = useId();
  const iconPreviewId = useId();
  const iconCandidates = useProjectIconCandidatesQuery(
    project.workingDirectory,
    { enabled: iconPickerOpen },
  );
  const legacyIcon =
    !!savedForm.icon &&
    form.icon === savedForm.icon &&
    displayableProjectIcon(savedForm.icon) === undefined;
  return (
    <>
      <PageSection title="Name and icon">
        <div className="project-settings__identity-grid">
          <div className="editor-field">
            <label className="editor-label" htmlFor="project-name">
              Name *
            </label>
            <div className="project-settings__name-row">
              <button
                type="button"
                className="project-settings__icon-button"
                // The name includes the visible initials, as the New Project
                // form's icon button does (label-content-name-mismatch).
                aria-labelledby={`${iconLabelId} ${iconPreviewId}`}
                aria-expanded={iconPickerOpen}
                onClick={() => setIconPickerOpen((open) => !open)}
              >
                <span id={iconLabelId} hidden>
                  Choose project icon
                </span>
                <span id={iconPreviewId} aria-hidden="true">
                  <ProjectIcon
                    project={{
                      name: form.name,
                      icon: form.icon || undefined,
                      derivedIcon: project?.derivedIcon,
                      iconDisabled: form.iconDisabled,
                    }}
                    size={40}
                    fallback="initials"
                  />
                </span>
              </button>
              <input
                id="project-name"
                required
                className="editor-input project-settings__name-input"
                type="text"
                value={form.name}
                onChange={(e) => setField('name', e.target.value)}
              />
            </div>
            {legacyIcon && (
              <p className="project-settings__icon-notice">
                This project’s icon can’t be shown any more. Choose a new one.
              </p>
            )}
            {project?.derivedIcon && !form.iconDisabled && !form.icon && (
              <p className="project-settings__icon-notice">
                Detected icon. To hide it, choose No icon.
              </p>
            )}
            {iconPickerOpen && (
              <ProjectIconPicker
                idPrefix="project-settings-icon"
                iconDisabled={legacyIcon || form.iconDisabled}
                name={form.name}
                value={legacyIcon ? '' : (form.icon ?? '')}
                onUseDetected={() =>
                  setForm((current) =>
                    current
                      ? { ...current, icon: '', iconDisabled: false }
                      : current,
                  )
                }
                onChange={(icon, disabled) => {
                  setForm((current) =>
                    current
                      ? {
                          ...current,
                          icon,
                          iconDisabled: disabled ?? false,
                        }
                      : current,
                  );
                }}
                candidates={iconCandidates.data ?? []}
                fetching={iconCandidates.isFetching}
              />
            )}
          </div>
        </div>
      </PageSection>
      <PageSection
        title="Description"
        description="Shown with the project in Station. Agents don't see it."
      >
        <div className="project-settings__brief-field">
          <label className="sr-only" htmlFor="project-description">
            Description
          </label>
          <textarea
            id="project-description"
            className="editor-textarea"
            value={form.description ?? ''}
            rows={2}
            onChange={(event) => setField('description', event.target.value)}
          />
        </div>
      </PageSection>
      {instructionsAvailable === undefined ? (
        <SkeletonBlock count={1} label="Loading instructions" />
      ) : instructionsAvailable ? (
        <InstructionsCard
          slug={project.slug}
          form={form}
          setField={setField}
          canAdoptRules={graduated && !projectLegacyRulesResolved(project)}
        />
      ) : (
        <Empty
          variant="compact"
          label="Instructions for agents are unavailable"
          description="Update Station to edit instructions."
        />
      )}
      <ProjectLifecycleSection
        slug={project.slug}
        name={form.name}
        lifecycle={project.lifecycle}
        pauseArchiveEnabled={pauseEnabled}
        onDeleted={() => showSurface('home')}
      />
    </>
  );
}
