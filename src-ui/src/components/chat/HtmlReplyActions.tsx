import type { BoardReference } from '@kontourai/station-contracts/board';
import type {
  HtmlReplyActionTargets,
  HtmlReplyReference,
} from '@kontourai/station-contracts/html-reply';
import {
  createTaskOutputClient,
  pinBoardWidget,
} from '@kontourai/station-sdk/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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
  readVisualReplyPlacement,
  rememberVisualReplyPlacement,
  visualReplyPaneInstance,
} from '../../workspace-panes/visual-reply-pane';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';

export function HtmlReplyActions({
  onReference,
  reference,
  targets,
  apiBase,
  authority,
}: {
  onReference?: () => void;
  reference: HtmlReplyReference;
  targets?: HtmlReplyActionTargets;
  apiBase: string;
  authority: ReturnType<typeof useHostRequestAuthorityScope>;
}) {
  const host = useApiBase();
  const hostAuthority = useHostRequestAuthorityScope();
  const station = useOptionalConversationConnection()?.station;
  const regions = useRegionModelOptional();
  const singleRegion = useDockFoldsToOneRegion();
  const [openNotice, setOpenNotice] = useState('');
  const queries = useQueryClient();
  const canOpen =
    regions &&
    !singleRegion &&
    regions.regions.right.occupant !== 'chat' &&
    apiBase === host.apiBase &&
    authority &&
    authority.authorityKey === hostAuthority?.authorityKey;
  const current = () =>
    authority?.isCurrent() !== false && station?.isCurrent() !== false;
  const pin = useMutation({
    mutationFn: (board: BoardReference) => {
      if (!current()) throw new Error('Conversation access changed.');
      return pinBoardWidget(
        apiBase,
        { reference: board, htmlReply: reference },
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
  const keep = useMutation({
    mutationFn: (taskId: string) => {
      if (!current()) throw new Error('Conversation access changed.');
      return createTaskOutputClient(
        apiBase,
        taskId,
        { htmlReply: reference },
        { requestScope: authority },
      );
    },
    onSuccess: (_output, taskId) =>
      queries.invalidateQueries({ queryKey: ['task-outputs', taskId] }),
  });
  const open = () => {
    if (!regions || !canOpen || !current()) return;
    const id = `visual-reply:${reference.pageId.toLowerCase()}`;
    const instance = visualReplyPaneInstance(id);
    if (!instance) return;
    const previous = readVisualReplyPlacement(id);
    rememberVisualReplyPlacement(id, {
      reference,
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
    setOpenNotice(
      outcome.ok ? '' : describeOpenInRegionRefusal(outcome.reason),
    );
  };
  const board = targets?.board;
  const taskId = targets?.taskId;
  const openButton = canOpen && (
    <Button type="button" size="sm" onClick={open}>
      Open beside
    </Button>
  );
  const pinButton = board && (
    <Button
      type="button"
      size="sm"
      disabled={pin.isPending || pin.isSuccess}
      onClick={() => pin.mutate(board)}
    >
      {pin.isSuccess ? 'Pinned to Board' : 'Pin to Board'}
    </Button>
  );
  const keepButton = taskId && (
    <Button
      type="button"
      size="sm"
      disabled={keep.isPending || keep.isSuccess}
      onClick={() => keep.mutate(taskId)}
    >
      {keep.isSuccess ? 'Kept in Task' : 'Keep in Task'}
    </Button>
  );
  return (
    <>
      <ActionRow
        className="html-reply__actions"
        label="Visual reply actions"
        overflowLabel="More visual reply actions"
        primary={openButton || pinButton || keepButton}
        secondary={
          openButton && pinButton
            ? pinButton
            : (openButton || pinButton) && keepButton
        }
        overflow={[
          ...(canOpen && board && taskId
            ? [
                {
                  key: 'keep',
                  label: keep.isSuccess ? 'Kept in Task' : 'Keep in Task',
                  onSelect: () => keep.mutate(taskId),
                  disabled: keep.isPending || keep.isSuccess,
                },
              ]
            : []),
          ...(onReference
            ? [
                {
                  key: 'page-reference',
                  label: 'Add page to draft',
                  onSelect: onReference,
                },
              ]
            : []),
        ]}
        primaryFirst
      />
      {openNotice && <span role="status">{openNotice}</span>}
      {pin.isError && (
        <span role="status">Couldn’t pin this visual reply. Try again.</span>
      )}
      {keep.isError && (
        <span role="status">Couldn’t keep this visual reply. Try again.</span>
      )}
    </>
  );
}
