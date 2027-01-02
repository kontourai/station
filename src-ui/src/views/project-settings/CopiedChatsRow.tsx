import type { CopiedChats } from '@kontourai/station-contracts/orchestration';
import { useApiQuery } from '@kontourai/station-sdk';
import {
  deleteCopiedProjectChats,
  readCopiedProjectChats,
  StationHttpError,
  StationRequestAuthorityError,
} from '@kontourai/station-sdk/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageCallout } from '../../components/PageCallout';
import { PageRow } from '../../components/PageRow';
import { ErrorState, SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useUiLabels } from '../../i18n/UiMessages';
import { describeStationFailure } from '../../utils/stationFailure';

function retained(
  { continued, needed, shared }: CopiedChats,
  text: ReturnType<typeof useUiLabels>,
) {
  return [
    continued &&
      (continued === 1
        ? text('1 chat stays because someone continued it in Station.')
        : text`${continued} chats stay because someone continued them in Station.`),
    needed &&
      (needed === 1
        ? text('1 chat stays because other work needs it.')
        : text`${needed} chats stay because other work needs them.`),
    shared &&
      (shared === 1
        ? text('1 chat stays because its folder belongs to several Projects.')
        : text`${shared} chats stay because their folders belong to several Projects.`),
  ]
    .filter(Boolean)
    .join(' ');
}

function unavailable(error: Error | null) {
  return (
    error instanceof StationRequestAuthorityError ||
    (error instanceof StationHttpError &&
      [401, 403, 404].includes(error.status))
  );
}

export function CopiedChatsRow({
  project,
  projectName,
  copying,
  changing,
}: {
  project: string;
  projectName: string;
  /** The saved choice. An unsaved switch never enables deletion. */
  copying: boolean;
  changing: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  const text = useUiLabels();
  const client = useQueryClient();
  const countId = useId();
  const key = [
    'copied-project-chats',
    scope?.apiBase ?? null,
    scope?.authorityKey ?? null,
    project,
  ];
  const [seen, setSeen] = useState(false);
  const [asking, setAsking] = useState(false);
  const query = useApiQuery<CopiedChats>(
    key,
    (signal) => {
      if (!scope?.isCurrent()) throw new StationRequestAuthorityError();
      return readCopiedProjectChats(scope.apiBase, project, {
        requestScope: scope,
        signal,
      });
    },
    {
      enabled: !!scope && (!copying || seen),
      staleTime: 0,
      refetchOnMount: 'always',
      retry: false,
      refetchIntervalForData: (data) =>
        data?.deletion?.state === 'running' ? 2_000 : false,
      refetchIntervalForError: (error) =>
        unavailable(error) ? false : undefined,
    },
  );
  const chats = query.data;
  const job = chats?.deletion;
  const running = job?.state === 'running';
  const canDelete =
    !copying &&
    !changing &&
    !running &&
    (chats?.deletable ?? 0) > 0 &&
    !query.isError;
  useEffect(() => {
    if (running) setSeen(true);
    else if (
      (copying && job?.state === 'done') ||
      (!copying && job?.state === 'stopped')
    )
      setSeen(false);
    if (!canDelete) setAsking(false);
  }, [running, canDelete, copying, job?.state]);

  const deletion = useMutation({
    mutationFn: async () => {
      if (!scope?.isCurrent()) throw new StationRequestAuthorityError();
      return deleteCopiedProjectChats(scope.apiBase, project, {
        requestScope: scope,
      });
    },
    retry: false,
    networkMode: 'always',
    onSuccess: async (result) => {
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData(key, result);
      setSeen(true);
      setAsking(false);
    },
    // A lost response can mean the job already started. Read before asking again.
    onError: async () => {
      await client.invalidateQueries({ queryKey: key, exact: true });
      const latest = client.getQueryData<CopiedChats>(key);
      if (
        latest?.deletion?.state === 'done' &&
        latest.deletable === 0 &&
        (job?.state !== 'done' || job.deleted !== latest.deletion.deleted)
      )
        setSeen(true);
    },
  });

  if (
    !scope?.isCurrent() ||
    unavailable(query.error) ||
    (copying && !seen && !running)
  )
    return null;
  if (query.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load copied chats"
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  if (!chats) return <SkeletonList count={1} label="Checking copied chats" />;
  const count = chats.deletable;
  const label =
    count === 1 ? text('1 copied chat') : text`${count} copied chats`;
  const kept = retained(chats, text);
  return (
    <>
      {job && (seen || running) ? (
        <PageCallout
          calloutId="copied-chats-deletion"
          ariaLabel="Copied chat deletion"
          role="status"
          tone={
            running ? 'info' : job.state === 'stopped' ? 'warning' : 'positive'
          }
          title={
            running ? (
              <>
                Deleting copied chats ·{' '}
                <span>{text`${job.deleted} of ${job.total}`}</span>
              </>
            ) : job.state === 'stopped' ? (
              'Deletion stopped'
            ) : job.deleted === 1 ? (
              '1 copied chat deleted'
            ) : (
              `${job.deleted} copied chats deleted`
            )
          }
        >
          {running ? (
            <>
              <div>
                {job.waiting
                  ? job.waiting === 1
                    ? '1 chat is waiting. Station will try again.'
                    : `${job.waiting} chats are waiting. Station will try again.`
                  : 'You can leave this page. Station continues after a restart.'}
              </div>
              {job.total > 0 && (
                <progress
                  aria-label="Deleting copied chats"
                  max={job.total}
                  value={job.deleted}
                />
              )}
            </>
          ) : job.state === 'stopped' ? (
            `${job.deleted} of ${job.total} deleted before copying resumed.`
          ) : (
            kept
          )}
        </PageCallout>
      ) : (
        !copying &&
        !seen &&
        count === 0 &&
        kept && (
          <PageRow label="Why these copied chats stay" description={kept} />
        )
      )}
      {canDelete && (
        <PageRow
          className="page-row--control-inline"
          label={<span id={countId}>{label}</span>}
          control={
            <Button
              aria-describedby={countId}
              disabled={deletion.isPending}
              onClick={() => {
                deletion.reset();
                setAsking(true);
                void query.refetch();
              }}
            >
              Delete…
            </Button>
          }
        />
      )}
      <ConfirmModal
        isOpen={asking && canDelete}
        variant="danger"
        title={`Delete ${label}?`}
        message={`Station will permanently delete ${label} from ${projectName}. This can’t be undone.`}
        details={
          <>
            <p>The originals stay in the other tools.</p>
            {kept && <p>{kept}</p>}
            <p>
              If you turn copying back on, Station can copy these chats again.
            </p>
          </>
        }
        confirmLabel={count === 1 ? 'Delete 1 chat' : `Delete ${count} chats`}
        confirmDisabled={query.fetchStatus !== 'idle' || deletion.isError}
        pending={deletion.isPending}
        error={
          deletion.error ? describeStationFailure(deletion.error).body : null
        }
        onCancel={() => setAsking(false)}
        onConfirm={() => deletion.mutate()}
      />
    </>
  );
}
