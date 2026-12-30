import type { FormEvent } from 'react';
import { projectIconInputProblem } from '../components/project-icon/ProjectIconPicker';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import type { useNewProjectModalState } from './useNewProjectModalState';

type NewProjectModalState = ReturnType<typeof useNewProjectModalState>;

/** Builds the immutable create request while submit owns the create-once retry state. */
export function useNewProjectFormSubmit(state: NewProjectModalState) {
  const { draft, parentDirectory, place, submission } = state;
  const authority = useHostRequestAuthorityScope();
  const recoveryKey =
    authority &&
    JSON.stringify([
      authority.apiBase,
      authority.draftRecoveryKey ?? authority.authorityKey,
    ]);
  const { resolvedName } = draft;
  const sourceError =
    draft.repositoryAcquisition &&
    draft.repositoryAcquisition.recoveryKey !== recoveryKey
      ? submission.hasCreatedProject
        ? 'Return to the Station account that created this Project to open it.'
        : 'Station access changed. Choose the repository again before creating the Project.'
      : undefined;

  function submit(event: Pick<FormEvent, 'preventDefault'>) {
    if (
      (!resolvedName &&
        !submission.hasRecoveryIntent &&
        !submission.hasCreatedProject) ||
      sourceError
    ) {
      event.preventDefault();
      return;
    }
    return submission.submit(event, {
      name: resolvedName,
      slug: draft.derivedSlug,
      slugFromName: true,
      icon: draft.icon.trim() || undefined,
      ...(draft.iconDisabled ? { iconDisabled: true } : {}),
      description: draft.description.trim() || undefined,
      workingDirectory: draft.normalizedDirectory || undefined,
      ...(draft.source === 'empty' && parentDirectory
        ? { parentDirectory }
        : {}),
      ...(draft.repositoryAcquisition &&
      draft.repositoryAcquisition.directory === draft.normalizedDirectory &&
      draft.repositoryAcquisition.recoveryKey === recoveryKey
        ? { repositoryAcquisitionId: draft.repositoryAcquisition.id }
        : {}),
      ...(draft.defaultEnvironment.kind === 'saved'
        ? { defaultEnvironment: draft.defaultEnvironment }
        : {}),
      // Start empty offers no such choice, so none made earlier is sent.
      ...(draft.source !== 'empty' && !draft.copyEngineChats
        ? { copyEngineChats: false }
        : {}),
    });
  }

  // Create is disabled only for a fact the SERVER supplied on this draft: no
  // name at all, a slug a refreshed project list still says is taken
  // (4-HOME-007), or a directory the server refused (4-HOME-008). A
  // directory check that failed to HAPPEN (`directoryNotice`) is exactly not
  // such a fact and never disables Create — its copy says "Try again", and a
  // disabled retry control made that a lie (#765 F7-class click-eating).
  //
  // The cached duplicate notice deliberately does NOT appear here.
  // `['projects']` stays fresh for five minutes with refetch-on-mount
  // and refetch-on-focus disabled, so a project deleted elsewhere lingers in
  // it; vetoing on that would block a legitimate name for minutes without ever
  // attempting the POST, which is the only authority. The cached notice warns;
  // submission re-checks against the server and only then refuses.
  //
  // The icon is the one client-side veto, and it is not a guess: it is the
  // contracts rule the create route applies (`projectIconProblem`), shown
  // inline under the field, so Create cannot send a value the server will
  // answer with a bare "Validation failed".
  return {
    sourceError,
    canSubmit:
      !sourceError &&
      (Boolean(resolvedName) ||
        submission.hasRecoveryIntent ||
        submission.hasCreatedProject) &&
      !submission.recoveryBusy &&
      !submission.recovery.corrupt &&
      !submission.directoryError &&
      !submission.nameConflict &&
      !(
        state.namesakeConfirmed &&
        !submission.hasCreatedProject &&
        !submission.hasRecoveryIntent
      ) &&
      // Only an answer about what stands there now; a check never holds it up.
      !(place?.current && place.problem) &&
      !projectIconInputProblem(draft.icon.trim()),
    submit,
  };
}
