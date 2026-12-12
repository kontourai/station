import { useEffect, useRef, useState } from 'react';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { CheckGlyph, TimeGlyph, WarningGlyph } from '../icons/Glyph';
import { Empty, ErrorState, SkeletonList } from '../state';
import { TurnWork } from './TurnWork';
import type { TranscriptTurnLandmark } from './transcriptTurnLandmarks';
import type { TurnWorkState } from './turnWorkModel';
import { useTranscriptTurnDirectory } from './useTranscriptTurnDirectory';
import './TranscriptTurnBrowser.css';

export function TranscriptTurnBrowser({
  conversationId,
  work,
  landmarks,
  onJumpLoaded,
  onLoadTurn,
  onClose,
}: {
  conversationId?: string;
  work?: TurnWorkState;
  landmarks: readonly TranscriptTurnLandmark[];
  onJumpLoaded(index: number, row?: string): void;
  onLoadTurn?: (turnId: string, signal: AbortSignal) => Promise<boolean>;
  onClose(): void;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const directory = useTranscriptTurnDirectory(conversationId);
  const indexed = directory.data?.pages[0] != null;
  const turns =
    directory.data?.pages.flatMap((page) => page?.turns ?? []) ?? [];
  const loadedIds = new Set(landmarks.map((turn) => turn.turnId));
  const openTurn = async (turnId: string) => {
    const loaded = landmarks.findIndex((mark) => mark.turnId === turnId);
    if (loaded >= 0 && !onLoadTurn) {
      onJumpLoaded(loaded);
      onClose();
      return;
    }
    if (!onLoadTurn || pending) return;
    const request = new AbortController();
    controller.current?.abort();
    controller.current = request;
    setPending(turnId);
    setFailure(null);
    try {
      const found = await onLoadTurn(turnId, request.signal);
      if (!request.signal.aborted) {
        if (found) onClose();
        else
          setFailure(
            'Could not reach this turn yet. Try again to continue loading.',
          );
      }
    } catch (error) {
      if (
        !request.signal.aborted &&
        !(error instanceof DOMException && error.name === 'AbortError')
      )
        setFailure("Couldn't load this turn. Try again.");
    } finally {
      if (!request.signal.aborted) setPending(null);
    }
  };
  const list = (
    <>
      {directory.isLoading && (
        <SkeletonList count={4} label="Loading turn directory" />
      )}
      {directory.isError && (
        <ErrorState
          variant="compact"
          title="Turn directory unavailable"
          action={
            <Button
              variant="secondary"
              onClick={() => void directory.refetch()}
            >
              Retry
            </Button>
          }
        />
      )}
      {failure && <ErrorState variant="compact" title={failure} />}
      {pending && <SkeletonList count={1} label="Loading the selected turn" />}
      {indexed ? (
        <ol className="transcript-turn-browser__list">
          {turns.map((turn, index) => (
            <li key={turn.turnId}>
              <Button
                variant="ghost"
                disabled={
                  Boolean(pending) ||
                  (!onLoadTurn && !loadedIds.has(turn.turnId))
                }
                onClick={() => void openTurn(turn.turnId)}
              >
                <span className="transcript-turn-browser__number">
                  {directory.data!.pages[0]!.session.turnCount - index}
                </span>
                <span className="transcript-turn-browser__prompt">
                  {turn.request || 'Turn'}
                </span>
                <span role="img" title={turn.outcome} aria-label={turn.outcome}>
                  {turn.outcome === 'completed' ? (
                    <CheckGlyph />
                  ) : turn.outcome === 'open' ? (
                    <TimeGlyph />
                  ) : (
                    <WarningGlyph />
                  )}
                </span>
              </Button>
            </li>
          ))}
        </ol>
      ) : (
        !directory.isLoading && (
          <ol className="transcript-turn-browser__list">
            {landmarks.map((turn, index) => (
              <li key={turn.rowId}>
                <Button
                  variant="ghost"
                  onClick={() => {
                    onJumpLoaded(index);
                    onClose();
                  }}
                >
                  {turn.prompt}
                </Button>
              </li>
            ))}
          </ol>
        )
      )}
      {indexed && turns.length === 0 && (
        <Empty variant="compact" label="Turns will appear here" />
      )}
      {directory.hasNextPage && (
        <Button
          variant="ghost"
          disabled={directory.isFetchingNextPage || Boolean(pending)}
          onClick={() => void directory.fetchNextPage()}
        >
          Older turns
        </Button>
      )}
    </>
  );
  return (
    <Dialog
      title="Browse turns"
      closeLabel="Close turn browser"
      onClose={onClose}
    >
      <div className="transcript-turn-browser" aria-busy={Boolean(pending)}>
        {work && conversationId ? (
          <TurnWork
            work={work}
            conversationId={conversationId}
            landmarks={landmarks}
            jump={(index, row) => {
              onJumpLoaded(index, row);
              onClose();
            }}
            close={onClose}
          >
            {list}
          </TurnWork>
        ) : (
          list
        )}
      </div>
    </Dialog>
  );
}
