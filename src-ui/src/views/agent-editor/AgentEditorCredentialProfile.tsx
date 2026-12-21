import { useCredentialRecoveryQuery } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { InfoTip } from '../../components/InfoTip';
import type { AgentEditorFormProps } from './types';

/** The saved Agent can follow the engine account or pin a profile by ref. */
export function AgentEditorCredentialProfile({
  form,
  setForm,
  locked,
}: Pick<AgentEditorFormProps, 'form' | 'setForm' | 'locked'>) {
  const connectionId = form.execution.agentConnectionId;
  const {
    data: recovery,
    isLoading,
    isError,
  } = useCredentialRecoveryQuery(connectionId || undefined);

  const pinned = form.execution.credentialProfileRef ?? '';
  const profiles = recovery?.profiles ?? [];
  const connectionActiveRef = recovery?.application?.activeProfileRef;

  // Failed reads cannot establish whether a saved profile still exists.
  if (isLoading || isError) {
    return (
      <div className="editor-field">
        <span className="editor-label">Account</span>
        <span className="editor-hint">
          {isLoading
            ? pinned
              ? `Checking which accounts this engine has. This agent pins ${pinned}.`
              : 'Checking which accounts this engine has.'
            : pinned
              ? `This agent pins ${pinned}. Station could not read this engine's accounts, so whether that pin resolves is unknown.`
              : "Station could not read this engine's accounts, so they cannot be listed. This is not the same as the engine having none."}
        </span>
      </div>
    );
  }

  if (!recovery && !pinned) return null;
  const engineAccount = connectionActiveRef
    ? `the engine's account (${connectionActiveRef})`
    : "the engine's account";

  // A missing pin still needs the picker so the owner can clear it.
  if (!profiles.length && !pinned) {
    return (
      <div className="editor-field">
        <label className="editor-label" htmlFor="ae-credential-profile">
          Account
        </label>
        <output className="editor-readonly" id="ae-credential-profile">
          Uses {engineAccount}
        </output>
        {recovery?.application?.capability !== 'unsupported' && (
          <span className="editor-hint">
            No separate accounts yet. Add them on the engine&apos;s page in
            Customize › Engines.
          </span>
        )}
      </div>
    );
  }
  const missingPin =
    pinned && !profiles.some((profile) => profile.ref === pinned);

  return (
    <div className="editor-field">
      <div className="editor-label-row">
        <label className="editor-label" htmlFor="ae-credential-profile">
          Account
        </label>
        <InfoTip label="Account">
          Choose which account this agent runs on. Leave unset to follow the
          connection&apos;s account.
        </InfoTip>
      </div>
      <Select
        id="ae-credential-profile"
        value={pinned}
        disabled={locked}
        aria-describedby={missingPin ? 'ae-credential-profile-hint' : undefined}
        onChange={(event) =>
          setForm((current) => ({
            ...current,
            execution: {
              ...current.execution,
              // Empty selection clears the pin outright rather than persisting
              // an empty string, so "no pin" is one representable state.
              credentialProfileRef: event.target.value || undefined,
            },
          }))
        }
      >
        <option value="">Use {engineAccount}</option>
        {profiles.map((profile) => (
          <option key={profile.ref} value={profile.ref}>
            {profile.label ? `${profile.label} (${profile.ref})` : profile.ref}
          </option>
        ))}
        {missingPin && (
          <option value={pinned}>{pinned} (not on this engine)</option>
        )}
      </Select>
      {missingPin && (
        <span className="editor-hint" id="ae-credential-profile-hint">
          <strong>{pinned}</strong> is unavailable on this engine. Station won’t
          switch accounts automatically. Choose the engine’s account or another
          available account before starting a chat.
        </span>
      )}
    </div>
  );
}
