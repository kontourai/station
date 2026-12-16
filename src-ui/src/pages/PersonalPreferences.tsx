import { Input, Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../components/Button';
import { useAccountIdentity } from '../components/header/AccountIdentity';
export function PersonalPreferences() {
  const { preferences, save } = useAccountIdentity();
  const [notice, setNotice] = useState('');
  return (
    <details>
      <summary>Edit profile on this device</summary>
      <p>Your shared name and avatar stay the same.</p>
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
        <label htmlFor="account-name">
          Display name{' '}
          <Input
            id="account-name"
            name="name"
            maxLength={48}
            defaultValue={preferences.name}
            placeholder="Use account name"
          />
        </label>
        <label htmlFor="account-avatar">
          Avatar{' '}
          <Input
            id="account-avatar"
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
        <Button variant="primary" type="submit">
          Save profile
        </Button>
        {notice && <span role="status">{notice}</span>}
      </form>
    </details>
  );
}
