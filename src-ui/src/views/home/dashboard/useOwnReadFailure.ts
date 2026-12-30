import { useRetainedReadFailure } from '../../../components/state/useRetainedReadFailure';
import { useOwnFailure } from '../../../hooks/useOwnFailure';

/**
 * A read's failure once it is its own. While the Station is away the page says
 * so for everything, and the part keeps its room as if it were still loading.
 */
export function useOwnReadFailure(
  ...read: Parameters<typeof useRetainedReadFailure>
) {
  const failure = useRetainedReadFailure(...read);
  return useOwnFailure(failure !== null) ? failure : null;
}
