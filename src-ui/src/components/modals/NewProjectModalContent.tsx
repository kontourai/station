import { normalizeGitOrigin } from '@kontourai/station-contracts/git-remote-identity';
import { type RefObject, useEffect, useRef, useState } from 'react';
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
import { SkeletonBlock } from '../state';
import { NewProjectCloneSource } from './NewProjectCloneSource';
import { NewProjectFolderSource } from './NewProjectFolderSource';
import {
  NewProjectDescriptionField,
  NewProjectEnvironmentPicker,
  NewProjectIdentityField,
} from './NewProjectFormFields';
import { NewProjectSourceChoice } from './NewProjectSourceChoice';
import { NewProjectSteps } from './NewProjectSteps';

type NewProjectModalState = ReturnType<typeof useNewProjectModalState>;
type FormSubmit = ReturnType<typeof useNewProjectFormSubmit>;
type Clone = ReturnType<typeof useNewProjectClone>;
type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/** What Create does when nothing else asks for the event: no form to cancel. */
const NO_EVENT = { preventDefault() {} };

function NewProjectModalHeader({
  title,
  subtitle,
  onClose,
}: {
  title: string;
  subtitle?: string;
  onClose?: () => void;
}) {
  return (
    <div className="new-project-modal__header">
      <div>
        <h3 className="new-project-modal__title" id="new-project-modal-title">
          {title}
        </h3>
        {subtitle && <p className="new-project-modal__subtitle">{subtitle}</p>}
      </div>
      {onClose && (
        <ResponsiveDialogCloseButton
          onClick={onClose}
          label="Close new project"
        />
      )}
    </div>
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
      nameConflict={submission.nameConflict}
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
        <span className="new-project-modal__options-label">More options</span>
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

function moveTo(
  state: NewProjectModalState,
  clone: Clone | null,
  next: NewProjectSource,
) {
  const { draft } = state;
  if (next === draft.source) return;
  if (next === 'empty' && draft.resolvedName) {
    draft.setName(draft.resolvedName);
    draft.setNameTouched(true);
  }
  draft.setSource(next);
  draft.setStartIntent(next === 'empty' ? 'blank' : 'workspace');
  draft.setDirectory(next === 'folder' ? draft.folderPath : '');
  draft.setRepositoryAcquisition(null);
  draft.setIcon('');
  draft.setIconDisabled(false);
  draft.setShowIconChoices(false);
  clone?.changeSource({});
}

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

  // A source this client cannot use is not the source: a restored or
  // prefilled draft falls back to Start empty, as the chooser would.
  const folderUsable = offerFolder;
  const cloneUsable = scope !== null;
  const unusable =
    (source === 'folder' && !folderUsable) ||
    (source === 'clone' && !cloneUsable);
  // The same transition as choosing Start empty, so the folder or clone the
  // client cannot use is not left behind in what Create sends.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once when the source becomes unusable; `moveTo` closes over the current draft.
  useEffect(() => {
    if (unusable) moveTo(state, clone, 'empty');
  }, [unusable]);

  function choose(next: NewProjectSource) {
    if (
      (next === 'folder' && !folderUsable) ||
      (next === 'clone' && !cloneUsable)
    )
      return;
    setPicked(true);
    moveTo(state, clone, next);
  }

  return (
    <>
      {source === 'empty' && identity}
      {(folderUsable || cloneUsable) && (
        <NewProjectSourceChoice
          value={source}
          stationName={stationName}
          offerFolder={folderUsable}
          offerClone={cloneUsable}
          compact={picked}
          onChange={choose}
        />
      )}
      {source === 'folder' && (
        <NewProjectFolderSource state={state} stationName={stationName} />
      )}
      {source === 'clone' && clone && scope && (
        <NewProjectCloneSource
          state={state}
          clone={clone}
          scope={scope}
          onUseFolder={folderUsable ? () => choose('folder') : undefined}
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
  offerFolder,
}: {
  state: NewProjectModalState;
  clone: Clone | null;
  formSubmit: FormSubmit;
  scope: Scope | null;
  onClose: () => void;
  nameRef: RefObject<HTMLInputElement | null>;
  selectForDraft: boolean;
  offerFolder: boolean;
}) {
  const { canSubmit, submit, sourceError } = formSubmit;
  const { draft, submission } = state;
  const stationName = useActiveStationName() ?? 'the connected Station';
  const cloning = draft.source === 'clone';
  const needsFolder =
    draft.source === 'folder' &&
    (!draft.normalizedDirectory || draft.folder.state === 'missing');
  const needsUrl = cloning && !draft.cloneUrl.trim();
  const confirmedFailure = clone?.failure?.nothingCreated;

  const hint =
    clone?.notice ||
    (clone?.failure
      ? confirmedFailure
        ? 'Nothing was created. Fix the address and try again.'
        : "Station couldn't confirm whether the clone started. Try again to check."
      : draft.source === 'folder'
        ? 'Station works in this folder. Nothing is moved or copied.'
        : selectForDraft
          ? ''
          : "Opens the project's Overview");

  return (
    <form
      className="new-project-modal__form"
      noValidate
      onSubmit={(event) => {
        if (needsFolder || needsUrl || submission.submitting) {
          event.preventDefault();
          return;
        }
        if (cloning && clone) {
          event.preventDefault();
          clone.create();
          return;
        }
        void submit(event);
      }}
    >
      <div className="new-project-modal__draft-scroll">
        <fieldset
          className="new-project-modal__draft-fields"
          disabled={submission.submitting}
        >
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
      </div>
      <ResponsiveSurfaceActions className="new-project-modal__actions">
        {hint && (
          <p
            className="new-project-modal__hint"
            role={clone?.notice ? 'status' : undefined}
          >
            {!clone?.notice && !clone?.failure && (
              <InfoGlyph aria-hidden="true" />
            )}
            {hint}
          </p>
        )}
        {!submission.submitting && (
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
        )}
        <Button
          type="submit"
          variant="primary"
          pending={submission.submitting}
          disabled={
            !(canSubmit || (cloning && clone?.malformedUrl)) ||
            needsFolder ||
            needsUrl
          }
        >
          {clone?.failure ? 'Try again' : 'Create project'}
        </Button>
      </ResponsiveSurfaceActions>
    </form>
  );
}

const KEEP_OPEN =
  'Keep this window open until setup finishes. If it closes early, New project offers to finish the setup next time.';
const RESTARTED = 'Stopped when Station restarted.';
const UNCONFIRMED = "Station couldn't confirm the project was created.";

type FrameProps = {
  state: NewProjectModalState;
  onClose: () => void;
  historyMode: 'route' | 'entry';
  returnFocusTarget?: HTMLElement | null;
};

function NewProjectFrame({
  state,
  onClose,
  historyMode,
  returnFocusTarget,
  formSubmit,
  clone,
  scope,
}: FrameProps & {
  formSubmit: FormSubmit;
  clone: Clone | null;
  scope: Scope | null;
}) {
  const nameRef = useRef<HTMLInputElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const profile = usePlatformProfile();
  const offerFolder = hasLocalStationForProfile(profile);
  const { draft, submission } = state;
  const creationRecovery =
    submission.hasRecoveryIntent || submission.hasCreatedProject;
  const cloneRecovery = clone?.recovering && !creationRecovery;
  const recovering = creationRecovery || cloneRecovery;
  const record = clone?.acquisition.record;
  const recoveredName =
    submission.recovery.pending?.draft.name ??
    clone?.acquisition.restored.setup?.name;
  const running = Boolean(
    clone?.cloning ||
      submission.submitting ||
      (cloneRecovery && record?.phase === 'acquiring'),
  );
  const creatingCloneProject =
    draft.source === 'clone' && submission.submitting;
  const liveSteps =
    !recovering &&
    (clone?.cloning || clone?.interrupted || creatingCloneProject);
  // A retained creation record can appear while the live clone is publishing its project.
  const showLiveSteps =
    liveSteps || (creatingCloneProject && !submission.hasCreatedProject);
  const showRecovery = recovering && !showLiveSteps;
  const title = showRecovery
    ? recoveredName
      ? `Finish setting up ${recoveredName}`
      : 'Finish setup'
    : showLiveSteps
      ? `Creating ${draft.resolvedName}`
      : 'New project';
  const source = showLiveSteps
    ? normalizeGitOrigin(record?.canonicalRemote ?? draft.cloneUrl)
    : '';
  const readFailed =
    submission.recovery.corrupt ||
    submission.recovery.operation.isError ||
    (cloneRecovery &&
      (clone.acquisition.restored.corrupt ||
        clone.acquisition.operation.isError));
  const unavailable = submission.recovery.outcome?.phase === 'unavailable';

  useEffect(() => {
    if (showLiveSteps || showRecovery)
      progressRef.current
        ?.closest<HTMLElement>('.responsive-surface-panel')
        ?.focus();
  }, [showLiveSteps, showRecovery]);

  function chooseExistingFolder() {
    moveTo(state, clone, 'folder');
  }

  const chooseFolder = offerFolder && (
    <Button variant="ghost" onClick={chooseExistingFolder}>
      Use a folder instead
    </Button>
  );

  function setAside() {
    if (creationRecovery) submission.setAsideRecovery();
    if (clone?.recovering) clone.acquisition.clear();
  }

  return (
    <ResponsiveDialogSurface
      layer="dialog"
      onClose={onClose}
      dismissible={!running}
      historyMode={historyMode}
      returnFocusTarget={returnFocusTarget}
      initialFocusRef={nameRef}
      initialFocusPolicy="desktop"
      ariaLabelledBy="new-project-modal-title"
      overlayClassName="new-project-modal__overlay"
      panelClassName="new-project-modal"
    >
      <NewProjectModalHeader
        title={title}
        subtitle={
          source
            ? `from ${source}`
            : showRecovery || showLiveSteps
              ? undefined
              : 'A project keeps the chats, tasks and files for one piece of work together.'
        }
        onClose={running ? undefined : onClose}
      />
      {showLiveSteps ? (
        <div className="new-project-modal__form" ref={progressRef}>
          <div className="new-project-modal__draft-scroll">
            <NewProjectSteps
              step={
                creatingCloneProject || record?.phase === 'ready'
                  ? 'create'
                  : clone?.interrupted
                    ? 'clone'
                    : (clone?.cloneStep ?? 'check')
              }
              state={
                clone?.interrupted && !clone.cloning ? 'failed' : 'running'
              }
              detail={
                clone?.interrupted && !clone.cloning ? RESTARTED : undefined
              }
              startedAt={record?.updatedAt}
            />
          </div>
          <ResponsiveSurfaceActions className="new-project-modal__actions new-project-modal__progress-actions">
            {running ? (
              <>
                <p className="new-project-modal__hint">{KEEP_OPEN}</p>
                {clone?.cloning &&
                  !creatingCloneProject &&
                  record?.phase !== 'ready' && (
                    <Button
                      variant="secondary"
                      pending={clone.stopRequested}
                      pendingLabel="Stopping…"
                      onClick={clone.cancel}
                    >
                      Cancel clone
                    </Button>
                  )}
              </>
            ) : (
              <>
                {chooseFolder}
                <Button variant="primary" onClick={clone?.create}>
                  Try again
                </Button>
              </>
            )}
          </ResponsiveSurfaceActions>
        </div>
      ) : showRecovery ? (
        <div className="new-project-modal__form" ref={progressRef}>
          <div className="new-project-modal__draft-scroll">
            {readFailed ? (
              <p role="alert">Couldn't read the saved setup.</p>
            ) : submission.recoveryBusy || (cloneRecovery && !record) ? (
              <SkeletonBlock label="Checking saved setup" />
            ) : cloneRecovery ? (
              <NewProjectSteps
                step={
                  record?.phase === 'ready'
                    ? 'create'
                    : clone.cloning
                      ? clone.cloneStep
                      : 'clone'
                }
                state={
                  record?.phase === 'acquiring' || clone.cloning
                    ? 'running'
                    : record?.phase === 'ready'
                      ? 'waiting'
                      : 'failed'
                }
                detail={
                  record?.phase === 'acquiring'
                    ? 'This window closed before the clone finished.'
                    : !clone.cloning && record?.interrupted
                      ? RESTARTED
                      : !clone.cloning && record?.phase === 'failed'
                        ? "Station couldn't clone this repository."
                        : undefined
                }
                startedAt={record?.updatedAt}
              />
            ) : (
              <NewProjectSteps
                step="create"
                state={submission.hasCreatedProject ? 'done' : 'failed'}
                detail={
                  submission.hasCreatedProject
                    ? undefined
                    : unavailable
                      ? 'The original Project is no longer available.'
                      : UNCONFIRMED
                }
                includesClone={Boolean(
                  submission.recovery.pending?.draft.repositoryAcquisitionId,
                )}
              />
            )}
            {submission.error && <p role="alert">{submission.error}</p>}
          </div>
          {!running && (
            <ResponsiveSurfaceActions className="new-project-modal__actions new-project-modal__progress-actions">
              <div className="new-project-modal__set-aside">
                <Button variant="ghost" tone="link" onClick={setAside}>
                  Set this aside
                </Button>
                <p>Anything already created is kept.</p>
              </div>
              {!readFailed && !submission.recoveryBusy && !unavailable && (
                <>
                  {cloneRecovery && record?.phase === 'failed' && chooseFolder}
                  {submission.hasCreatedProject && historyMode !== 'entry' && (
                    <Button
                      variant="secondary"
                      onClick={() => void formSubmit.submit(NO_EVENT)}
                    >
                      Open project anyway
                    </Button>
                  )}
                  {(!cloneRecovery || record) && (
                    <Button
                      variant="primary"
                      onClick={() => {
                        if (cloneRecovery) clone.create();
                        else void formSubmit.submit(NO_EVENT);
                      }}
                    >
                      {submission.hasCreatedProject && historyMode === 'entry'
                        ? 'Select project'
                        : 'Finish setup'}
                    </Button>
                  )}
                </>
              )}
            </ResponsiveSurfaceActions>
          )}
        </div>
      ) : (
        <NewProjectForm
          state={state}
          clone={clone}
          formSubmit={formSubmit}
          scope={scope}
          onClose={onClose}
          nameRef={nameRef}
          selectForDraft={historyMode === 'entry'}
          offerFolder={offerFolder}
        />
      )}
    </ResponsiveDialogSurface>
  );
}

function NewProjectFormWithClone({
  scope,
  ...props
}: FrameProps & { scope: Scope }) {
  const formSubmit = useNewProjectFormSubmit(props.state);
  const clone = useNewProjectClone({
    state: props.state,
    scope,
    createProject: () => formSubmit.submit(NO_EVENT),
  });
  return (
    <NewProjectFrame
      {...props}
      clone={clone}
      formSubmit={formSubmit}
      scope={scope}
    />
  );
}

function NewProjectFormWithoutClone(props: FrameProps) {
  const formSubmit = useNewProjectFormSubmit(props.state);
  return (
    <NewProjectFrame
      {...props}
      clone={null}
      formSubmit={formSubmit}
      scope={null}
    />
  );
}

export function NewProjectModalContent(props: FrameProps) {
  const scope = useHostRequestAuthorityScope();
  const { apiBase } = useApiBase();
  return scope ? (
    <NewProjectFormWithClone
      key={JSON.stringify([apiBase, scope.authorityKey])}
      scope={scope}
      {...props}
    />
  ) : (
    <NewProjectFormWithoutClone {...props} />
  );
}
