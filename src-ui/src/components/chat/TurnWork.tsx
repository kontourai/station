import type { TurnChangedFiles } from '@kontourai/station-contracts/turn-changed-files';
import {
  getJson,
  readEnvelopeOrThrow,
  useFeaturePreviewsQuery,
} from '@kontourai/station-sdk';
import { useQueries } from '@tanstack/react-query';
import { type ReactNode, useContext, useState } from 'react';
import { graduatedOn } from '../../hooks/useGraduatedFeature';
import { Button } from '../Button';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import {
  ArrowDownGlyph,
  ArrowRightGlyph,
  DiffGlyph,
  DocumentGlyph,
  MessageGlyph,
  TimeGlyph,
} from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { Empty, ErrorState, SkeletonList } from '../state';
import { Tag } from '../Tag';
import { ApprovalSheetContext } from './ApprovalSheetContext';
import type { ChatTurnPatchTarget } from './ChatTurnPatchContext';
import type { TranscriptTurnLandmark } from './transcriptTurnLandmarks';
import {
  checkpointTurns,
  fileHistories,
  newDestination,
  type TurnWorkState,
  type WorkItem,
  workTurns,
} from './turnWorkModel';

const loadPatch = () => import('./TurnWorkPatch');
type Jump = (index: number, row?: string) => void;
type View = 'Turns' | 'Replies' | 'Files';

export function TurnWork({
  work,
  landmarks,
  jump,
  conversationId,
  close,
  children,
}: {
  work: TurnWorkState;
  landmarks: readonly TranscriptTurnLandmark[];
  jump: Jump;
  conversationId: string;
  close: () => void;
  children: ReactNode;
}) {
  const [view, setView] = useState<View>('Turns');
  const turns = workTurns(landmarks, work.rows);
  const replies = turns.filter((t) => t.reply);
  return (
    <div className="turn-work">
      <WorkActions
        work={work}
        turns={turns}
        jump={jump}
        close={close}
        showPartial={view !== 'Turns'}
      >
        <fieldset aria-label="Browse by" className="turn-work__views">
          {(['Turns', 'Replies', 'Files'] as const).map((name) => (
            <Button
              key={name}
              variant="ghost"
              aria-pressed={view === name}
              active={view === name}
              onClick={() => setView(name)}
            >
              {name === 'Files' ? (
                <DocumentGlyph />
              ) : name === 'Replies' ? (
                <MessageGlyph />
              ) : (
                <TimeGlyph />
              )}
              {name}
            </Button>
          ))}
        </fieldset>
      </WorkActions>
      {view === 'Turns' ? (
        children
      ) : !work.ready ? (
        <SkeletonList count={2} label="Updating history" />
      ) : view === 'Files' ? (
        <TurnFiles
          turns={turns}
          conversationId={conversationId}
          revision={work.revision}
          jump={jump}
        />
      ) : replies.length ? (
        replies
          .reverse()
          .map((item) => (
            <TurnReply key={item.mark.rowId} item={item} jump={jump} />
          ))
      ) : (
        <Empty label="Replies will appear here" variant="compact" />
      )}
    </div>
  );
}

export function WorkActions({
  work,
  turns,
  jump,
  close,
  showPartial,
  children,
}: {
  work: TurnWorkState;
  turns: WorkItem[];
  jump: Jump;
  close: () => void;
  showPartial: boolean;
  children?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const loadEarlier = async () => {
    setFailed(false);
    try {
      await work.loadEarlier?.();
    } catch {
      setFailed(true);
    }
  };
  const sheet = useContext(ApprovalSheetContext);
  const first = work.ready ? newDestination(work, turns) : undefined;
  const decision = work.requests.find((request) => request.approvalId);
  return (
    <>
      {first && first !== 'missing' && (
        <Button variant="primary" onClick={() => jump(first.index, first.row)}>
          First new message <ArrowRightGlyph />
        </Button>
      )}
      {work.ready && sheet && decision?.approvalId && (
        <Button
          variant="secondary"
          onClick={() => {
            if (
              decision.approvalId &&
              sheet.show({
                requestId: decision.approvalId,
                threadId: decision.approvalThreadId,
              })
            )
              close();
          }}
        >
          <TimeGlyph />
          {work.requests.length > 1
            ? `Review requests (${work.requests.length})`
            : decision.requestKind === 'input'
              ? 'Answer question'
              : 'Review request'}
          <ArrowRightGlyph />
        </Button>
      )}
      {children}
      {work.ready &&
        (first === 'missing' || (showPartial && work.partial)) &&
        (failed && work.loadEarlier ? (
          <ErrorState
            variant="compact"
            title="Couldn't load earlier messages"
            onRetry={loadEarlier}
            retrying={work.loading}
          />
        ) : (
          <div className="turn-work__scope">
            <span>
              {first === 'missing'
                ? 'Last visit outside available history'
                : 'Loaded turns only'}
            </span>
            {work.loadEarlier && (
              <Button
                variant="secondary"
                size="sm"
                disabled={work.loading}
                onClick={loadEarlier}
              >
                Load earlier
              </Button>
            )}
          </div>
        ))}
    </>
  );
}

export function TurnReply({ item, jump }: { item: WorkItem; jump: Jump }) {
  return (
    <div className="turn-work__pair">
      <Button variant="ghost" onClick={() => jump(item.index)}>
        <span>{item.mark.prompt}</span>
        <ArrowRightGlyph />
      </Button>
      {item.reply && (
        <Button variant="ghost" onClick={() => jump(item.index, item.reply)}>
          <MessageGlyph />
          <span>
            {item.mark.reply ||
              (item.mark.marker === 'failed' ? 'View error' : 'View response')}
          </span>
        </Button>
      )}
    </div>
  );
}

export function TurnFiles({
  partial,
  turns,
  conversationId,
  revision,
  jump,
}: {
  partial?: boolean;
  turns: WorkItem[];
  conversationId: string;
  revision: number;
  jump: Jump;
}) {
  const connection = useOptionalConversationConnection();
  const station = connection?.station;
  const scope = connection?.requestScope;
  const apiBase = connection?.apiBase;
  const allowed =
    !!apiBase &&
    !!scope?.isCurrent() &&
    !!station?.isCurrent() &&
    station?.capabilities.checkpointRead.state === 'allowed' &&
    !connection?.record?.readOnly;
  const sessions = [
    ...new Set(turns.flatMap((t) => (t.sessionId ? [t.sessionId] : []))),
  ];
  const queries = useQueries({
    queries: sessions.map((sessionId) => ({
      queryKey: [
        'turn-work-files',
        station?.runtimeKey,
        scope?.authorityKey,
        conversationId,
        sessionId,
        revision,
      ],
      enabled: allowed,
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        if (!scope?.isCurrent() || !station?.isCurrent())
          throw new Error('Station changed');
        const response = await getJson(
          `${apiBase}/api/orchestration/sessions/${encodeURIComponent(sessionId)}/checkpoints?revision=${revision}`,
          { requestScope: scope, signal, redirect: 'error' },
        );
        const records =
          await readEnvelopeOrThrow<
            { turnId: string; changedFiles: TurnChangedFiles }[]
          >(response);
        if (!Array.isArray(records)) throw new Error('Checkpoints unavailable');
        return new Map(
          records.map((record) => [record.turnId, record.changedFiles]),
        );
      },
    })),
  });
  const canInspect =
    allowed && station?.capabilities.checkpointRestore.state === 'allowed';
  const previews = useFeaturePreviewsQuery(
    apiBase ?? '',
    { enabled: canInspect },
    scope,
  );
  // Older hosts refuse these reads while their former `parallel-worktree`
  // preview is off. Drop this check when those hosts age out.
  const patchTarget =
    canInspect &&
    scope &&
    !previews.isError &&
    !previews.isFetching &&
    graduatedOn(previews.data, 'parallel-worktree')
      ? { station, scope, apiBase }
      : undefined;
  const [selected, select] = useState<string>();
  if (!allowed)
    return <ErrorState title="Checkpoints unavailable" variant="compact" />;
  if (queries.some((q) => q.isFetching))
    return <SkeletonList count={2} label="Loading changed files" />;
  const bySession = new Map(
    queries.map((q, i) => [sessions[i], q.isError ? undefined : q.data]),
  );
  const items = checkpointTurns(turns).map((item) => ({
    ...item,
    changes:
      item.sessionId && item.mark.turnId
        ? bySession.get(item.sessionId)?.get(item.mark.turnId)
        : undefined,
  }));
  const missing = items.filter((t) => t.changes?.status !== 'available');
  const histories = fileHistories(items);
  const file = histories.find((h) => h.id === selected);
  const failed = queries.filter((q) => q.isError);
  return (
    <>
      {partial !== undefined && (
        <h3>
          Changed files
          {histories.length > 0 && (
            <>
              {' '}
              · {histories.length}
              {partial || missing.length ? '+' : ''}
            </>
          )}
        </h3>
      )}
      {failed.length > 0 && (
        <ErrorState
          title="Some checkpoints are unavailable"
          variant="compact"
          action={
            <Button
              variant="secondary"
              onClick={() => {
                for (const q of failed) void q.refetch();
              }}
            >
              Retry
            </Button>
          }
        />
      )}
      {histories.map((history) => (
        <div className="turn-work__file" key={history.id}>
          <Button
            variant="ghost"
            aria-expanded={file === history}
            onClick={() => select(file === history ? undefined : history.id)}
          >
            {file === history ? <ArrowDownGlyph /> : <ArrowRightGlyph />}
            {partial !== undefined && (
              <Tag>
                <abbr title={history.status}>
                  {
                    { added: 'A', modified: 'M', renamed: 'R', deleted: 'D' }[
                      history.status
                    ]
                  }
                </abbr>
              </Tag>
            )}
            <span className="turn-work__path">
              {[...history.names].join(' → ')}
            </span>
            <span>
              {history.items.size} {history.items.size === 1 ? 'turn' : 'turns'}
            </span>
          </Button>
          {file === history &&
            [...history.items].map((item) => (
              <div className="turn-work__change" key={item.mark.rowId}>
                <TurnReply item={item} jump={jump} />
                {patchTarget && item.sessionId && item.mark.turnId ? (
                  <PatchDisclosure
                    target={{
                      ...patchTarget,
                      sessionId: item.sessionId,
                      turnId: item.mark.turnId,
                    }}
                    conversationId={conversationId}
                    revision={revision}
                  />
                ) : (
                  <span>Patch unavailable</span>
                )}
              </div>
            ))}
        </div>
      ))}
      {!histories.length && !missing.length && (
        <Empty
          variant="compact"
          label={
            items.length ? 'No file changes in loaded turns' : 'No loaded turns'
          }
        />
      )}
      {missing.length > 0 && (
        <details>
          <summary>Checkpoint unavailable ({missing.length})</summary>
          {missing.map((item) => (
            <TurnReply key={item.mark.rowId} item={item} jump={jump} />
          ))}
        </details>
      )}
    </>
  );
}

function PatchDisclosure({
  target,
  conversationId,
  revision,
}: {
  target: ChatTurnPatchTarget;
  conversationId: string;
  revision: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <DiffGlyph />
        {open ? 'Hide patch' : 'View patch'}
      </Button>
      {open && (
        <LazyBoundary
          load={loadPatch}
          pending={<SkeletonList count={2} label="Loading patch viewer" />}
          componentProps={{ target, conversationId, historyRevision: revision }}
        />
      )}
    </>
  );
}
