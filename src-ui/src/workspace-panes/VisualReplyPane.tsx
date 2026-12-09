import type { WorkspacePaneInstance } from '@kontourai/station-contracts/workspace-pane';
import { PublishedHtmlReply } from '../components/chat/PublishedHtmlReply';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { readVisualReplyPlacement } from './visual-reply-pane';

export function VisualReplyPane({
  instance,
}: {
  instance: WorkspacePaneInstance;
}) {
  const authority = useHostRequestAuthorityScope();
  const placement = readVisualReplyPlacement(instance.instanceId);
  return placement &&
    authority?.authorityKey === placement.authorityKey &&
    authority.isCurrent() ? (
    <PublishedHtmlReply reference={placement.reference} mode="beside" />
  ) : (
    <p role="status">Open the visual reply again in its conversation.</p>
  );
}
