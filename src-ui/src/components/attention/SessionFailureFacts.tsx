import type { SessionFailedAttentionItem } from '@kontourai/station-contracts/attention';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { sessionFailureFacts } from '../../utils/sessionFailureFacts';

export function SessionFailureFacts({
  item,
  className,
}: {
  item: SessionFailedAttentionItem;
  className: string;
}) {
  const now = useCoarseNow(undefined, { enabled: !!item.failure?.retryAfter });
  return sessionFailureFacts(item, now).map((fact) => (
    <div key={fact} className={className} data-testid="attention-failure-fact">
      {fact}
    </div>
  ));
}
