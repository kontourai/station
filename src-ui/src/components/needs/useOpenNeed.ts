import { notificationSessionHref } from '@kontourai/station-contracts/notification';
import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { showUnsent } from '../../lib/showUnsent';
import { navigateToAttentionTarget } from '../../utils/attentionOpen';
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import type { Need } from './needs-model';

/** Opens a waiting thing where the person can deal with it. */
export function useOpenNeed(openWork: (item: HomeLaneItem) => void) {
  const { navigate } = useNavigationActions();
  return ({ target, unsentIn }: Need) => {
    // Each press shows the message again, also when its chat is open already.
    if (unsentIn && !('inbox' in target)) showUnsent(unsentIn);
    if ('work' in target) return openWork(target.work);
    if ('inbox' in target) return navigate(INBOX_PATH);
    if ('chat' in target)
      return navigateToAttentionTarget(
        notificationSessionHref({ sessionId: target.chat }),
      );
    if ('automation' in target)
      return navigate(`/automations/${encodeURIComponent(target.automation)}`);
    const { attention } = target;
    if (attention.kind === 'device-pairing')
      navigate('/station/devices', { request: attention.source.requestId });
    // The Inbox shows whole what leads nowhere else.
    else navigateToAttentionTarget(attention.openHref ?? INBOX_PATH);
  };
}
