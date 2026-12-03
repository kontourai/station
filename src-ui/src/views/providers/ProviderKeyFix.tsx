import { Field, Input } from '@kontourai/ui/react';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../../components/Button';
import type { ProviderConnection } from '../provider-settings/types';
import { finalizeConnectionConfig } from '../provider-settings/utils';
import { checkRefusalWords } from './provider-check-words';
import { useProviderCheck } from './useProviderCheck';

/**
 * The inline fix for a provider whose key was refused or is missing: paste a
 * new one, and Station checks it before it keeps it. A key that fails leaves
 * the saved provider as it was; a key that works is kept, and the provider is
 * checked once more so its page and the Customize list read the new answer.
 * `onKept` is told only when that second check passed too.
 *
 * The key lives only in this field until the check has answered, and is cleared
 * then. It is never written to a log, a query key or an error. Leaving the page
 * while the check runs cancels it, and nothing is saved.
 */
export function ProviderKeyFix({
  provider,
  label = 'Save and check',
  fieldId: givenFieldId,
  onKept,
}: {
  provider: ProviderConnection;
  label?: string;
  /** The key field's id, when the page needs to move focus to it. */
  fieldId?: string;
  onKept?: (at: Date) => void;
}) {
  const ownFieldId = useId();
  const fieldId = givenFieldId ?? ownFieldId;
  const [key, setKey] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { checkedSave } = useProviderCheck();

  async function submit(event: FormEvent) {
    event.preventDefault();
    const replacement = key.trim();
    if (!replacement || busy) return;
    setProblem(null);
    setBusy(true);
    // The saved record carries a marker for a key it holds and the last model
    // list it read; neither is something to send back.
    const {
      modelOptions: _options,
      apiKeyConfigured: _configured,
      apiKeyClearRequested: _clear,
      ...rest
    } = provider.config;
    const candidate: ProviderConnection = {
      ...provider,
      config: finalizeConnectionConfig(provider.type, {
        ...rest,
        apiKey: replacement,
      }),
    };
    try {
      const outcome = await checkedSave(candidate, { isNew: false });
      // The key is spent once the provider has refused it or Station has kept
      // it. After an address or catalogue problem it stays, so a retry needs no
      // retyping. Either way the answer never carries it.
      if (
        outcome.kind === 'saved' ||
        outcome.kind === 'unconfirmed' ||
        (outcome.kind === 'refused' && outcome.check.status === 'failed')
      )
        setKey('');
      switch (outcome.kind) {
        case 'cancelled':
          return;
        case 'refused':
          setProblem(
            checkRefusalWords(outcome.check, {
              name: provider.name,
              address:
                typeof provider.config.baseUrl === 'string'
                  ? provider.config.baseUrl
                  : undefined,
            }),
          );
          return;
        case 'error':
          setProblem(outcome.message);
          return;
        case 'choose-model':
          setProblem(`${outcome.message} Nothing was saved.`);
          return;
        case 'unconfirmed':
          setProblem(
            'Station could not confirm whether the new key was saved. Choose Retry check to see where the provider stands.',
          );
          return;
        case 'saved':
          if (outcome.recheck.state === 'passed') onKept?.(new Date());
          else
            setProblem(
              'The new key is saved, but Station could not confirm it afterwards. Choose Retry check to see where the provider stands.',
            );
          return;
        default:
          return;
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="provider-key-fix" onSubmit={submit}>
      <Field
        label="New key"
        htmlFor={fieldId}
        error={problem ?? undefined}
        hint="The key is stored on this Station and never shown in chats."
      >
        <div className="provider-key-fix__row">
          <Input
            id={fieldId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            aria-invalid={problem ? true : undefined}
            disabled={busy}
            placeholder="Paste the new key"
            onChange={(event) => setKey(event.target.value)}
          />
          <Button
            type="submit"
            variant="primary"
            disabled={!key.trim()}
            pending={busy}
          >
            {label}
          </Button>
        </div>
      </Field>
    </form>
  );
}
