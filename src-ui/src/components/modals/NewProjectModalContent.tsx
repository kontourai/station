import { type RefObject, useEffect, useRef, useState } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useNewProjectClone } from '../../hooks/useNewProjectClone';
import type { NewProjectSource } from '../../hooks/useNewProjectDraft';
import { useNewProjectFormSubmit } from '../../hooks/useNewProjectFormSubmit';
import type { useNewProjectModalState } from '../../hooks/useNewProjectModalState';
import { hasLocalStationForProfile } from '../../platform/client-origin-surface';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { Button } from '../Button';
import { CopyEngineChatsRow } from '../CopyEngineChatsRow';
import { InfoGlyph } from '../icons/Glyph';
import {
  ResponsiveDialogCloseButton,
  ResponsiveDialogSurface,
  ResponsiveSurfaceActions,
} from '../ResponsiveDialogSurface';
import { ErrorState, SkeletonBlock } from '../state';
import type { AttachedNoticeMessage } from '../state/AttachedNotice';
import { NewProjectCloneSource } from './NewProjectCloneSource';
import { NewProjectFolderSource } from './NewProjectFolderSource';
import {
  NewProjectDescriptionField,
  NewProjectEnvironmentPicker,
  NewProjectIdentityField,
} from './NewProjectFormFields';
import { NewProjectPlace } from './NewProjectPlace';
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

/** A Project has this name: known beforehand, or said by the Station. */
function nameIsTaken({ namesake, submission }: NewProjectModalState) {
  return (
    !submission.hasCreatedProject &&
    !submission.hasRecoveryIntent &&
    (namesake !== undefined || Boolean(submission.nameConflict))
  );
}

/** Certain, so that Create could only fail. */
function nameIsRefused(state: NewProjectModalState) {
  return (
    nameIsTaken(state) &&
    (state.namesakeConfirmed || Boolean(state.submission.nameConflict))
  );
}

/** Said at the field, with a free name to take instead. */
function nameNotice(
  state: NewProjectModalState,
  onUse: (name: string) => void,
): AttachedNoticeMessage | null {
  if (!nameIsTaken(state)) return null;
  const { draft, freeName, namesake } = state;
  // The name stands in its field: said again only if it's written differently.
  const same =
    namesake === undefined ||
    namesake.toLowerCase() === draft.resolvedName.toLowerCase();
  return {
    tone: nameIsRefused(state) ? 'danger' : 'warning',
    text: same
      ? 'You already have a Project with this name.'
      : `You already have a Project called ${namesake}.`,
    ...(freeName && {
      action: { label: `Use ${freeName}`, onClick: () => onUse(freeName) },
    }),
  };
}

function NewProjectIdentityInput({
  state,
  inputRef,
  hint,
  onUseFolder,
}: {
  state: NewProjectModalState;
  inputRef: RefObject<HTMLInputElement | null>;
  hint: string;
  onUseFolder?: (path: string) => void;
}) {
  const { draft, iconCandidates, place } = state;
  const rename = (name: string) => {
    draft.setNameTouched(true);
    draft.setName(name);
  };
  return (
    <NewProjectIdentityField
      inputRef={inputRef}
      candidates={iconCandidates.data ?? []}
      icon={draft.icon}
      iconDisabled={draft.iconDisabled}
      name={draft.name}
      derivedName={draft.derivedName}
      nameNotice={nameNotice(state, rename)}
      nameRefused={nameIsRefused(state)}
      showIconChoices={draft.showIconChoices}
      iconCandidatesFetching={iconCandidates.isFetching}
      onIconChange={(icon, disabled) => {
        draft.setIcon(icon);
        draft.setIconDisabled(disabled === true);
      }}
      onNameChange={rename}
      onToggleIconChoices={() =>
        draft.setShowIconChoices(!draft.showIconChoices)
      }
      hint={place ? undefined : hint}
    >
      {place && (
        <NewProjectPlace
          state={state}
          place={place}
          nameTaken={nameIsTaken(state)}
          onUseFolder={onUseFolder}
        />
      )}
    </NewProjectIdentityField>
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
  empty: 'Pick an icon from the badge. You can rename the project any time.',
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
  const { draft } = state;
  const source = draft.source;
  const hint = draft.nameTouched ? NAME_HINTS.empty : NAME_HINTS[source];
  const identity = (
    <NewProjectIdentityInput
      state={state}
      inputRef={nameRef}
      hint={hint}
      onUseFolder={
        offerFolder
          ? (path) => {
              choose('folder');
              draft.setFolderPath(path);
              draft.setDirectory(path);
            }
          : undefined
      }
    />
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
    moveTo(state, clone, next);
  }

  return (
    <>
      {(folderUsable || cloneUsable) && (
        <NewProjectSourceChoice
          value={source}
          stationName={stationName}
          offerFolder={folderUsable}
          offerClone={cloneUsable}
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
          stationName={stationName}
          onUseFolder={folderUsable ? () => choose('folder') : undefined}
        />
      )}
      {identity}
      {source !== 'empty' && (
        // Alone in its box the row draws no line; More options has its own.
        <div>
          <CopyEngineChatsRow
            id="new-project-copy-engine-chats"
            creating
            checked={draft.copyEngineChats}
            onChange={draft.setCopyEngineChats}
          />
        </div>
      )}
      <NewProjectMoreOptions
        state={state}
        clone={clone}
        stationName={stationName}
      />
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
  const needsUrl =
    cloning && (!draft.cloneUrl.trim() || clone?.gitMissing === true);
  const confirmedFailure = clone?.failure?.nothingCreated;
  // Whatever kept the Project from being made is said at the button; only a
  // folder that was typed says it at its own field.
  const problem =
    sourceError ??
    submission.error ??
    (draft.source === 'folder'
      ? null
      : (submission.directoryError ?? submission.directoryNotice));

  const hint =
    clone?.notice ||
    (clone?.failure
      ? confirmedFailure
        ? 'Nothing was created.'
        : "Station couldn't confirm whether the clone started. Try again to check."
      : draft.source === 'folder'
        ? 'Station works in this folder. No files are moved or copied.'
        : selectForDraft
          ? ''
          : 'Opens ready to chat, with a Tasks board');

  // Create was pressed before the Station said where the Project goes: it goes
  // on by itself with the answer, or stays when that place can't be used.
  const [pressed, setPressed] = useState(false);
  const [silent, setSilent] = useState(false);
  function create() {
    if (cloning && clone) clone.create();
    else void submit({ preventDefault() {} });
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: one press goes on once, when the answer is there.
  useEffect(() => {
    if (!state.placeUnanswered) setSilent(false);
    if (!pressed) return;
    if (!state.placeUnanswered) {
      setPressed(false);
      if (canSubmit) create();
      return;
    }
    const timer = window.setTimeout(() => {
      setPressed(false);
      setSilent(true);
    }, ANSWER_MS);
    return () => window.clearTimeout(timer);
  }, [pressed, state.placeUnanswered]);
  const busy = submission.submitting || pressed;

  return (
    <form
      className="new-project-modal__form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (needsFolder || needsUrl || busy) return;
        // A malformed address is said at once, without asking anything.
        if (state.placeUnanswered && !(cloning && clone?.malformedUrl)) {
          setSilent(false);
          setPressed(true);
          return;
        }
        create();
      }}
    >
      <div className="new-project-modal__draft-scroll">
        <fieldset className="new-project-modal__draft-fields" disabled={busy}>
          <NewProjectDetails
            nameRef={nameRef}
            state={state}
            clone={clone}
            scope={scope}
            stationName={stationName}
            offerFolder={offerFolder}
          />
        </fieldset>
      </div>
      {problem && <ErrorState variant="compact" mark="glyph" title={problem} />}
      <ResponsiveSurfaceActions className="new-project-modal__actions">
        {silent ? (
          <p
            className="new-project-modal__hint new-project-modal__hint--failed"
            role="alert"
          >
            Station didn't answer. Try again.
          </p>
        ) : (
          <p
            className="new-project-modal__hint"
            role={clone?.notice ? 'status' : undefined}
          >
            {hint && !clone?.notice && !clone?.failure && (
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
          pending={busy}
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

/** How long Create waits for where the Project goes before it says so. */
const ANSWER_MS = 5_000;
const KEEP_OPEN =
  'Keep this window open until setup finishes. If it closes early, New project offers to finish the setup next time.';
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
  const isSheet = useIsMobile();
  const profile = usePlatformProfile();
  const offerFolder = hasLocalStationForProfile(profile);
  const { draft, opensProject, submission } = state;
  const creationRecovery =
    !submission.creating &&
    (submission.hasRecoveryIntent || submission.hasCreatedProject);
  const record = clone?.acquisition.record;
  // Another Project got the name meanwhile: back to the form, where it can be
  // changed and the finished clone is used. It stays there while it is typed.
  const [needsName, setNeedsName] = useState(false);
  const nameLost =
    clone?.recovering === true &&
    record?.phase === 'ready' &&
    nameIsRefused(state);
  useEffect(() => {
    if (nameLost) setNeedsName(true);
  }, [nameLost]);
  const cloneRecovery =
    clone?.recovering && !creationRecovery && !nameLost && !needsName;
  const recovering = creationRecovery || cloneRecovery;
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
  const showLiveSteps = liveSteps || creatingCloneProject;
  const showRecovery = recovering && !showLiveSteps;
  const title = showRecovery
    ? recoveredName
      ? `Finish setting up ${recoveredName}`
      : 'Finish setup'
    : showLiveSteps
      ? `Creating ${draft.resolvedName}`
      : 'New project';
  const source = showLiveSteps ? record?.canonicalRemote : undefined;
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

  const steps = clone?.steps(creatingCloneProject);
  const progressActions = (
    <>
      <p className="new-project-modal__hint">{KEEP_OPEN}</p>
      {clone &&
        !creatingCloneProject &&
        record?.phase !== 'ready' &&
        (clone.cloning || (cloneRecovery && record?.phase === 'acquiring')) && (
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
  );
  const tryAgain = (
    <Button variant="primary" onClick={clone?.create}>
      Try again
    </Button>
  );
  const setAsideAction = (
    <div className="new-project-modal__set-aside">
      <Button variant="ghost" tone="link" onClick={setAside}>
        Set this aside
      </Button>
      <p>Anything already created is kept.</p>
    </div>
  );
  const canFinish = !readFailed && !submission.recoveryBusy && !unavailable;
  const finishSetup = canFinish && (!cloneRecovery || record) && (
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
  );
  const recoveryAlternative = canFinish && (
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
    </>
  );

  return (
    <ResponsiveDialogSurface
      layer="dialog"
      onClose={onClose}
      dismissible={!running}
      historyMode={historyMode}
      restoreFocusOnClose={!opensProject}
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
              {...(steps ?? { step: 'create', state: 'running' })}
            />
          </div>
          <ResponsiveSurfaceActions className="new-project-modal__actions new-project-modal__progress-actions">
            {running ? (
              progressActions
            ) : isSheet ? (
              <>
                {tryAgain}
                {chooseFolder}
              </>
            ) : (
              <>
                {chooseFolder}
                {tryAgain}
              </>
            )}
          </ResponsiveSurfaceActions>
        </div>
      ) : showRecovery ? (
        <div className="new-project-modal__form" ref={progressRef}>
          <div className="new-project-modal__draft-scroll">
            {readFailed ? (
              <ErrorState
                variant="compact"
                mark="glyph"
                title="Couldn't read the saved setup."
              />
            ) : submission.recoveryBusy || (cloneRecovery && !record) ? (
              <SkeletonBlock label="Checking saved setup" />
            ) : cloneRecovery && steps ? (
              <NewProjectSteps {...steps} />
            ) : (
              <NewProjectSteps
                step="create"
                state={
                  submission.hasCreatedProject
                    ? 'done'
                    : submission.submitting
                      ? 'running'
                      : unavailable
                        ? 'failed'
                        : 'unknown'
                }
                detail={
                  submission.hasCreatedProject || submission.submitting
                    ? undefined
                    : unavailable
                      ? 'The original project is no longer available.'
                      : UNCONFIRMED
                }
                includesClone={Boolean(
                  submission.recovery.pending?.draft.repositoryAcquisitionId,
                )}
                errorDetail={submission.error ?? undefined}
              />
            )}
          </div>
          <ResponsiveSurfaceActions className="new-project-modal__actions new-project-modal__progress-actions">
            {running ? (
              progressActions
            ) : isSheet ? (
              <>
                {finishSetup}
                {recoveryAlternative}
                {setAsideAction}
              </>
            ) : (
              <>
                {setAsideAction}
                {recoveryAlternative}
                {finishSetup}
              </>
            )}
          </ResponsiveSurfaceActions>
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
