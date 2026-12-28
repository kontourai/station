import { useMemo } from 'react';
import {
  type NeedsYouOnThisDevice,
  needsYouOnThisDevice,
} from '../components/notifications/needs-you-here';
import { useUnsentHere } from '../components/notifications/unsent-here';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useScopedAttention } from './useScopedAttention';

/** What needs the person, as the bell on this device says it. */
export function useNeedsYou(): NeedsYouOnThisDevice {
  const { attention } = useScopedAttention(useHostRequestAuthorityScope());
  const unsent = useUnsentHere();
  return useMemo(
    () => needsYouOnThisDevice(attention, unsent),
    [attention, unsent],
  );
}
