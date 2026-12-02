import type { ConnectionPreSaveCheck } from '@kontourai/station-contracts/tool';
import {
  useCheckModelConnectionMutation,
  useSaveModelConnectionMutation,
  useTestModelConnectionMutation,
} from '@kontourai/station-sdk';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { describeStationFailure } from '../../utils/stationFailure';
import type { ProviderConnection } from '../provider-settings/types';
import { finalizeConnectionConfig } from '../provider-settings/utils';

/** A provider's own words are quoted only while they stay one short line. */
function shortReason(reason: string | undefined): string {
  const line = reason?.trim() ?? '';
  return line && line.length <= 120 && !/[\n{}]/.test(line)
    ? ` The provider said: "${line}".`
    : '';
}

/**
 * Why a key was not kept, in plain words. Every answer ends the same way: the
 * saved provider is as it was.
 */
function refusalWords(check: ConnectionPreSaveCheck): string {
  if (check.status === 'unreachable')
    return `Station could not reach the provider, so it could not check the key. Nothing was saved.${shortReason(check.reason)}`;
  if (check.status === 'catalog-unavailable')
    return 'The provider lists no models, so Station could not tell if the key works. Nothing was saved.';
  return `The provider refused this key. Nothing was saved.${shortReason(check.reason)}`;
}

/**
 * The inline fix for a provider whose key was refused or is missing: paste a
 * new one, and Station checks it before it keeps it. A key that fails leaves
 * the saved provider as it was; a key that works is kept, and the provider is
 * checked once more so its page and the Customize list read the new answer.
 *
 * The key lives only in this field's state until it is sent, and is cleared
 * once it is kept. It is never written to a log, a query key or an error.
 */
export function ProviderKeyFix({
  provider,
  label = 'Save and check',
}: {
  provider: ProviderConnection;
  label?: string;
}) {
  const fieldId = useId();
  const errorId = useId();
  const [key, setKey] = useState('');
  const [refusal, setRefusal] = useState<string | null>(null);
  const check = useCheckModelConnectionMutation();
  const save = useSaveModelConnectionMutation();
  const test = useTestModelConnectionMutation();
  const busy = check.isPending || save.isPending || test.isPending;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const replacement = key.trim();
    if (!replacement || busy) return;
    setRefusal(null);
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
      const result = await check.mutateAsync(candidate);
      if (result.status !== 'passed') {
        setRefusal(refusalWords(result));
        return;
      }
      await save.mutateAsync({ connection: candidate, isNew: false });
      setKey('');
      // Recording the check against the new key is what lets the page read
      // Ready. The key is already kept, so a failure here is not the key's.
      await test.mutateAsync(provider.id).catch(() => undefined);
    } catch (error) {
      setRefusal(describeStationFailure(error).body);
    }
  }

  return (
    <form className="provider-key-fix" onSubmit={submit}>
      <div className="editor-field">
        <label className="editor-label" htmlFor={fieldId}>
          New key
        </label>
        <div className="provider-key-fix__row">
          <input
            id={fieldId}
            className="editor-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            aria-invalid={refusal ? true : undefined}
            aria-describedby={refusal ? errorId : undefined}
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
        {refusal ? (
          <div id={errorId} className="editor-error" role="alert">
            {refusal}
          </div>
        ) : (
          <div className="editor-field-hint">
            The key is stored on this Station and never shown in chats.
          </div>
        )}
      </div>
    </form>
  );
}
