import type { EnvironmentRef } from '@kontourai/station-contracts/execution-target';
import type { ProjectStartIntent } from '@kontourai/station-contracts/project';
import { useEffect } from 'react';
import {
  deriveProjectSlug,
  inferProjectNameFromPath,
  inferProjectNameFromRepositoryUrl,
  looksLikeGitUrl,
  normalizeWorkingDirectory,
} from '../components/modals/project-form-utils';
import {
  PROJECT_CONTINUATION_PARAM,
  readProjectContinuationDraft,
} from '../lib/continue-in-project';
import type { ProjectRecoveryScope } from '../lib/project-onboarding-recovery';
import { useNewProjectFolderDetection } from './useNewProjectFolderDetection';
import { useProjectDraftState } from './useProjectDraftState';

/** Where the work lives: the three choices New Project offers. */
export type NewProjectSource = 'empty' | 'folder' | 'clone';

function useProjectDraftValues(partition?: string, livePartition?: string) {
  const [name, setName] = useProjectDraftState('', partition);
  const [icon, setIcon] = useProjectDraftState('', partition);
  const [iconDisabled, setIconDisabled] = useProjectDraftState(
    false,
    partition,
  );
  const [description, setDescription] = useProjectDraftState('', partition);
  const [directory, setDirectory] = useProjectDraftState('', partition);
  // What was typed for A folder. `directory` is what the project will be
  // made in, which is empty for Start empty and the finished clone for Clone
  // from Git, so the typed path lives here and survives a change of source.
  const [folderPath, setFolderPath] = useProjectDraftState('', partition);
  // Where Station makes the folder, once the person has changed it.
  const [parentFolder, setParentFolder] = useProjectDraftState<string | null>(
    null,
    partition,
  );
  const [startIntent, setStartIntent] =
    useProjectDraftState<ProjectStartIntent>('blank', partition);
  const [source, setSource] = useProjectDraftState<NewProjectSource>(
    'empty',
    partition,
  );
  // A source typed here has not been checked by anyone and may carry a
  // credential the person pasted by mistake, so it belongs to the live
  // authority, not to the account's saved-setup partition: it is gone when
  // the connection changes.
  const [cloneUrl, setCloneUrl] = useProjectDraftState('', livePartition);
  const [cloneRef, setCloneRef] = useProjectDraftState('', livePartition);
  const [cloneSubdirectory, setCloneSubdirectory] = useProjectDraftState(
    '',
    livePartition,
  );
  const [repositoryAcquisition, setRepositoryAcquisition] =
    useProjectDraftState<{
      id: string;
      directory: string;
      recoveryKey: string;
    } | null>(null, partition);
  const [nameTouched, setNameTouched] = useProjectDraftState(false, partition);
  const [showIconChoices, setShowIconChoices] = useProjectDraftState(
    false,
    partition,
  );
  const [defaultEnvironment, setDefaultEnvironment] =
    useProjectDraftState<EnvironmentRef>({ kind: 'current' }, partition);
  const [copyEngineChats, setCopyEngineChats] = useProjectDraftState(
    true,
    partition,
  );

  return {
    copyEngineChats,
    setCopyEngineChats,
    cloneRef,
    cloneSubdirectory,
    cloneUrl,
    description,
    defaultEnvironment,
    directory,
    folderPath,
    setFolderPath,
    parentFolder,
    setParentFolder,
    setCloneRef,
    setCloneSubdirectory,
    setCloneUrl,
    setSource,
    source,
    startIntent,
    setStartIntent,
    repositoryAcquisition,
    setRepositoryAcquisition,
    icon,
    iconDisabled,
    setIconDisabled,
    name,
    nameTouched,
    setDescription,
    setDefaultEnvironment,
    setDirectory,
    setIcon,
    setName,
    setNameTouched,
    setShowIconChoices,
    showIconChoices,
  };
}

function useDraftReset(isOpen: boolean, reset: () => void) {
  useEffect(() => {
    if (!isOpen) reset();
  }, [isOpen, reset]);
}

/** Form-only state. Starter selection and submission live in dedicated hooks. */
export function useNewProjectDraft(
  isOpen: boolean,
  partition?: string,
  scope?: ProjectRecoveryScope,
) {
  const livePartition = scope
    ? JSON.stringify([scope.apiBase, scope.authorityKey])
    : undefined;
  const draft = useProjectDraftValues(partition, livePartition);
  const [continuationId, setContinuationId] = useProjectDraftState<
    string | null
  >(null, partition);
  const normalizedDirectory = normalizeWorkingDirectory(draft.directory);
  // What the server says about the folder in the field. A name is taken from
  // the folder once that answer is in, so a half-typed path never names the
  // project; a server that cannot answer does not stand in the way of naming.
  const folder = useNewProjectFolderDetection({
    enabled: isOpen && draft.source === 'folder',
    normalizedDirectory,
    partition,
  });
  // A clone names the project after its repository, from an address that is
  // one; the checkout's own folder only appears once the clone finishes and
  // says nothing the URL did not.
  const folderNamed =
    folder.state === 'repo' ||
    folder.state === 'plain' ||
    folder.state === 'unanswered';
  const derivedName =
    draft.source === 'clone'
      ? looksLikeGitUrl(draft.cloneUrl)
        ? inferProjectNameFromRepositoryUrl(draft.cloneUrl)
        : ''
      : draft.source === 'folder'
        ? folderNamed
          ? inferProjectNameFromPath(normalizedDirectory)
          : ''
        : inferProjectNameFromPath(normalizedDirectory);
  const reset = () => {
    setContinuationId(null);
    draft.setName('');
    draft.setIcon('');
    draft.setIconDisabled(false);
    draft.setDescription('');
    draft.setDefaultEnvironment({ kind: 'current' });
    draft.setCopyEngineChats(true);
    draft.setDirectory('');
    draft.setFolderPath('');
    draft.setParentFolder(null);
    draft.setStartIntent('blank');
    draft.setSource('empty');
    draft.setCloneUrl('');
    draft.setCloneRef('');
    draft.setCloneSubdirectory('');
    draft.setRepositoryAcquisition(null);
    draft.setNameTouched(false);
    draft.setShowIconChoices(false);
  };

  useDraftReset(isOpen, reset);
  // #3552: "Add a project for this folder" opens New project at
  // `/projects/new?directory=<folder>`, with that folder already chosen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: prefill once per opening and draft partition so typing cannot reload it.
  useEffect(() => {
    if (!isOpen || window.location.pathname !== '/projects/new') return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get(PROJECT_CONTINUATION_PARAM);
    const prefill =
      token === null
        ? {
            name: params.get('name'),
            description: params.get('description'),
            directory: params.get('directory'),
          }
        : scope
          ? readProjectContinuationDraft(scope, token)
          : undefined;
    setContinuationId(prefill ? token : null);
    if (!prefill) return;
    if (prefill.name) {
      draft.setName(prefill.name);
      draft.setNameTouched(true);
    }
    if (prefill.description) draft.setDescription(prefill.description);
    if (prefill.directory) {
      draft.setStartIntent('workspace');
      draft.setSource('folder');
      draft.setDirectory(prefill.directory);
      draft.setFolderPath(prefill.directory);
    }
  }, [isOpen, partition]);

  // The name and slug the submission will carry, derived once here so the
  // pre-POST duplicate check and the request itself cannot disagree.
  // Until the person names it, the name follows the source. Read here, never
  // written: a write could land on a name that is being restored.
  const name = draft.nameTouched ? draft.name : derivedName;
  const resolvedName = name.trim() || derivedName;

  return {
    ...draft,
    name,
    continuationId,
    derivedName,
    folder,
    derivedSlug: deriveProjectSlug(resolvedName),
    normalizedDirectory,
    resolvedName,
  };
}
