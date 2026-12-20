import type { WorkspacePaneInstance } from '@kontourai/station-contracts/workspace-pane';
import { PublishedHtmlReply } from '../components/chat/PublishedHtmlReply';
import { RecordedMcpAppPreview } from '../components/chat/TranscriptMCPApp';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { readVisualReplyPlacement } from './visual-reply-pane';

export function VisualReplyPane({
  instance,
}: {
  instance: WorkspacePaneInstance;
}) {
  const authority = useHostRequestAuthorityScope();
  const placement = readVisualReplyPlacement(instance.instanceId);
  if (
    !placement ||
    authority?.authorityKey !== placement.authorityKey ||
    !authority.isCurrent()
  )
    return (
      <p role="status">Open the visual reply again in its conversation.</p>
    );
  return placement.mcpAppPreview ? (
    <RecordedMcpAppPreview source={placement.mcpAppPreview} mode="beside" />
  ) : (
    <PublishedHtmlReply reference={placement.reference} mode="beside" />
  );
}
