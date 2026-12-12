import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../components/Button';
import { useAccountIdentity } from '../components/header/AccountIdentity';
export function PersonalPreferences() {
  const { preferences, save } = useAccountIdentity();
  const [notice, setNotice] = useState('');
  return (
    <details>
      <summary>Edit appearance on this device</summary>
      <p>
        Only your account menu and account page use these labels. Your shared
        identity stays the same.
      </p>
      <form
        className="account-preferences"
        onChange={() => setNotice('')}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const value = (field: string) => String(data.get(field) ?? '').trim();
          setNotice(
            save({
              name: value('name'),
              avatar: value('avatar'),
              zone: value('zone'),
            })
              ? 'Saved on this device'
              : 'Unable to save on this device',
          );
        }}
      >
        <label>
          Display name{' '}
          <input
            name="name"
            maxLength={48}
            defaultValue={preferences.name}
            placeholder="Use account name"
          />
        </label>
        <label>
          Avatar{' '}
          <input
            name="avatar"
            maxLength={2}
            defaultValue={preferences.avatar}
            placeholder="Initials or emoji"
          />
        </label>
        <label htmlFor="account-zone">
          Time zone for usage refresh times{' '}
          <Select id="account-zone" name="zone" defaultValue={preferences.zone}>
            <option value="">Device time zone</option>
            {['UTC', ...Intl.supportedValuesOf('timeZone')].map((zone) => (
              <option key={zone}>{zone}</option>
            ))}
          </Select>
        </label>
        <Button type="submit">Save appearance</Button>
        <span role="status">{notice}</span>
      </form>
    </details>
  );
}
