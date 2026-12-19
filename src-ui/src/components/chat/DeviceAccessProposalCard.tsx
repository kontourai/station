import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import { DEVICE_ACCESS_TITLE } from './device-access-proposal-result';
import { ProposalCard } from './ProposalCard';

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
      <ProposalCard title={DEVICE_ACCESS_TITLE}>
        <p>
          Open the chat on this Station to decide the device access request.
        </p>
      </ProposalCard>
    );
  return (
    <LazyBoundary
      key={scope.authorityKey}
      load={loadActions}
      pending={
        <ProposalCard title={DEVICE_ACCESS_TITLE}>
          <SkeletonBlock label="Loading device access request" count={1} />
        </ProposalCard>
      }
      componentProps={{ scope, id }}
    />
  );
}
