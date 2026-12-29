import { fetchAttention } from '@kontourai/station-sdk';
import { StationRequestAuthorityError } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { describeStationFailure } from '../../utils/stationFailure';
import { ExactRequestInline } from '../attention/ExactRequestInline';

/** The inbox row can address only an exact approval for its own execution. */
export default function InboxRowApproval({
  threadId,
  resting,
}: {
  threadId: string;
  /** Chats are being chosen: the request stays in sight and takes no press. */
  resting?: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  const attention = useQuery({
    queryKey: [
      'inbox-approval-references',
      scope?.apiBase,
      scope?.authorityKey,
    ],
    queryFn: ({ signal }) => {
      if (!scope?.isCurrent()) throw new StationRequestAuthorityError();
      return fetchAttention(scope.apiBase, { requestScope: scope, signal });
    },
    enabled: scope?.isCurrent() === true,
    refetchInterval: 10_000,
  });
  // A read that only got no answer keeps the request it had.
  const lost =
    attention.isError &&
    describeStationFailure(attention.error).delivery === 'refused';
  if (!scope?.isCurrent() || lost) return null;
  const approvals = attention.data?.items.filter(
    (item) =>
      item.kind === 'approval' && item.requestReference?.threadId === threadId,
  );
  const approval = approvals?.length === 1 ? approvals[0] : undefined;
  if (approval?.kind !== 'approval' || !approval.requestReference) return null;
  // It waits for somebody else: the row says so, and offers nothing to press.
  if (approval.viewerCanAct === false) return null;
  return (
    // #5869: the row's decision carries the held chat's marker.
    <ExactRequestInline
      reference={approval.requestReference}
      conversationRow
      resting={resting}
    />
  );
}
