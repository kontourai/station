import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';

const loadActions = () => import('./DeviceAccessProposalActions');

export function DeviceAccessProposalCard({ id }: { id: string }) {
  const connection = useOptionalConversationConnection();
  const scope = connection?.requestScope;
  if (
    !scope?.isCurrent() ||
    connection?.record?.readOnly ||
    connection?.station?.isCurrent() === false
  )
    return (
      <p>Open the chat on this Station to decide the device access request.</p>
    );
  return (
    <LazyBoundary
      key={scope.authorityKey}
      load={loadActions}
      pending={
        <SkeletonBlock label="Loading device access request" count={1} />
      }
      componentProps={{ scope, id }}
    />
  );
}
