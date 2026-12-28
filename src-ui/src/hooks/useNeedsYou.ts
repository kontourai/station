import {
  type NeedsYou,
  needsYou,
} from '@kontourai/station-contracts/attention';
import { useMemo } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useScopedAttention } from './useScopedAttention';

/** What needs the person, from the bell's own read (`needsYou`). */
export function useNeedsYou(): NeedsYou {
  const { attention } = useScopedAttention(useHostRequestAuthorityScope());
  return useMemo(() => needsYou(attention), [attention]);
}
