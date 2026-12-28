import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import { OWNER_ANSWERS_FIRST_CODE } from '@kontourai/station-contracts/orchestration';
import { useOwnerQuestionAction } from '../../hooks/useOwnerQuestionAction';
import type { ConversationDeliveryNotice as Notice } from '../../utils/messageDeliveryState';
import { Button } from '../Button';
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
  const question = useOwnerQuestionAction();
  return (
    <div className="message-delivery-notice">
      <p>
        {notice.description}
        {providerRefusal && (
          <>
            {' '}
            <ProviderAmbiguityRecovery target={{ environmentId }} />
          </>
        )}
      </p>
      {notice.code === OWNER_ANSWERS_FIRST_CODE && question && (
        <Button onClick={question.onClick}>{question.label}</Button>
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
