import {
  buildUserProfileContextBlock,
  USER_PROFILE_COMFORT_LABELS,
  USER_PROFILE_COMFORT_LEVELS,
  USER_PROFILE_ENGINE_REACH_NOTE,
  USER_PROFILE_ROLE_LABELS,
  USER_PROFILE_ROLES,
} from '@kontourai/station-contracts/user-profile';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { Button } from '../../components/Button';
import '@kontourai/station-sdk/choice-tile.css';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import {
  describeFailedAction,
  describeStationFailure,
} from '../../utils/stationFailure';
import './AboutYouSettings.css';
import {
  type AboutYouProfile,
  aboutYouWritesFor,
  EMPTY_ABOUT_YOU_SNAPSHOT,
  isEmptyProfile,
} from './about-you-writes';
import { SettingsPageRow } from './SettingsPageRow';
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
  // What the Station holds, so a refused answer never shows and then goes.
  const preview = buildUserProfileContextBlock({
    role: stored.role,
    comfort: stored.comfort,
  });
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

  // Each choice is one try, so a second failure is seen as a new answer.
  const [tries, setTries] = useState(0);
  const choose = (next: AboutYouProfile) => {
    setTries((count) => (error ? count + 1 : 1));
    owner?.choose(next, (failure) =>
      describeFailedAction(
        'That answer wasn’t saved.',
        describeStationFailure(failure),
      ),
    );
  };

  return (
    <SettingsPageRow
      {...row}
      description="Optional. Applies to every chat on Station’s own engine on this Station."
      notice={
        error
          ? {
              tone: 'warning',
              text: isEmptyProfile(stored)
                ? error
                : `${error} Your saved answers are unchanged.`,
              attempt: tries,
            }
          : null
      }
      status={
        <>
          <SettingsScopeBadge scope="station" />
          <span role="status">
            {status === 'saving'
              ? 'Saving…'
              : status === 'saved'
                ? 'Saved'
                : ''}
          </span>
        </>
      }
      statusPlacement="label"
    >
      {loadError ? (
        <ErrorState
          variant="compact"
          title={loadError}
          action={<Button onClick={() => void owner?.refresh()}>Retry</Button>}
        />
      ) : !loaded ? (
        <SkeletonBlock count={2} label="Reading your answers" />
      ) : (
        <div className="about-you">
          <Question
            label="What do you do?"
            name="about-you-role"
            options={USER_PROFILE_ROLES.map((value) => ({
              value,
              label: USER_PROFILE_ROLE_LABELS[value],
            }))}
            chosen={role}
            onChoose={(value) => choose({ ...shown, role: value })}
          />
          <Question
            label="How much technical detail do you want back?"
            name="about-you-comfort"
            options={USER_PROFILE_COMFORT_LEVELS.map((value) => ({
              value,
              label: USER_PROFILE_COMFORT_LABELS[value],
            }))}
            chosen={comfort}
            onChoose={(value) => choose({ ...shown, comfort: value })}
          />
          {preview ? (
            <div>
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
              className="about-you__note"
              data-testid="about-you-preview-empty"
            >
              Nothing selected, so Station adds nothing to your chats.
            </p>
          )}
          <p className="about-you__note">{USER_PROFILE_ENGINE_REACH_NOTE}</p>
          {!isEmptyProfile(stored) ? (
            <div className="about-you__clear">
              <Button variant="ghost" tone="link" onClick={() => choose({})}>
                Clear answers
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </SettingsPageRow>
  );
}

/** One question: a radio group named by its visible words. */
function Question<Value extends string>({
  label,
  name,
  options,
  chosen,
  onChoose,
}: {
  label: string;
  name: string;
  options: { value: Value; label: string }[];
  chosen: Value | undefined;
  onChoose: (value: Value) => void;
}) {
  const labelId = useId();
  return (
    <div>
      <p id={labelId} className="about-you__question">
        {label}
      </p>
      <div
        className="about-you__options"
        role="radiogroup"
        aria-labelledby={labelId}
      >
        {options.map((option) => (
          <label className="about-you__option choice-tile" key={option.value}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={chosen === option.value}
              onChange={() => onChoose(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
