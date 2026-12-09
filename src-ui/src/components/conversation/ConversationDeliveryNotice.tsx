import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import type { ConversationDeliveryNotice as Notice } from '../../utils/messageDeliveryState';
import { ProviderAmbiguityRecovery } from '../ProviderAmbiguityRecovery';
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
    <div
      className={
        providerRefusal
          ? 'message-delivery-notice message-delivery-notice--provider-refusal'
          : 'message-delivery-notice'
      }
    >
      <p>{notice.description}</p>
      {providerRefusal && (
        <ProviderAmbiguityRecovery environmentId={environmentId} />
      )}
      {notice.diagnostic && (
        <details>
          <summary>Details</summary>
          <pre>{notice.diagnostic}</pre>
        </details>
      )}
    </div>
  );
}
