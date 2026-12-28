import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import {
  type LoginOwnerAttentionItem,
  StationStepUpRequiredError,
  useAnswerLoginOwnerMutation,
  useQueryClient,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useRecordInboxDecision } from '../../hooks/useRecordInboxDecision';
import { useDeviceReview } from './device-admin';
import { stationSectionPath } from './station-sections';
import '../../components/InlineLink.css';

export function LoginOwnerDestination({ onOpen }: { onOpen?: () => void }) {
  const { navigate } = useNavigationActions();
  return (
    <>
      You can change this in{' '}
      <button
        type="button"
        className="inline-link"
        onClick={() => {
          onOpen?.();
          navigate(stationSectionPath('devices'), {
            section: 'tailscale-sign-ins',
          });
        }}
      >
        Manage Station › Devices with access
      </button>
      .
    </>
  );
}

export function useLoginAnswer(item: LoginOwnerAttentionItem) {
  const recordDecision = useRecordInboxDecision();
  const scope = useHostRequestAuthorityScope();
  const queryClient = useQueryClient();
  const mutation = useAnswerLoginOwnerMutation(scope?.apiBase);
  const { review, confirmWithPasskey } = useDeviceReview();
  const [failed, setFailed] = useState(false);
  const { login } = item.source;
  async function answer(isMine: boolean) {
    setFailed(false);
    const record = recordDecision(
      requestInstanceKey(item),
      isMine ? `${login} is you.` : `${login} is somebody else.`,
      item,
    );
    try {
      await mutation.mutateAsync({ login, isMine }).catch(async (error) => {
        if (!(error instanceof StationStepUpRequiredError) || !scope)
          throw error;
        await confirmWithPasskey(scope, error.transaction);
        void queryClient.invalidateQueries();
      });
      record();
    } catch {
      setFailed(true);
      void queryClient.invalidateQueries({ queryKey: ['attention'] });
    }
  }
  return {
    busy: mutation.isPending || review !== null,
    failed,
    review,
    answer,
  };
}
