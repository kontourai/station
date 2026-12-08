import {
  CONNECTION_ENV_MAX_ENTRIES,
  CONNECTION_ENV_VALUE_MAX_LENGTH,
  isConnectionEnvName,
  isInertCredentialEnvName,
  isRoutingConnectionEnvName,
} from '@kontourai/station-contracts/connection';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageSectionGroup } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';

type EnvironmentPatch = {
  env?: Record<string, string>;
  envConfigured?: string[];
};

function EnvironmentValue({
  label,
  value,
  onChange,
  disabled,
  offerEmpty = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  offerEmpty?: boolean;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="editor-field">
      <label className="editor-label" htmlFor={id}>
        {label}
      </label>
      <div className="engine-setting-input">
        <input
          id={id}
          className="editor-input"
          type={visible ? 'text' : 'password'}
          autoComplete="new-password"
          spellCheck={false}
          disabled={disabled}
          maxLength={CONNECTION_ENV_VALUE_MAX_LENGTH}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button
          size="sm"
          type="button"
          variant="secondary"
          disabled={disabled}
          aria-label={`${visible ? 'Hide' : 'Show'} ${label}`}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? 'Hide' : 'Show'}
        </Button>
        {offerEmpty && (
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={disabled}
            aria-label={`Use an empty value for ${label}`}
            onClick={() => onChange('')}
          >
            Use empty
          </Button>
        )}
      </div>
    </div>
  );
}

type Edit = { kind: 'add' } | { kind: 'replace' | 'remove'; name: string };

export function EngineEnvironment({
  names,
  disabled,
  managed,
  onSave,
}: {
  names: readonly string[];
  disabled: boolean;
  managed: boolean;
  onSave: (patch: EnvironmentPatch) => Promise<boolean>;
}) {
  const nameId = useId();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftValue, setDraftValue] = useState('');
  const [entered, setEntered] = useState<Record<string, string>>({});
  const [confirmRemoval, setConfirmRemoval] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const name = edit && edit.kind !== 'add' ? edit.name : draftName;
  const remaining = names.filter((existing) => existing !== name);
  const validName =
    isConnectionEnvName(name) &&
    (edit?.kind !== 'add' ||
      !names.some((existing) => existing.toUpperCase() === name.toUpperCase()));
  const reenter =
    remaining.length > 0 &&
    (edit?.kind === 'remove'
      ? isRoutingConnectionEnvName(name)
      : validName && !isInertCredentialEnvName(name));
  const locked = disabled || submitting;
  const { DiscardModal } = useUnsavedGuard(
    draftName !== '' || draftValue !== '' || Object.keys(entered).length > 0,
    () => {
      begin(null);
      return true;
    },
  );

  function begin(next: Edit | null) {
    setDraftName('');
    setDraftValue('');
    setEntered({});
    setEdit(next);
  }

  async function save(patch: EnvironmentPatch) {
    setSubmitting(true);
    try {
      if (await onSave(patch)) begin(null);
    } finally {
      setSubmitting(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      locked ||
      !edit ||
      !validName ||
      (reenter && remaining.some((key) => !Object.hasOwn(entered, key)))
    )
      return;
    const replacement = edit.kind === 'remove' ? {} : { [name]: draftValue };
    void save(
      reenter
        ? {
            env: {
              ...Object.fromEntries(
                remaining.map((key) => [key, entered[key]]),
              ),
              ...replacement,
            },
            envConfigured: undefined,
          }
        : { env: replacement, envConfigured: remaining },
    );
  }

  return (
    <PageSectionGroup
      title="Environment"
      description={
        managed
          ? 'Set by your organization. This engine’s own variables are not applied.'
          : 'Values are write-only. Station never shows them again.'
      }
    >
      {names.length > 0 && (
        <ul
          aria-label="Engine environment variables"
          className="engine-environment__list"
        >
          {names.map((key) => (
            <li key={key} className="engine-environment__row">
              <div className="engine-setting-label">
                <code>{key}</code>
                <StatusChip>Set</StatusChip>
              </div>
              {!managed && (
                <div className="engine-setting-label">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={locked}
                    aria-label={`Replace ${key}`}
                    onClick={() => begin({ kind: 'replace', name: key })}
                  >
                    Replace
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={locked}
                    aria-label={`Remove ${key}`}
                    onClick={() => setConfirmRemoval(key)}
                  >
                    Remove
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {!managed && !edit && (
        <div>
          <Button
            size="sm"
            variant="secondary"
            disabled={locked || names.length >= CONNECTION_ENV_MAX_ENTRIES}
            onClick={() => begin({ kind: 'add' })}
          >
            Add variable
          </Button>
        </div>
      )}
      {!managed && edit && (
        <form className="editor-field" onSubmit={submit}>
          {edit.kind === 'add' && (
            <div className="editor-field">
              <label htmlFor={nameId} className="editor-label">
                Name
              </label>
              <input
                id={nameId}
                className="editor-input"
                autoComplete="off"
                spellCheck={false}
                disabled={locked}
                aria-invalid={draftName.length > 0 && !validName}
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
              />
              {draftName && !validName && (
                <p className="editor-help">
                  Enter a unique environment variable name.
                </p>
              )}
            </div>
          )}
          {edit.kind !== 'remove' && (
            <EnvironmentValue
              key={edit.kind === 'replace' ? edit.name : 'new'}
              label={edit.kind === 'replace' ? edit.name : 'Value'}
              value={draftValue}
              disabled={locked}
              onChange={setDraftValue}
            />
          )}
          {reenter && (
            <div className="editor-field">
              <h4>Re-enter values</h4>
              <p className="editor-help">
                This setting can change where the engine connects or what it
                runs. Enter the other saved values again to change it.
              </p>
              {remaining.map((key) => (
                <EnvironmentValue
                  key={key}
                  label={key}
                  value={entered[key] ?? ''}
                  disabled={locked}
                  offerEmpty={!Object.hasOwn(entered, key)}
                  onChange={(value) =>
                    setEntered((previous) => ({ ...previous, [key]: value }))
                  }
                />
              ))}
            </div>
          )}
          <div className="engine-setting-label">
            <Button
              size="sm"
              type="submit"
              disabled={
                locked ||
                !validName ||
                (reenter &&
                  remaining.some((key) => !Object.hasOwn(entered, key)))
              }
            >
              {edit.kind === 'add' && !reenter ? 'Add' : 'Save'}
            </Button>
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={locked}
              onClick={() => begin(null)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      <ConfirmModal
        isOpen={confirmRemoval !== null}
        title="Remove variable"
        message={
          confirmRemoval === null
            ? ''
            : isRoutingConnectionEnvName(confirmRemoval) && names.length > 1
              ? `Remove ${confirmRemoval} from this engine? Enter the remaining values again to keep them.`
              : `Remove ${confirmRemoval} from this engine?`
        }
        confirmLabel="Remove"
        cancelLabel="Cancel"
        variant="warning"
        onCancel={() => setConfirmRemoval(null)}
        onConfirm={() => {
          const key = confirmRemoval;
          setConfirmRemoval(null);
          if (!key) return;
          if (isRoutingConnectionEnvName(key) && names.length > 1)
            begin({ kind: 'remove', name: key });
          else
            void save({
              envConfigured: names.filter((existing) => existing !== key),
            });
        }}
      />
      <DiscardModal />
    </PageSectionGroup>
  );
}
