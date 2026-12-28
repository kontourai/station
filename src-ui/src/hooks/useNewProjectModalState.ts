import {
  findProjectSlugConflict,
  type ProjectMetadata,
  type ProjectSlugConflict,
} from '@kontourai/station-contracts/project';
import { useProjectIconCandidatesQuery } from '@kontourai/station-sdk';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import { useNavigation } from '../contexts/NavigationContext';
import { useScopedProjectsQuery } from '../contexts/ProjectsContext';
import { suggestedProjectName } from '../lib/project-name-conflict';
import { forgetOpener } from './sectionFocusIntent';
import { useNewProjectDraft } from './useNewProjectDraft';
import { useNewProjectPlace } from './useNewProjectPlace';
import {
  type ProjectNameConflict,
  useNewProjectSubmit,
} from './useNewProjectSubmit';

interface ProjectsQueryResult {
  data?: ProjectMetadata[];
  isSuccess: boolean;
  refetch: () => Promise<{ data?: ProjectMetadata[]; isError?: boolean }>;
}

/**
 * 4-HOME-007. The duplicate-name answer comes from the projects the user
 * already has, through the same contracts helper `POST /api/projects` uses for
 * its 409 — so the modal and the route cannot describe the same collision
 * differently.
 *
 * This one reads the CACHE, so it is advisory and never blocks:
 * `['projects']` stays fresh for five minutes and the app disables both
 * refetch-on-mount and refetch-on-focus, so an entry deleted by another device,
 * the CLI, or another tab survives here long after the name became free. A veto
 * from that would refuse a legitimate name for minutes and never attempt the
 * POST, which is the only authority on whether a slug is taken.
 *
 * `undefined` means "nothing cached is known to be taken" — never "the name is
 * free". Only the refreshed check at submit (and then the server) can say that.
 */
function useCachedNamesake(
  derivedSlug: string,
  projects: readonly ProjectMetadata[] | undefined,
): { name: string | undefined; conflict: ProjectSlugConflict } | undefined {
  if (!derivedSlug || !projects) return undefined;
  const conflict = findProjectSlugConflict(
    derivedSlug,
    projects.map((project) => project.slug),
  );
  if (!conflict) return undefined;
  return {
    name: projects.find((project) => project.slug === conflict.takenSlug)?.name,
    conflict,
  };
}

export function useNewProjectModalState(
  isOpen: boolean,
  onClose: () => void,
  onCreated?: (slug: string) => void,
) {
  const completionActive = useRef(isOpen);
  // The form is leaving for the Project it made, whose page takes focus.
  const [opensProject, setOpensProject] = useState(false);
  useEffect(() => {
    completionActive.current = isOpen;
    return () => {
      completionActive.current = false;
    };
  }, [isOpen]);
  const { apiBase } = useApiBase();
  const { setProject, navigate } = useNavigation();
  const requestScope = useHostRequestAuthorityScope();
  const authority = requestScope?.isCurrent() ? requestScope : undefined;
  const partition = authority
    ? JSON.stringify([
        authority.apiBase,
        authority.draftRecoveryKey ?? authority.authorityKey,
      ])
    : undefined;
  const draft = useNewProjectDraft(isOpen, partition, authority);
  // Local artwork discovery reads the folder's own files, so it stays on the
  // deliberate "the user finished a folder path" signal. Repo discovery owns
  // its own, wider gate (`useNewProjectFolderDetection`), because its answer
  // is the detection line shown under the folder field.
  const directoryLikelyExists = draft.directory.trim().endsWith('/');
  const iconCandidates = useProjectIconCandidatesQuery(
    draft.normalizedDirectory || undefined,
    { enabled: isOpen && directoryLikelyExists },
  );
  const chosenParent = draft.parentFolder?.trim();
  const { place, unanswered: placeUnanswered } = useNewProjectPlace({
    enabled: isOpen && draft.source !== 'folder',
    scope: authority,
    name: draft.resolvedName,
    parent: chosenParent,
  });
  // The place the person saw or chose, whatever another device chose since.
  // Until the answer about a changed place is there, it's what was typed, or
  // Station's own folder when the field was emptied.
  const parentDirectory =
    place && !place.current && chosenParent !== undefined
      ? chosenParent || place.usual || place.parent
      : place?.parent;
  // Shares the `['projects']` cache the sidebar already holds, so opening the
  // modal usually costs no request at all.
  const projects = useScopedProjectsQuery({
    enabled: isOpen,
  }) as ProjectsQueryResult;
  const known = useCachedNamesake(
    draft.derivedSlug,
    projects.isSuccess ? projects.data : undefined,
  );
  const namesake = known?.name;

  // The list can be minutes old, so it is asked again about such a name. Only
  // a fresh answer keeps Create from being pressed; without one the Station
  // decides at the press.
  const [confirmedSlug, setConfirmedSlug] = useState<string>();
  const { refetch: refreshProjects } = projects;
  const doubtful = isOpen && namesake !== undefined ? draft.derivedSlug : '';
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once for each name that is met.
  useEffect(() => {
    if (!doubtful) return;
    let current = true;
    void (async () => {
      const refreshed = await refreshProjects();
      const slugs = refreshed?.isError
        ? undefined
        : refreshed?.data?.map((project) => project.slug);
      if (current && slugs && findProjectSlugConflict(doubtful, slugs))
        setConfirmedSlug(doubtful);
    })().catch(() => {});
    return () => {
      current = false;
    };
  }, [doubtful]);
  const namesakeConfirmed = doubtful !== '' && confirmedSlug === doubtful;

  /**
   * The only client-side check allowed to refuse a submission: it re-reads the
   * project list from the server first, so the veto is a fresh fact rather than
   * a cache entry. Returns the name conflict to show, or `null` to let the POST
   * go.
   *
   * Every uncertain outcome resolves to `null` — a refetch that threw, or that
   * answered with anything other than a list, tells us nothing, and the server's
   * own 409 (same helper, same sentence) is the correct place for the answer to
   * come from when the client cannot know.
   */
  async function verifySlugAvailability(candidate: {
    name: string;
    slug: string;
  }): Promise<ProjectNameConflict | null> {
    let refreshed: ProjectMetadata[] | undefined;
    try {
      refreshed = (await projects.refetch())?.data;
    } catch {
      return null;
    }
    if (!Array.isArray(refreshed)) return null;
    const conflict = findProjectSlugConflict(
      candidate.slug,
      refreshed.map((project) => project.slug),
    );
    return conflict
      ? { suggestedName: suggestedProjectName(candidate.name, conflict) }
      : null;
  }

  const submission = useNewProjectSubmit({
    isOpen,
    continuationId: draft.continuationId,
    derivedSlug: draft.derivedSlug,
    normalizedDirectory: draft.normalizedDirectory,
    startIntent: draft.startIntent,
    verifySlugAvailability,
    onComplete: async (slug, intent) => {
      if (onCreated) {
        const result = await projects.refetch();
        if (!completionActive.current) return;
        if (authority && !authority.isCurrent())
          throw new Error(
            'Station access changed. Return to the account that created this Project.',
          );
        if (
          result?.isError ||
          !result?.data?.some((project) => project.slug === slug)
        )
          throw new Error(
            'Project created. Try again to select it in the draft.',
          );
        onCreated(slug);
      } else {
        // Committed before the route unmounts the form: only Cancel returns
        // focus to the control that opened it.
        flushSync(() => setOpensProject(true));
        forgetOpener();
        setProject(slug);
        if (intent === 'knowledge' || intent === 'connections')
          navigate(`/projects/${slug}/edit`, {
            section: intent === 'knowledge' ? 'resources' : 'tools',
          });
      }
      onClose();
      // The Overview's ready card says the Project is there; a draft or a
      // settings section does not.
      return (
        Boolean(onCreated) || intent === 'knowledge' || intent === 'connections'
      );
    },
  });

  const restoredRequest = useRef<string | null>(null);
  const pending = submission.recovery.pending;
  const { submitting } = submission;
  useEffect(() => {
    // What this window is sending right now is still what stands in the form.
    if (submitting) return;
    if (!isOpen || !pending) {
      restoredRequest.current = null;
      return;
    }
    const marker = JSON.stringify([partition, pending.requestId]);
    if (restoredRequest.current === marker) return;
    restoredRequest.current = marker;
    draft.setName(pending.draft.name);
    draft.setStartIntent(pending.startIntent ?? 'workspace');
    draft.setSource(pending.draft.workingDirectory ? 'folder' : 'empty');
    draft.setNameTouched(true);
    draft.setIcon(pending.draft.icon ?? '');
    draft.setIconDisabled(pending.draft.iconDisabled ?? false);
    draft.setDescription(pending.draft.description ?? '');
    draft.setDirectory(pending.draft.workingDirectory ?? '');
    draft.setFolderPath(pending.draft.workingDirectory ?? '');
    draft.setDefaultEnvironment(
      pending.draft.defaultEnvironment ?? { kind: 'current' },
    );
    draft.setCopyEngineChats(pending.draft.copyEngineChats !== false);
  }, [isOpen, pending, partition, draft, submitting]);

  return {
    apiBase,
    draft,
    iconCandidates,
    namesake,
    namesakeConfirmed,
    /** A name like the one that's taken, and free. */
    freeName:
      submission.nameConflict?.suggestedName ??
      (known && suggestedProjectName(draft.resolvedName, known.conflict)),
    opensProject,
    parentDirectory,
    place,
    placeUnanswered,
    submission,
  };
}
