import { useEngineStationTools } from '@kontourai/station-sdk/engine-setup';
import { type ReactNode, useEffect, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useBackgroundStatusReconciliation } from '../../hooks/useBackgroundStatusReconciliation';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { ConfirmModal } from '../modals/ConfirmModal';
import { PageSection } from '../PageSection';
import { ErrorState, SkeletonBlock } from '../state';

/**
 * Station's Knowledge and Docs servers for an engine's Agent. `section` is a
 * page's titled section (with its help line as the description); the default
 * is the bare field a setup result shows.
 *
 * This adds those two servers and nothing else. The tools for finding,
 * reading and delegating chats are the Agent's own "Station tools" server
 * (#6067), which Station adds by default; this points there.
 */
export function EngineStationTools({
  connectionId,
  variant = 'field',
}: {
  connectionId: string;
  variant?: 'field' | 'section';
}) {
  const scope = useHostRequestAuthorityScope();
  return scope ? (
    <ScopedTools
      key={`${scope.apiBase}:${scope.authorityKey}:${connectionId}`}
      connectionId={connectionId}
      scope={scope}
      variant={variant}
    />
  ) : null;
}
const TOOLS_TITLE = 'Knowledge and docs';
const TOOLS_HELP =
  'Let this agent search your Station knowledge and read Station’s docs.';

function ScopedTools({
  connectionId,
  scope,
  variant,
}: {
  connectionId: string;
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  variant: 'field' | 'section';
}) {
  const { query, enable, repair } = useEngineStationTools(connectionId, scope);
  const [confirmation, setConfirmation] = useState<NonNullable<
    NonNullable<typeof query.data>['recommended']
  > | null>(null);
  const view = query.data;
  useEffect(() => {
    if (enable.error && view?.selected) enable.reset();
    if (repair.error && view && !view.recommended) repair.reset();
  }, [enable, repair, view]);
  const errorReconcile = useBackgroundStatusReconciliation({
    active: Boolean(repair.error || enable.error),
    resetKey: `${scope.apiBase}:${scope.authorityKey}:${connectionId}:${Boolean(repair.error)}:${Boolean(enable.error)}`,
    initialDelayMs: 1_500,
    intervalsMs: [3_000],
    check: async () => {
      const result = await query.refetch();
      const next = result.data;
      if (!next) return 'pending';
      if (enable.error && next.selected) return 'settled';
      if (repair.error && !next.recommended) return 'settled';
      return 'pending';
    },
  });
  const frame = (children: ReactNode) =>
    variant === 'section' ? (
      <PageSection title={TOOLS_TITLE} description={TOOLS_HELP} headingAs="h2">
        <div className="engine-station-tools">{children}</div>
      </PageSection>
    ) : (
      <div className="editor-field">{children}</div>
    );
  if (query.isPending) return <SkeletonBlock />;
  if (query.isError)
    return (
      <ErrorState
        title="Couldn't load Agent tools"
        action={<Button onClick={() => void query.refetch()}>Retry</Button>}
      />
    );
  if (!view) return null;
  return frame(
    <>
      <ConfirmModal
        isOpen={confirmation !== null}
        title="Use recommended engine setup"
        message={`Uses these launch arguments and keeps the connection and Agent:

${confirmation?.command ?? ''} ${confirmation?.args.join(' ') ?? ''}`}
        confirmLabel="Apply setup"
        cancelLabel="Cancel"
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          if (confirmation) repair.mutate(confirmation);
          setConfirmation(null);
        }}
      />
      {view.recommended ? (
        <Button
          pending={repair.isPending}
          onClick={() => {
            if (view.recommended) setConfirmation(view.recommended);
          }}
        >
          Use recommended setup
        </Button>
      ) : null}
      {!view.selected && variant === 'field' ? (
        <>
          <span className="editor-label">{TOOLS_TITLE}</span>
          <p className="editor-help">{TOOLS_HELP}</p>
        </>
      ) : null}
      {view.selected ? (
        <p className="editor-help" role="status">
          Knowledge and docs added for new chats.
        </p>
      ) : view.supported ? (
        <Button pending={enable.isPending} onClick={() => enable.mutate()}>
          Add knowledge and docs
        </Button>
      ) : (
        <p className="editor-help">
          Check the engine connection before adding knowledge and docs.
        </p>
      )}
      <p className="editor-help">
        Tools for chats and delegated tasks are Station tools, on this agent’s
        Tools tab.
      </p>
      {repair.error ? (
        <ErrorState
          title="Couldn't update engine setup"
          description={describeStationFailure(repair.error).body}
          action={
            errorReconcile.exhausted ? (
              <Button onClick={() => void query.refetch()}>Check status</Button>
            ) : undefined
          }
        />
      ) : null}
      {enable.error ? (
        <ErrorState
          title="Couldn't add knowledge and docs"
          description={describeStationFailure(enable.error).body}
          action={
            errorReconcile.exhausted ? (
              <Button onClick={() => void query.refetch()}>Check status</Button>
            ) : undefined
          }
        />
      ) : null}
    </>,
  );
}
