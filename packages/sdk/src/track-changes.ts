import {
  TRACK_CHANGES_START,
  type TrackChangesFailure,
  type TrackChangesOffer,
  type TrackChangesRefusal,
  type TrackChangesStart,
  type TrackChangesUndo,
} from '@kontourai/station-contracts/track-changes';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import {
  type ApiRequestScope,
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from './client/http';
import { refreshFolderReads } from './query-domains/folderReads';

export {
  TRACK_CHANGES_START,
  type TrackChangesFailure,
  type TrackChangesOffer,
  type TrackChangesRefusal,
  type TrackChangesUndo,
};

const FOLLOW_MS = 1_000;

/**
 * "Track changes" for the folder a view shows, which has to be the Project's
 * own. `offer` says what a press would do and follows one that runs, whoever
 * pressed. It is null when there is nothing for this person: only the Station
 * operator may start it, and an older host doesn't know it.
 *
 * `start` takes the offer's `fingerprint`, so what is saved is what the person
 * saw. `undo` moves Station's own first history aside. `folderChanged` has
 * every view of the folder read it again.
 */
export function useTrackChanges(
  projectSlug: string,
  workingDir: string,
  scope: ApiRequestScope,
) {
  const client = useQueryClient();
  const url = `${scope.apiBase}/api/coding/git/track-changes`;
  const queryKey = [
    'track-changes',
    scope.apiBase,
    scope.authorityKey,
    projectSlug,
    workingDir,
  ];
  const offer = useQuery({
    queryKey,
    queryFn: async (): Promise<TrackChangesOffer | null> => {
      const search = new URLSearchParams({ projectSlug, path: workingDir });
      const response = await getJson(`${url}?${search}`, {
        requestScope: scope,
      });
      if ([401, 403, 404].includes(response.status)) return null;
      return (await readEnvelopeOrThrow<TrackChangesOffer>(response)) ?? null;
    },
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) =>
      state.data?.state === 'saving' ? FOLLOW_MS : false,
  });
  const folderChanged = useCallback(
    () => void refreshFolderReads(client, workingDir),
    [client, workingDir],
  );
  const send = async <T>(method: 'POST' | 'DELETE', more: object = {}) => {
    const result = await readEnvelopeOrThrow<T>(
      await mutateJson(
        url,
        method,
        { requestScope: scope },
        { projectSlug, path: workingDir, ...more },
      ),
    );
    if (!result) throw new Error('Station did not say what happened.');
    return result;
  };
  const start = useMutation({
    mutationFn: (fingerprint: string | undefined) =>
      send<TrackChangesStart>('POST', fingerprint ? { fingerprint } : {}),
    retry: false,
    onSuccess: (result) => {
      if (result.state === 'saving')
        client.setQueryData(queryKey, { state: 'saving' });
      if (result.state === 'look-again')
        client.setQueryData(queryKey, result.offer);
    },
    // The answer may have been lost, not the press: look at the folder.
    onError: () => client.invalidateQueries({ queryKey }),
  });
  const undo = useMutation({
    mutationFn: () => send<TrackChangesUndo>('DELETE'),
    retry: false,
    onSettled: () => {
      void client.invalidateQueries({ queryKey });
      folderChanged();
    },
  });
  return { offer, start, undo, folderChanged };
}
