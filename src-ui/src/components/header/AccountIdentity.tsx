import { useSyncExternalStore } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { getInitials } from '../../utils/layout';

type Identity = { name: string; avatar: string; zone: string };
const updated = 'station-account-appearance';
function subscribe(changed: () => void) {
  window.addEventListener(updated, changed);
  window.addEventListener('storage', changed);
  return () => {
    window.removeEventListener(updated, changed);
    window.removeEventListener('storage', changed);
  };
}
function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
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
        return value;
      }
    } catch {
      /* A deleted or damaged local preference falls back to the connected identity. */
    }
  return { name: '', avatar: '', zone: '' };
}
export function useAccountIdentity() {
  const { user, provider } = useAuth();
  const key = JSON.stringify([
    'station.account.appearance.v1',
    provider,
    user?.alias,
  ]);
  const raw = useSyncExternalStore(subscribe, () => read(key));
  const preferences = parse(raw);
  const name = preferences.name || user?.name || user?.alias || 'Station user';
  function save(value: Identity) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      window.dispatchEvent(new Event(updated));
      return true;
    } catch {
      return false;
    }
  }
  return {
    key,
    preferences,
    user,
    name,
    avatar: preferences.avatar || getInitials(name),
    save,
  };
}
export function AccountAvatar() {
  const { avatar } = useAccountIdentity();
  return <span className="app-toolbar__overflow-initials">{avatar}</span>;
}
