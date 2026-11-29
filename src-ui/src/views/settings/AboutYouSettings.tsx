import {
  buildUserProfileContextBlock,
  USER_PROFILE_COMFORT_LABELS,
  USER_PROFILE_COMFORT_LEVELS,
  USER_PROFILE_ENGINE_REACH_NOTE,
  USER_PROFILE_ROLE_LABELS,
  USER_PROFILE_ROLES,
} from '@kontourai/station-contracts/user-profile';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { describeStationFailure } from '../../utils/stationFailure';
import './AboutYouSettings.css';
import {
  type AboutYouProfile,
  aboutYouWritesFor,
  EMPTY_ABOUT_YOU_SNAPSHOT,
  isEmptyProfile,
} from './about-you-writes';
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
 * Writes go through one owner per Station (`about-you-writes.ts`) that lives
 * outside this component, so leaving Settings and coming back cannot start a
 * second queue beside a write still in flight. It sends them one at a time, in
 * the order chosen; a choice made while one is in flight replaces the waiting
 * one (every write carries the whole profile, so the last choice is the one
 * that stays on disk). "Saved" appears only when the latest choice is durable.
 * When a write fails the radios go back to what is stored, so the screen never
 * claims an answer the Station does not hold.
 *
 * The honesty rules hold where they always did: nothing is preselected, an
 * unanswered question writes nothing into the context, the preview is the exact
 * block the server injects, and the reach (Station's own engine only) is stated.
 */
const noSubscription = () => () => {};
const emptySnapshot = () => EMPTY_ABOUT_YOU_SNAPSHOT;

export function AboutYouSettings() {
  // The Station and session this screen is for. Everything below (the read, the
  // queue, the writes) is bound to it; without one nothing is read or sent.
  const authority = useHostRequestAuthorityScope();
  const queryClient = useQueryClient();
  const owner = authority ? aboutYouWritesFor(authority) : null;
  const { shown, stored, known, status, error, loadError } =
    useSyncExternalStore(
      owner?.subscribe ?? noSubscription,
      owner?.getSnapshot ?? emptySnapshot,
    );
  const row = settingsRow('about-you');
  const { role, comfort } = shown;
  const preview = buildUserProfileContextBlock({ role, comfort });
  const loaded = owner !== null && known;

  // Other screens read the shared config; tell them when an answer was accepted.
  useEffect(() => {
    owner?.setOnWritten(() => {
      void queryClient.invalidateQueries({ queryKey: ['config'] });
    });
  }, [owner, queryClient]);
  // Read what the Station holds each time this opens. The owner orders reads by
  // when they were issued, so a slow one cannot undo a later write.
  useEffect(() => {
    void owner?.refresh();
  }, [owner]);

  const choose = (next: AboutYouProfile) =>
    owner?.choose(
      next,
      (failure) =>
        `Station could not save your answers: ${describeStationFailure(failure).body}`,
    );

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
        {status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved' : ''}
      </div>
      {loadError ? (
        <ErrorState
          variant="compact"
          title={loadError}
          action={
            <Button variant="link" onClick={() => void owner?.refresh()}>
              Try again
            </Button>
          }
        />
      ) : null}
      {error ? (
        <p role="alert" className="about-you__error">
          {error}{' '}
          {isEmptyProfile(stored)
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
