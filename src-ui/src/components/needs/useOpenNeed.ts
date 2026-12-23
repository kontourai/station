import { useNavigationActions } from '../../contexts/NavigationContext';
import { navigateToAttentionTarget } from '../../utils/attentionOpen';
import type { HomeLaneItem } from '../../views/home/home-lane-model';
import type { Need } from './needs-model';

/** Opens a waiting thing where the person can deal with it. */
export function useOpenNeed(openWork: (item: HomeLaneItem) => void) {
  const { navigate } = useNavigationActions();
  return ({ target }: Need) => {
    if ('work' in target) return openWork(target.work);
    // The row unfolds it (`NeedGroup`).
    if ('group' in target) return;
    if ('automation' in target)
      return navigate(`/automations/${encodeURIComponent(target.automation)}`);
    const { attention } = target;
    if (attention.kind === 'device-pairing')
      navigate('/station/devices', { request: attention.source.requestId });
    else if (attention.openHref) navigateToAttentionTarget(attention.openHref);
  };
}
