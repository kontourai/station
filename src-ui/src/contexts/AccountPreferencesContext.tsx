import type {
  AccountPreferencesPatch,
  AccountPreferencesView,
} from '@kontourai/station-contracts/account-preferences';
import { createContext, useContext } from 'react';
import type { useHostRequestAuthorityScope } from './ApiBaseContext';

interface PreferenceState {
  status: 'loading' | 'account' | 'device' | 'error';
  saving: boolean;
  savingNonPickerPreferences?: boolean;
  retrying: boolean;
  waitingForConnection: boolean;
  /**
   * The answer to a write got lost and Station is finding out how it ended.
   * `station-away`: the Station does not answer at the moment.
   */
  slow?: 'looking' | 'station-away';
  error: boolean;
  conflict: boolean;
  /**
   * This Station refused a pin operation as one it does not know (an older
   * Station that parses its preferences strictly). Remembered for the session,
   * so Pin says so instead of failing on every press.
   */
  pinsRefused?: boolean;
  data?: AccountPreferencesView;
  /**
   * `onResult` is told once how the write ended, so a caller that says
   * something about it (an announcement) says it only when it is true. It is told `false` for a write that was refused, failed, or never
   * started.
   * `overtaken`: another device chose something else, which stays.
   * A caller that shows a failure itself, where the choice was made, returns
   * `'shown'`; otherwise a toast says it. For a write nobody asked for it
   * returns `'unasked'`, and nothing is said.
   */
  save: (
    patch: AccountPreferencesPatch,
    onlyMissing?: boolean,
    onResult?: (saved: boolean, overtaken?: boolean) => unknown,
  ) => void;
  retry: () => void;
  /**
   * Resolves `true` once every preference write in flight has settled (at once
   * when none is), and `false` if they have not settled within `waitMs`. A
   * caller that starts something from the saved preferences waits on this
   * instead of refusing while a save is still going.
   */
  whenSaved?: (waitMs?: number) => Promise<boolean>;
  requestScope?: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}
export const AccountPreferencesContext = createContext<PreferenceState>({
  status: 'device',
  saving: false,
  retrying: false,
  waitingForConnection: false,
  error: false,
  conflict: false,
  save: () => {},
  retry: () => {},
});

export function useAccountPreferences(): PreferenceState {
  return useContext(AccountPreferencesContext);
}
