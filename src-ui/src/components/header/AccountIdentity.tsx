import { appSignInWait } from '@kontourai/station-contracts/auth';
import { useSyncExternalStore } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { readDisplay, saveDisplay } from '../../lib/account-display';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { getInitials } from '../../utils/layout';
import { ACCOUNT_TITLE } from './utils';

export const ACCOUNT_TITLES = {
  account: ACCOUNT_TITLE,
  usage: 'Usage & insights',
  access: 'Access & permissions',
};

type Identity = {
  name: string;
  avatar: string;
  zone: string;
  picture?: string;
};
function parse(raw: string | null): Identity {
  if (raw)
    try {
      const value = JSON.parse(raw);
      if (
        typeof value.name === 'string' &&
        typeof value.avatar === 'string' &&
        typeof value.zone === 'string'
      ) {
        new Intl.DateTimeFormat(undefined, {
          timeZone: value.zone || undefined,
        });
        if (
          typeof value.picture !== 'string' ||
          !value.picture.startsWith('data:image/jpeg;base64,')
        )
          delete value.picture;
        return value;
      }
    } catch {
      /* A deleted or damaged local preference falls back to the connected identity. */
    }
  return { name: '', avatar: '', zone: '' };
}
export function useAccountIdentity() {
  const { user, provider, status } = useAuth();
  const key = JSON.stringify([
    'station.account.appearance.v1',
    provider,
    user?.alias,
  ]);
  const raw = useSyncExternalStore(deviceSettingsStore.subscribe, () =>
    readDisplay(key),
  );
  const preferences = parse(raw);
  const name = preferences.name || user?.name || user?.alias || 'Station user';
  function save(value: Identity) {
    return saveDisplay(key, value);
  }
  return {
    key,
    preferences,
    user,
    name,
    /** The App that shows the sign-in has not said yet who this is. */
    waiting: appSignInWait({ status, provider }),
    /** An App shows the sign-in here, not Station itself. */
    fromApp: Boolean(provider) && provider !== 'none',
    avatar: preferences.picture ? (
      <img
        alt=""
        src={preferences.picture}
        style={{
          width: '100%',
          height: '100%',
          borderRadius: '50%',
          objectFit: 'cover',
        }}
      />
    ) : (
      preferences.avatar || getInitials(name)
    ),
    save,
  };
}
export default function AccountAvatar() {
  const { avatar } = useAccountIdentity();
  return (
    <>
      <span className="sr-only">Account and settings</span>{' '}
      <span className="app-toolbar__overflow-initials">{avatar}</span>
    </>
  );
}
