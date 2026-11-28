import { type RefObject, useRef, useState } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useNewProjectClone } from '../../hooks/useNewProjectClone';
import type { NewProjectSource } from '../../hooks/useNewProjectDraft';
import { useNewProjectFormSubmit } from '../../hooks/useNewProjectFormSubmit';
import type { useNewProjectModalState } from '../../hooks/useNewProjectModalState';
import { hasLocalStationForProfile } from '../../platform/client-origin-surface';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { Button } from '../Button';
import { InfoGlyph } from '../icons/Glyph';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
  ResponsiveSurfaceActions,
} from '../ResponsiveDialogSurface';
import { NewProjectCloneSource } from './NewProjectCloneSource';
import { NewProjectFolderSource } from './NewProjectFolderSource';
import {
  NewProjectDescriptionField,
  NewProjectEnvironmentPicker,
  NewProjectIdentityField,
} from './NewProjectFormFields';
import { NewProjectSourceChoice } from './NewProjectSourceChoice';

type NewProjectModalState = ReturnType<typeof useNewProjectModalState>;
type FormSubmit = ReturnType<typeof useNewProjectFormSubmit>;
type Clone = ReturnType<typeof useNewProjectClone>;
type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/** What Create does when nothing else asks for the event: no form to cancel. */
const NO_EVENT = { preventDefault() {} };

function NewProjectModalHeader({ onClose }: { onClose: () => void }) {
  return (
    <div className="new-project-modal__header">
      <div>
        <h3 className="new-project-modal__title" id="new-project-modal-title">
          New project
        </h3>
        <p className="new-project-modal__subtitle">
          A project keeps the chats, tasks and files for one piece of work
          together.
        </p>
      </div>
      <ResponsiveDialogCloseButton
        onClick={onClose}
        label="Close new project"
      />
    </div>
  );
}

function NewProjectFormActions({
  canSubmit,
  hasCreatedProject,
  hasRecoveryIntent,
  hint,
  label,
  openCreatedProject,
  selectForDraft,
  submitting,
  onClose,
}: {
  canSubmit: boolean;
  hasCreatedProject: boolean;
  hasRecoveryIntent: boolean;
  /** What opens, or why nothing was created. Absent while a saved setup shows its own. */
  hint?: { text: string; plain: boolean };
  label: string;
  openCreatedProject: boolean;
  selectForDraft: boolean;
  submitting: boolean;
  onClose: () => void;
}) {
  const saved = openCreatedProject || hasCreatedProject || hasRecoveryIntent;
  return (
    <ResponsiveSurfaceActions className="new-project-modal__actions">
      {hint && (
        <p
          className={`new-project-modal__hint${hint.plain ? ' new-project-modal__hint--plain' : ''}`}
        >
          {!hint.plain && <InfoGlyph aria-hidden="true" />}
          {hint.text}
        </p>
      )}
      <Button variant="secondary" onClick={onClose}>
        Cancel
      </Button>
      {/*
        SHELL-01: Create fired with no acknowledgement at all for the 6-8 s
        the POST took, which is what invited the double-submit the audit's
        first pass rendered as an error. The shared `Button`'s `pending`
        adds the spinner and the refusal, and keeps the label: Create is
        "Create project" whether or not it is waiting.
      */}
      <Button
        type="submit"
        variant="primary"
        pending={submitting}
        pendingLabel={
          saved
            ? openCreatedProject
              ? selectForDraft
                ? 'Selecting…'
                : 'Opening…'
              : hasCreatedProject
                ? 'Applying layout…'
                : undefined
            : undefined
        }
        disabled={!canSubmit}
      >
        {label}
      </Button>
    </ResponsiveSurfaceActions>
  );
}

function NewProjectIdentityInput({
  state,
  inputRef,
  hint,
}: {
  state: NewProjectModalState;
  inputRef: RefObject<HTMLInputElement | null>;
  hint: string;
}) {
  const { draft, iconCandidates, nameAdvisory, submission } = state;
  return (
    <NewProjectIdentityField
      inputRef={inputRef}
      candidates={iconCandidates.data ?? []}
      icon={draft.icon}
      iconDisabled={draft.iconDisabled}
      name={draft.name}
      derivedName={draft.derivedName}
      derived={draft.source !== 'empty' && !draft.nameTouched}
      nameConflict={submission.slugError}
      nameAdvisory={
        submission.hasCreatedProject || submission.hasRecoveryIntent
          ? undefined
          : nameAdvisory
      }
      showIconChoices={draft.showIconChoices}
      iconCandidatesFetching={iconCandidates.isFetching}
      onIconChange={(icon, disabled) => {
        draft.setIcon(icon);
        draft.setIconDisabled(disabled === true);
      }}
      onNameChange={(name) => {
        draft.setNameTouched(true);
        draft.setName(name);
      }}
      onToggleIconChoices={() =>
        draft.setShowIconChoices(!draft.showIconChoices)
      }
      hint={hint}
    />
  );
}

/** Which of the source's own settings More options holds, for its summary. */
function optionsSummary(source: NewProjectSource, stationName: string) {
  const runsOn = `runs on ${stationName}`;
  return source === 'clone'
    ? `branch, subfolder, description, ${runsOn}`
    : `description, ${runsOn}`;
}

function NewProjectMoreOptions({
  state,
  clone,
  stationName,
}: {
  state: NewProjectModalState;
  clone: Clone | null;
  stationName: string;
}) {
  const { draft } = state;
  return (
    <details className="new-project-modal__options">
      <summary>
        More options
        <span className="new-project-modal__options-hint">
          {' · '}
          {optionsSummary(draft.source, stationName)}
        </span>
      </summary>
      {draft.source === 'clone' && clone && (
        <>
          <div className="editor-field">
            <label className="editor-label" htmlFor="new-project-clone-ref">
              Branch or tag <span className="editor-hint">optional</span>
            </label>
            <input
              id="new-project-clone-ref"
              className="editor-input"
              value={draft.cloneRef}
              placeholder="Remote default branch"
              onChange={(event) =>
                clone.changeSource({ ref: event.target.value })
              }
            />
          </div>
          <div className="editor-field">
            <label
              className="editor-label"
              htmlFor="new-project-clone-subfolder"
            >
              Subfolder <span className="editor-hint">optional</span>
            </label>
            <input
              id="new-project-clone-subfolder"
              className="editor-input"
              value={draft.cloneSubdirectory}
              placeholder="packages/my-app"
              onChange={(event) =>
                clone.changeSource({ subdirectory: event.target.value })
              }
            />
          </div>
        </>
      )}
      <NewProjectDescriptionField
        description={draft.description}
        onChange={draft.setDescription}
      />
      <NewProjectEnvironmentPicker
        id="new-project-default-environment"
        label="Runs on"
        value={draft.defaultEnvironment}
        onChange={draft.setDefaultEnvironment}
      />
    </details>
  );
}

const NAME_HINTS: Record<NewProjectSource, string> = {
  empty:
    'Click the badge to pick an icon. You can rename the project any time.',
  folder: 'Taken from the folder name until you edit it.',
  clone: 'Taken from the repository name until you edit it.',
};

function NewProjectDetails({
  state,
  clone,
  scope,
  stationName,
  offerFolder,
  nameRef,
}: {
  state: NewProjectModalState;
  clone: Clone | null;
  scope: Scope | null;
  stationName: string;
  offerFolder: boolean;
  nameRef: RefObject<HTMLInputElement | null>;
}) {
  const { draft, submission } = state;
  // A phone shrinks the choices to icon tiles once the person has chosen one.
  const [picked, setPicked] = useState(false);
  const source = draft.source;
  const hint = draft.nameTouched ? NAME_HINTS.empty : NAME_HINTS[source];
  const identity = (
    <NewProjectIdentityInput state={state} inputRef={nameRef} hint={hint} />
  );

  function choose(next: NewProjectSource) {
    setPicked(true);
    if (next === source) return;
    // An empty project has no folder or URL to take a name from, so the one
    // the person saw stays theirs.
    if (next === 'empty' && draft.resolvedName) {
      draft.setName(draft.resolvedName);
      draft.setNameTouched(true);
    }
    draft.setSource(next);
    draft.setStartIntent(next === 'empty' ? 'blank' : 'workspace');
    draft.setDirectory('');
    draft.setRepositoryAcquisition(null);
    draft.setIcon('');
    draft.setIconDisabled(false);
    draft.setShowIconChoices(false);
    clone?.changeSource({});
  }

  return (
    <>
      {source === 'empty' && identity}
      <NewProjectSourceChoice
        value={source}
        stationName={stationName}
        offerFolder={offerFolder}
        offerClone={scope !== null}
        compact={picked}
        onChange={choose}
      />
      {source === 'folder' && (
        <NewProjectFolderSource state={state} stationName={stationName} />
      )}
      {source === 'clone' && clone && scope && (
        <NewProjectCloneSource
          state={state}
          clone={clone}
          scope={scope}
          onUseFolder={() => choose('folder')}
        />
      )}
      {source !== 'empty' && identity}
      <NewProjectMoreOptions
        state={state}
        clone={clone}
        stationName={stationName}
      />
      {submission.error && (
        <div className="new-project-modal__error">{submission.error}</div>
      )}
    </>
  );
}

function NewProjectForm({
  state,
  clone,
  formSubmit,
  scope,
  onClose,
  nameRef,
  selectForDraft,
}: {
  state: NewProjectModalState;
  clone: Clone | null;
  formSubmit: FormSubmit;
  scope: Scope | null;
  onClose: () => void;
  nameRef: RefObject<HTMLInputElement | null>;
  selectForDraft: boolean;
}) {
  const { canSubmit, submit, sourceError } = formSubmit;
  const { draft, submission } = state;
  const profile = usePlatformProfile();
  const stationName = useActiveStationName() ?? 'the connected Station';
  const offerFolder = hasLocalStationForProfile(profile);
  const saved = submission.hasCreatedProject || submission.hasRecoveryIntent;
  const cloning = draft.source === 'clone';
  // A folder is the one source that needs more than a name: without it there
  // is nothing for the project to work in.
  const needsFolder =
    draft.source === 'folder' && !draft.normalizedDirectory && !saved;
  const needsUrl = cloning && !draft.cloneUrl.trim() && !saved;
  const failed = !saved && cloning && Boolean(clone?.failure);

  let hint: { text: string; plain: boolean } | undefined;
  if (!saved) {
    if (failed)
      hint = {
        text: 'Nothing was created. Fix the address and try again.',
        plain: true,
      };
    else if (draft.source === 'folder')
      hint = {
        text: 'Station works in this folder. Nothing is moved or copied.',
        plain: false,
      };
    else
      hint = { text: 'Opens ready to chat, with a Tasks board', plain: false };
  }
  const label = submission.canOpenCreatedProject
    ? selectForDraft
      ? 'Select project'
      : 'Open project'
    : submission.hasCreatedProject
      ? 'Retry layout'
      : submission.hasRecoveryIntent
        ? 'Continue creation'
        : failed
          ? 'Try again'
          : 'Create project';

  return (
    <form
      className="new-project-modal__form"
      onSubmit={(event) => {
        if (needsFolder || needsUrl || clone?.cloning) {
          event.preventDefault();
          return;
        }
        if (cloning && clone && !saved) {
          event.preventDefault();
          clone.create();
          return;
        }
        submit(event);
      }}
    >
      <div className="new-project-modal__draft-scroll">
        <fieldset className="new-project-modal__draft-fields" disabled={saved}>
          <NewProjectDetails
            nameRef={nameRef}
            state={state}
            clone={clone}
            scope={scope}
            stationName={stationName}
            offerFolder={offerFolder}
          />
        </fieldset>
        {sourceError && <p role="alert">{sourceError}</p>}
        {submission.hasRecoveryIntent && (
          <div className="new-project-modal__recovery">
            <p role={submission.recovery.corrupt ? 'alert' : 'status'}>
              {submission.recovery.corrupt
                ? 'The saved Project setup could not be read.'
                : `Saved setup: ${submission.recovery.pending?.draft.name}. Station checks the same request before continuing.`}
            </p>
            {submission.recovery.statusMessage && (
              <p role="status">{submission.recovery.statusMessage}</p>
            )}
            {submission.recovery.pending && (
              <Button
                type="button"
                variant="secondary"
                disabled={submission.recoveryBusy || submission.submitting}
                onClick={() => void submission.recovery.operation.refetch()}
              >
                Check setup
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              disabled={submission.submitting}
              onClick={submission.setAsideRecovery}
            >
              Set aside this setup
            </Button>
            <p className="editor-hint">
              Anything already created, such as the Project or checkout, is
              kept.
            </p>
          </div>
        )}

        {submission.hasCreatedProject && (
          <p className="new-project-modal__recovery" role="status">
            {submission.canOpenCreatedProject
              ? selectForDraft
                ? 'Project created. Select it for this draft.'
                : 'Project created. Continue to open it.'
              : 'Project created. Retry the selected starter layout to finish setup.'}
          </p>
        )}
      </div>
      <NewProjectFormActions
        canSubmit={
          canSubmit && !needsFolder && !needsUrl && !(clone?.cloning ?? false)
        }
        hasCreatedProject={submission.hasCreatedProject}
        hasRecoveryIntent={submission.hasRecoveryIntent}
        hint={hint}
        label={label}
        openCreatedProject={submission.canOpenCreatedProject}
        selectForDraft={selectForDraft}
        submitting={submission.submitting || (clone?.cloning ?? false)}
        onClose={onClose}
      />
    </form>
  );
}

/** The form with a clone behind it: Create clones first, then makes the project. */
function NewProjectFormWithClone({
  scope,
  ...props
}: Omit<
  Parameters<typeof NewProjectForm>[0],
  'clone' | 'formSubmit' | 'scope'
> & {
  scope: Scope;
}) {
  const formSubmit = useNewProjectFormSubmit(props.state);
  const stationName = useActiveStationName() ?? 'the connected Station';
  const clone = useNewProjectClone({
    state: props.state,
    scope,
    stationName,
    createProject: () => formSubmit.submit(NO_EVENT),
  });
  return (
    <NewProjectForm
      {...props}
      clone={clone}
      formSubmit={formSubmit}
      scope={scope}
    />
  );
}

function NewProjectFormWithoutClone(
  props: Omit<
    Parameters<typeof NewProjectForm>[0],
    'clone' | 'formSubmit' | 'scope'
  >,
) {
  const formSubmit = useNewProjectFormSubmit(props.state);
  return (
    <NewProjectForm
      {...props}
      clone={null}
      formSubmit={formSubmit}
      scope={null}
    />
  );
}

export function NewProjectModalContent({
  state,
  onClose,
  historyMode,
  returnFocusTarget,
}: {
  state: NewProjectModalState;
  onClose: () => void;
  historyMode: 'route' | 'entry';
  returnFocusTarget?: HTMLElement | null;
}) {
  const nameRef = useRef<HTMLInputElement>(null);
  const scope = useHostRequestAuthorityScope();
  const { apiBase } = useApiBase();
  const props = {
    state,
    onClose,
    nameRef,
    selectForDraft: historyMode === 'entry',
  };
  return (
    <ResponsiveDialogSurface
      layer="dialog"
      onClose={onClose}
      historyMode={historyMode}
      returnFocusTarget={returnFocusTarget}
      initialFocusRef={nameRef}
      initialFocusPolicy="desktop"
      ariaLabelledBy="new-project-modal-title"
      overlayClassName="new-project-modal__overlay"
      panelClassName="new-project-modal"
    >
      <NewProjectModalHeader onClose={onClose} />
      {scope ? (
        <NewProjectFormWithClone
          key={JSON.stringify([apiBase, scope.authorityKey])}
          scope={scope}
          {...props}
        />
      ) : (
        <NewProjectFormWithoutClone {...props} />
      )}
    </ResponsiveDialogSurface>
  );
}
