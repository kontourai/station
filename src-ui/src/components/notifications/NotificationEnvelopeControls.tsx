import type { NotificationEnvelopeV1 } from '@kontourai/station-contracts/notification';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AttentionInboxController } from '../../hooks/useAttentionInbox';
import {
  createNotificationPreferencesClient,
  type NotificationMuteTarget,
} from '../../lib/notification-preferences-client';
import type { AnchoredMenuAction } from '../AnchoredMenuActions';
import { OutcomeChip } from '../WriteOutcome';

interface MuteResult {
  chip: string;
  hover?: string;
  failed?: boolean;
}

/** What became of a mute, on the row it was asked from. */
export function MuteOutcome({ outcome }: { outcome: MuteResult | undefined }) {
  return outcome ? (
    <OutcomeChip
      tone={outcome.failed ? 'negative' : 'positive'}
      chip={outcome.chip}
      hover={outcome.hover}
    />
  ) : null;
}

export function useNotificationMuteActions(
  envelope: NotificationEnvelopeV1 | undefined,
  authority: NonNullable<AttentionInboxController['authority']>,
): { items: AnchoredMenuAction[]; outcome: MuteResult | undefined } {
  const source =
    envelope?.source.kind === 'agent' ? envelope.source : undefined;
  const { apiBase, authorityKey } = authority;
  const queryClient = useQueryClient();
  const client = createNotificationPreferencesClient({
    apiBase,
    requestScope: authority,
  });
  const preferences = useQuery({
    queryKey: [
      'notification-preferences',
      apiBase,
      authorityKey,
      'mute-availability',
    ],
    queryFn: () => client.read(),
    enabled: !!source && authority.isCurrent(),
    staleTime: 60_000,
  });
  const mute = useMutation({
    mutationFn: (target: NotificationMuteTarget) =>
      authority.isCurrent()
        ? client.mute(target)
        : Promise.resolve('unavailable' as const),
    // Refresh both the availability probe and the SDK preferences used by alerts.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['notification-preferences'] }),
  });
  if (
    !source ||
    !authority.isCurrent() ||
    preferences.isError ||
    preferences.data !== 'ok'
  )
    return { items: [], outcome: undefined };
  const item = (
    label: string,
    target: NotificationMuteTarget,
  ): AnchoredMenuAction => ({
    id: `mute-${target.kind}`,
    label,
    disabled: mute.isPending,
    onSelect: () => mute.mutate(target),
  });
  return {
    items: [
      ...(source.agent
        ? [item('Mute this agent', { kind: 'agent', agent: source.agent })]
        : []),
      ...(source.projectId
        ? [
            item('Mute agent notifications from this project', {
              kind: 'project',
              projectId: source.projectId,
            }),
          ]
        : []),
    ],
    outcome:
      mute.data === 'muted'
        ? {
            chip: 'Muted',
            ...(mute.variables?.kind === 'project' && {
              hover: 'Agent notifications from this project are muted.',
            }),
          }
        : mute.data
          ? { chip: 'Could not mute', failed: true }
          : undefined,
  };
}
