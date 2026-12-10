import {
  type BoardReference,
  isMcpAppPreviewReference,
  type McpAppPreviewReference,
} from '@kontourai/station-contracts/board';
import { HTML_REPLY_CHOICES_PREVIEW_ID } from '@kontourai/station-contracts/html-reply';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import {
  getRecordedMcpAppPreview,
  pinBoardWidget,
} from '@kontourai/station-sdk/client';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import {
  describeOpenInRegionRefusal,
  openInRegion,
} from '../../contexts/useOpenInRegion';
import { useDockFoldsToOneRegion } from '../../hooks/useIsMobile';
import {
  forgetVisualReplyPlacement,
  mcpAppPreviewPaneId,
  readVisualReplyPlacement,
  rememberVisualReplyPlacement,
  visualReplyPaneInstance,
} from '../../workspace-panes/visual-reply-pane';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { MCPToolUIFrame } from '../mcp-ui/MCPToolUIFrame';
import { ErrorState, SkeletonBlock } from '../state';

/** Historical tool output is display data, never permission to invoke it again. */
export default function TranscriptMCPApp({
  toolRef,
  toolCallId,
  args,
  result,
  source,
}: {
  toolRef: string;
  toolCallId: string;
  args: unknown;
  result: unknown;
  source?: McpAppPreviewReference;
}) {
  const authority = useHostRequestAuthorityScope();
  return (
    <RecordedAppFrame
      toolRef={toolRef}
      identity={`transcript:${toolCallId}`}
      args={args}
      result={result}
      actions={
        authority &&
        isMcpAppPreviewReference(source) && (
          <McpAppPreviewActions
            key={JSON.stringify([
              authority.authorityKey,
              source.sessionId,
              source.eventId,
            ])}
            source={source}
            toolRef={toolRef}
            authority={authority}
          />
        )
      }
    />
  );
}

function RecordedAppFrame({
  toolRef,
  identity,
  args,
  result,
  resourceUri,
  actions,
}: {
  toolRef: string;
  identity: string;
  args: unknown;
  result: unknown;
  resourceUri?: string;
  actions?: ReactNode;
}) {
  const parsed = CallToolResultSchema.safeParse(result);
  if (!parsed.success)
    return resourceUri ? (
      <p role="status">This MCP App preview is unavailable.</p>
    ) : null;
  return (
    <MCPToolUIFrame
      component={{
        kind: 'mcp-tool-ui',
        ref: toolRef,
        approvalPolicy: 'read-only',
        initialArguments:
          args && typeof args === 'object' && !Array.isArray(args)
            ? (args as Record<string, unknown>)
            : {},
      }}
      resolutionIdentity={identity}
      transcriptResult={{ result: parsed.data, resourceUri }}
      transcriptActions={actions}
    />
  );
}

type HostAuthority = NonNullable<
  ReturnType<typeof useHostRequestAuthorityScope>
>;

function useRecordedApp(
  source: McpAppPreviewReference,
  apiBase: string,
  authority: HostAuthority | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [
      'mcp-app-preview',
      apiBase,
      authority?.authorityKey,
      source.sessionId,
      source.eventId,
    ],
    enabled,
    queryFn: async ({ signal }) => {
      if (!authority?.isCurrent()) throw new Error('Session access changed.');
      const data = await getRecordedMcpAppPreview(apiBase, source, {
        signal,
        requestScope: authority,
      });
      if (
        data?.reference?.sessionId !== source.sessionId ||
        data.reference.eventId !== source.eventId
      )
        throw new Error('The MCP App preview is unavailable.');
      return data;
    },
    retry: false,
    gcTime: 0,
  });
}

export function RecordedMcpAppPreview({
  source,
  mode,
}: {
  source: McpAppPreviewReference;
  mode: 'board' | 'beside';
}) {
  const { apiBase } = useApiBase();
  const authority = useHostRequestAuthorityScope();
  const current = authority?.isCurrent() === true;
  const recorded = useRecordedApp(source, apiBase, authority, current);
  if (!current || recorded.isError)
    return (
      <ErrorState
        title="MCP App preview unavailable"
        variant="compact"
        action={
          current && (
            <Button
              type="button"
              size="sm"
              onClick={() => void recorded.refetch()}
            >
              Retry
            </Button>
          )
        }
      />
    );
  if (!recorded.data) return <SkeletonBlock label="Loading MCP App preview" />;
  if (mode === 'beside' && !recorded.data.actions)
    return <p role="status">MCP App preview actions are unavailable.</p>;
  return (
    <RecordedAppFrame
      toolRef={recorded.data.toolRef}
      identity={JSON.stringify([
        'recorded-app',
        authority.authorityKey,
        source.sessionId,
        source.eventId,
        recorded.data.resourceUri,
      ])}
      args={recorded.data.args}
      result={recorded.data.result}
      resourceUri={recorded.data.resourceUri}
    />
  );
}

function McpAppPreviewActions({
  source,
  toolRef,
  authority,
}: {
  source: McpAppPreviewReference;
  toolRef: string;
  authority: HostAuthority;
}) {
  const { apiBase } = useApiBase();
  const target = useOptionalConversationConnection();
  const regions = useRegionModelOptional();
  const folded = useDockFoldsToOneRegion();
  const queries = useQueryClient();
  const [notice, setNotice] = useState('');
  const sameHost =
    !target ||
    (target.apiBase === apiBase &&
      (!target.station || target.station.routeKind === 'host') &&
      (!target.requestScope ||
        target.requestScope.authorityKey === authority.authorityKey));
  const current = () =>
    authority.isCurrent() && target?.station?.isCurrent() !== false;
  const previews = useFeaturePreviewsQuery(
    apiBase,
    { enabled: sameHost && current() },
    authority,
  );
  const enabled =
    sameHost &&
    current() &&
    !previews.isError &&
    previews.data?.some(
      ({ id, enabled }) => id === HTML_REPLY_CHOICES_PREVIEW_ID && enabled,
    ) === true;
  const recorded = useRecordedApp(source, apiBase, authority, enabled);
  const pin = useMutation({
    mutationFn: (board: BoardReference) => {
      if (!current()) throw new Error('Session access changed.');
      return pinBoardWidget(
        apiBase,
        { reference: board, mcpAppPreview: source },
        { requestScope: authority },
      );
    },
    onSuccess: (_board, board) =>
      queries.invalidateQueries({
        queryKey:
          board.kind === 'task'
            ? ['board', 'task', board.projectId, board.id]
            : ['board', 'session', board.id],
      }),
  });
  const { data } = recorded;
  if (!enabled) return null;
  if (recorded.isError || !data?.actions || data.toolRef !== toolRef)
    return notice ? <span role="status">{notice}</span> : null;
  const canOpen =
    regions && !folded && regions.regions.right.occupant !== 'chat';
  const open = async () => {
    if (!canOpen || !current()) return;
    const live = await recorded.refetch();
    if (!current()) return;
    if (live.isError || !live.data?.actions || live.data.toolRef !== toolRef) {
      setNotice('This MCP App preview is unavailable.');
      return;
    }
    const id = mcpAppPreviewPaneId(source, authority.authorityKey);
    const instance = visualReplyPaneInstance(id);
    if (!instance) return;
    const previous = readVisualReplyPlacement(id);
    rememberVisualReplyPlacement(id, {
      mcpAppPreview: source,
      authorityKey: authority.authorityKey,
    });
    const outcome = openInRegion(regions, instance, {
      region: 'right',
      focusExisting: true,
    });
    if (!outcome.ok) {
      if (previous) rememberVisualReplyPlacement(id, previous);
      else forgetVisualReplyPlacement(id);
    }
    setNotice(outcome.ok ? '' : describeOpenInRegionRefusal(outcome.reason));
  };
  const board = data.actions.board;
  return (
    <>
      <ActionRow
        className="mcp-tool-ui-frame__actions"
        label="Visual reply actions"
        overflowLabel="More visual reply actions"
        primary={
          canOpen && (
            <Button type="button" size="sm" onClick={() => void open()}>
              Open beside
            </Button>
          )
        }
        secondary={
          board && (
            <Button
              type="button"
              size="sm"
              disabled={pin.isPending || pin.isSuccess}
              onClick={() => pin.mutate(board)}
            >
              {pin.isSuccess ? 'Pinned to Board' : 'Pin to Board'}
            </Button>
          )
        }
        primaryFirst
      />
      {notice && <span role="status">{notice}</span>}
      {pin.isError && (
        <span role="status">Couldn’t pin this MCP App preview. Try again.</span>
      )}
    </>
  );
}
