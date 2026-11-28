import type { UserProfileSettings } from '@kontourai/station-contracts/user-profile';
import {
  buildUserProfileContextBlock,
  USER_PROFILE_COMFORT_LABELS,
  USER_PROFILE_COMFORT_LEVELS,
  USER_PROFILE_ENGINE_REACH_NOTE,
  USER_PROFILE_ROLE_LABELS,
  USER_PROFILE_ROLES,
  type UserProfileComfort,
  type UserProfileRole,
} from '@kontourai/station-contracts/user-profile';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { useConfig, useConfigActions } from '../../contexts/ConfigContext';
import { describeStationFailure } from '../../utils/stationFailure';
import './AboutYouSettings.css';
import { SettingsScopeBadge } from './SettingsScopeBadge';
import { settingsRow } from './settings-catalog';

/**
 * About you: two optional questions whose answers Station adds to the context
 * of chats that run on its own engine. The answer is stored on this Station
 * (`AppConfig.userProfile`), so the section says so, and it saves as you
 * change it: each choice is written at once and the row shows "Saved". A radio
 * choice cannot be unpicked, so "Clear answers" writes an empty profile, which
 * adds nothing to chats.
 *
 * The honesty rules hold where they always did: nothing is preselected, an
 * unanswered question writes nothing into the context, the preview is the exact
 * block the server injects, and the reach (Station's own engine only) is stated.
 */
export function AboutYouSettings() {
  const config = useConfig();
  const { updateConfig } = useConfigActions();
  const initial = config?.userProfile;
  const [role, setRole] = useState<UserProfileRole | undefined>(initial?.role);
  const [comfort, setComfort] = useState<UserProfileComfort | undefined>(
    initial?.comfort,
  );
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>(
    'idle',
  );
  const [error, setError] = useState<string | null>(null);
  const row = settingsRow('about-you');
  const preview = buildUserProfileContextBlock({ role, comfort });

  const save = async (next: UserProfileSettings) => {
    setState('saving');
    setError(null);
    try {
      await updateConfig({ userProfile: next });
      setState('saved');
    } catch (failure) {
      setState('error');
      setError(
        `Station could not save your answers: ${describeStationFailure(failure).body}`,
      );
    }
  };
  const choose = (
    nextRole: UserProfileRole | undefined,
    nextComfort: UserProfileComfort | undefined,
  ) => {
    setRole(nextRole);
    setComfort(nextComfort);
    void save({
      ...(nextRole ? { role: nextRole } : {}),
      ...(nextComfort ? { comfort: nextComfort } : {}),
    });
  };

  return (
    <fieldset
      className="about-you"
      id={row.id}
      data-catalog-id={row['data-catalog-id']}
    >
      <legend className="about-you__title">
        {row.title}
        <SettingsScopeBadge scope="station" />
      </legend>
      <p className="about-you__lede">
        Optional. Applies to every chat on Station’s own engine on this Station.
      </p>
      <div
        className="about-you__group"
        role="radiogroup"
        aria-label="What do you do?"
      >
        <p className="about-you__legend">What do you do?</p>
        <div className="about-you__options">
          {USER_PROFILE_ROLES.map((value) => (
            <label className="about-you__option" key={value}>
              <input
                type="radio"
                name="about-you-role"
                value={value}
                checked={role === value}
                onChange={() => choose(value, comfort)}
              />
              <span>{USER_PROFILE_ROLE_LABELS[value]}</span>
            </label>
          ))}
        </div>
      </div>
      <div
        className="about-you__group"
        role="radiogroup"
        aria-label="How much technical detail do you want back?"
      >
        <p className="about-you__legend">
          How much technical detail do you want back?
        </p>
        <div className="about-you__options">
          {USER_PROFILE_COMFORT_LEVELS.map((value) => (
            <label className="about-you__option" key={value}>
              <input
                type="radio"
                name="about-you-comfort"
                value={value}
                checked={comfort === value}
                onChange={() => choose(role, value)}
              />
              <span>{USER_PROFILE_COMFORT_LABELS[value]}</span>
            </label>
          ))}
        </div>
      </div>
      {preview ? (
        <div className="about-you__preview">
          <p className="about-you__preview-label">
            Exactly what Station will add:
          </p>
          <pre
            className="about-you__preview-block"
            data-testid="about-you-preview"
          >
            {preview}
          </pre>
        </div>
      ) : (
        <p
          className="about-you__preview-empty"
          data-testid="about-you-preview-empty"
        >
          Nothing selected, so Station adds nothing to your chats.
        </p>
      )}
      <p className="about-you__reach">{USER_PROFILE_ENGINE_REACH_NOTE}</p>
      <div className="about-you__status" role="status">
        {state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : ''}
      </div>
      {error ? (
        <p role="alert" className="about-you__error">
          {error} Nothing was saved.
        </p>
      ) : null}
      {role || comfort ? (
        <Button
          variant="link"
          disabled={state === 'saving'}
          onClick={() => choose(undefined, undefined)}
        >
          Clear answers
        </Button>
      ) : null}
    </fieldset>
  );
}
