import type { ProjectIconCandidate } from '@kontourai/station-contracts/project';
import { type ReactNode, type RefObject, useId } from 'react';
import type { ProjectNameConflict } from '../../hooks/useNewProjectSubmit';
import { useLocale } from '../../i18n/LocaleContext';
import { Button } from '../Button';
import { ProjectIcon } from '../icons/ProjectIcon';
import { PathAutocomplete } from '../PathAutocomplete';
import { ProjectIconPicker } from '../project-icon/ProjectIconPicker';
import { StatusChip } from '../StatusChip';

export { EnvironmentPicker as NewProjectEnvironmentPicker } from '../EnvironmentPicker';

interface DirectoryFieldProps {
  directory: string;
  stationName?: string;
  /** The server's reason this exact directory was refused (4-HOME-008). */
  error?: string | null;
  /**
   * #765 F7-class: the check could not be performed (no verdict). Same slot
   * as `error`, but the input is NOT marked invalid — nothing established
   * the path is wrong — and Create stays enabled so "Try again." is true.
   */
  notice?: string | null;
  onDirectoryChange: (value: string) => void;
  /** The field has lost focus (after the autocomplete settles). */
  onDirectoryBlur?: () => void;
  /**
   * What the server found in the folder, shown in the same slot as `error`
   * and `notice` and only when neither is showing.
   */
  status?: ReactNode;
}

/** The id of the one message under the folder input, whatever it says. */
const DIRECTORY_MESSAGE_ID = 'new-project-directory-message';

export function NewProjectDirectoryField({
  directory,
  stationName = 'the connected Station',
  error,
  notice,
  onDirectoryChange,
  onDirectoryBlur,
  status,
}: DirectoryFieldProps) {
  const locale = useLocale();
  const described = error ?? notice;
  // Whichever one message is showing (an error or a notice, which win, else
  // what the server found) describes the input.
  const message = described ? (
    <p
      className="new-project-modal__field-error"
      id={DIRECTORY_MESSAGE_ID}
      role="alert"
    >
      {described}
    </p>
  ) : status ? (
    <div id={DIRECTORY_MESSAGE_ID}>{status}</div>
  ) : null;
  return (
    <div className="editor-field">
      <label className="editor-label" htmlFor="new-project-directory">
        {locale.message('project.folderLabel', { station: stationName })}
      </label>
      <PathAutocomplete
        autoFocus={false}
        id="new-project-directory"
        value={directory}
        onChange={onDirectoryChange}
        onBlur={onDirectoryBlur}
        // #4405 (A33): `~/…` is accepted on every host; `/path/to/project`
        // read as a POSIX-only path on a Windows Station.
        placeholder="~/code/my-project"
        className="editor-input path-autocomplete__input new-project-modal__working-dir-input"
        browsable
        browseLabel="Browse…"
        gitTags
        aria-invalid={error ? true : undefined}
        aria-describedby={message ? DIRECTORY_MESSAGE_ID : undefined}
      />
      {message}
    </div>
  );
}

interface IdentityFieldProps {
  inputRef?: RefObject<HTMLInputElement | null>;
  candidates: ProjectIconCandidate[];
  icon: string;
  iconDisabled: boolean;
  name: string;
  derivedName: string;
  /** The name is still taken from the folder or URL, not typed. */
  derived?: boolean;
  /** The duplicate name a REFRESHED project list supported, and a free one. */
  nameConflict?: ProjectNameConflict | null | undefined;
  /** The same suspicion from the possibly-stale cache: a warning, not a veto. */
  nameAdvisory?: string | undefined;
  showIconChoices: boolean;
  iconCandidatesFetching: boolean;
  onIconChange: (icon: string, disabled?: boolean) => void;
  onNameChange: (name: string) => void;
  onToggleIconChoices: () => void;
  /** What the name is taken from, or how to change the icon. */
  hint: string;
}

export function NewProjectIdentityField({
  candidates,
  icon,
  iconDisabled,
  name,
  derivedName,
  derived = false,
  nameConflict,
  nameAdvisory,
  showIconChoices,
  iconCandidatesFetching,
  onIconChange,
  onNameChange,
  onToggleIconChoices,
  hint,
  inputRef,
}: IdentityFieldProps) {
  const locale = useLocale();
  const iconLabelId = useId();
  const iconPreviewId = useId();
  return (
    <div className="editor-field">
      <label
        {...locale.textProps}
        className="editor-label"
        htmlFor="new-project-name"
      >
        {locale.ui('Name')}
      </label>
      <div className="new-project-modal__identity-row">
        <button
          type="button"
          className="new-project-modal__identity-icon"
          aria-labelledby={`${iconLabelId} ${iconPreviewId}`}
          aria-expanded={showIconChoices}
          onClick={onToggleIconChoices}
        >
          <span {...locale.textProps} id={iconLabelId} hidden>
            {locale.ui('Choose project icon')}
          </span>
          <span id={iconPreviewId} aria-hidden="true">
            <ProjectIcon
              project={{ name: name || derivedName || 'New Project', icon }}
              size={44}
              fallback="initials"
            />
          </span>
        </button>
        <input
          ref={inputRef}
          dir="auto"
          id="new-project-name"
          className={`editor-input new-project-modal__name-input${
            derived ? ' new-project-modal__name-input--derived' : ''
          }`}
          type="text"
          value={name}
          required
          aria-invalid={nameConflict ? true : undefined}
          aria-describedby={nameConflict ? 'new-project-name-error' : undefined}
          onChange={(event) => onNameChange(event.target.value)}
        />
      </div>
      {nameConflict ? (
        <div
          className="new-project-modal__name-taken"
          id="new-project-name-error"
        >
          <span role="alert">
            <StatusChip tone="negative">{locale.ui('Name taken')}</StatusChip>
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onNameChange(nameConflict.suggestedName)}
          >
            Use {nameConflict.suggestedName}
          </Button>
        </div>
      ) : (
        nameAdvisory && (
          <p
            className="new-project-modal__field-advisory"
            id="new-project-name-advisory"
            role="status"
          >
            {nameAdvisory}
          </p>
        )
      )}
      <p className="editor-field-hint">{hint}</p>
      {showIconChoices && (
        <ProjectIconPicker
          idPrefix="new-project-icon"
          name={name || derivedName || 'New Project'}
          value={icon}
          iconDisabled={iconDisabled}
          onChange={onIconChange}
          onUseDetected={() => onIconChange('', false)}
          candidates={candidates}
          fetching={iconCandidatesFetching}
        />
      )}
    </div>
  );
}

export function NewProjectDescriptionField({
  description,
  onChange,
}: {
  description: string;
  onChange: (description: string) => void;
}) {
  const locale = useLocale();
  return (
    <div className="editor-field">
      <label className="editor-label" htmlFor="new-project-description">
        {locale.ui('Description')}{' '}
        <span {...locale.textProps} className="editor-hint">
          {locale.ui('optional')}
        </span>
      </label>
      <textarea
        id="new-project-description"
        dir="auto"
        className="editor-textarea"
        value={description}
        placeholder={locale.ui(
          'A short note about what lives in this workspace.',
        )}
        rows={3}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
