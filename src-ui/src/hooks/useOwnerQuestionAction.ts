import { INBOX_PATH } from '@kontourai/station-contracts/surface-deep-link';
import { useNavigationOptional } from '../contexts/NavigationContext';

/**
 * The one way from a message that waits for the owner's answer, or was refused
 * without it, to the question. Offered only where the page can navigate.
 */
export function useOwnerQuestionAction() {
  const navigation = useNavigationOptional();
  return navigation
    ? {
        label: 'See the question',
        onClick: () => navigation.navigate(INBOX_PATH),
      }
    : undefined;
}
