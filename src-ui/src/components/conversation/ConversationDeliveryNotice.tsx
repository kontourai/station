import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import type { ConversationDeliveryNotice as Notice } from '../../utils/messageDeliveryState';
import { LazyProviderAmbiguityRecovery } from '../LazyProviderAmbiguityRecovery';
import './ConversationDeliveryNotice.css';

export function ConversationDeliveryNotice({
  notice,
  environmentId,
}: {
  notice: Notice;
  environmentId?: string;
}) {
  const providerRefusal = notice.code === MODEL_PROVIDER_AMBIGUOUS_CODE;
  return (
    <div className="message-delivery-notice">
      <p>
        {notice.description}
        {providerRefusal && (
          <>
            {' '}
            <LazyProviderAmbiguityRecovery target={{ environmentId }} />
          </>
        )}
      </p>
      {notice.diagnostic && (
        <details>
          <summary>Details</summary>
          <pre>{notice.diagnostic}</pre>
        </details>
      )}
    </div>
  );
}
