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
import { useEffect, useRef, useState } from 'react';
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
 * choice cannot be unpicked, so "Clear answers" removes the field (the config
 * route's `null` clear signal), which adds nothing to chats.
 *
 * Writes go one at a time, in the order they were chosen, and a choice made
 * while one is in flight replaces the waiting one (every write carries the
 * whole profile, so the last choice is the one that stays on disk). "Saved"
 * appears only when the latest choice is durable. When a write fails the
 * radios go back to what is stored, so the screen never claims an answer the
 * Station does not hold.
 *
 * The honesty rules hold where they always did: nothing is preselected, an
 * unanswered question writes nothing into the context, the preview is the exact
 * block the server injects, and the reach (Station's own engine only) is stated.
 */
type Profile = { role?: UserProfileRole; comfort?: UserProfileComfort };

const profileOf = (stored: UserProfileSettings | undefined): Profile => ({
  ...(stored?.role ? { role: stored.role } : {}),
  ...(stored?.comfort ? { comfort: stored.comfort } : {}),
});
const isEmpty = (profile: Profile) => !profile.role && !profile.comfort;

export function AboutYouSettings() {
  const config = useConfig();
  const { updateConfig } = useConfigActions();
  // What the Station holds, as far as this screen knows: the settled config,
  // moved forward by each write that succeeded.
  const [stored, setStored] = useState<Profile>(() =>
    profileOf(config?.userProfile),
  );
  // What the radios show: the latest choice while writes are outstanding.
  const [shown, setShown] = useState<Profile>(stored);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>(
    'idle',
  );
  const [error, setError] = useState<string | null>(null);
  const writing = useRef(false);
  const waiting = useRef<Profile | null>(null);
  const storedRef = useRef(stored);
  const row = settingsRow('about-you');
  const { role, comfort } = shown;
  const preview = buildUserProfileContextBlock({ role, comfort });
  const loaded = config !== null && config !== undefined;
  const settledRole = config?.userProfile?.role;
  const settledComfort = config?.userProfile?.comfort;

  // The config can arrive after this mounts, or change from elsewhere. Adopt
  // it only while no write of ours is outstanding, so it never undoes a choice.
  useEffect(() => {
    if (!loaded || writing.current || waiting.current) return;
    const next = profileOf({ role: settledRole, comfort: settledComfort });
    storedRef.current = next;
    setStored(next);
    setShown(next);
  }, [loaded, settledRole, settledComfort]);

  const drain = async () => {
    if (writing.current) return;
    writing.current = true;
    setState('saving');
    setError(null);
    try {
      while (waiting.current) {
        const next = waiting.current;
        waiting.current = null;
        try {
          // `null` is the route's clear signal: it removes the field.
          await updateConfig({ userProfile: isEmpty(next) ? null : next });
          storedRef.current = next;
          setStored(next);
        } catch (failure) {
          if (waiting.current) continue; // the next write carries the whole profile
          setShown(storedRef.current);
          setState('error');
          setError(
            `Station could not save your answers: ${describeStationFailure(failure).body}`,
          );
          return;
        }
      }
      setState('saved');
    } finally {
      writing.current = false;
    }
  };
  const choose = (next: Profile) => {
    setShown(next);
    waiting.current = next;
    void drain();
  };

  return (
    <fieldset
      className="about-you"
      id={row.id}
      data-catalog-id={row['data-catalog-id']}
      disabled={!loaded}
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
                onChange={() => choose({ ...shown, role: value })}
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
                onChange={() => choose({ ...shown, comfort: value })}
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
          {error}{' '}
          {isEmpty(stored)
            ? 'Nothing was saved.'
            : 'Your saved answers are unchanged.'}
        </p>
      ) : null}
      {role || comfort ? (
        <Button variant="link" onClick={() => choose({})}>
          Clear answers
        </Button>
      ) : null}
    </fieldset>
  );
}
