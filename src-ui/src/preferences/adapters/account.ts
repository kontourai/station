import type { AccountPreferencesPatch } from '@kontourai/station-contracts/account-preferences';
import type { InterruptionChoice } from '@kontourai/station-contracts/interruptions';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';

export function useAccountPreferenceWrite() {
  const account = useAccountPreferences();
  const confirmation = useConfirmedWrite({
    write: (patch: AccountPreferencesPatch) =>
      new Promise<void>((resolve, reject) => {
        account.save(patch, false, (saved) => {
          if (saved) resolve();
          else reject(new Error('Account preference write was not confirmed.'));
        });
      }),
  });

  return { status: account.status, confirmation };
}

export function interruptionMemberPatch(
  kind: string,
  value: InterruptionChoice | null,
): AccountPreferencesPatch {
  return { interruptions: { [kind]: value } };
}
