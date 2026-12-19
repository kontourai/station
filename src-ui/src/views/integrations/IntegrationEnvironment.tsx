import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { IntegrationViewModel } from '@kontourai/station-sdk';

/**
 * Renames a variable where it sits. The rows are the entries of the merged
 * `env`/`secretEnv` records and are keyed by position, so a rename that moved
 * the entry to the end handed the focused input to a different variable.
 */
function renameVariable(
  record: Record<string, string> | undefined,
  from: string,
  to: string,
): Record<string, string> | undefined {
  if (!record || !Object.hasOwn(record, from)) return record;
  const renamed: Record<string, string> = {};
  for (const [name, value] of Object.entries(record)) {
    if (name === from) renamed[to] = value;
    // A variable already called `to` gives way to the one being renamed.
    else if (name !== to) renamed[name] = value;
  }
  return renamed;
}

export function IntegrationEnvironment({
  form: editForm,
  locked,
  onUpdate,
}: {
  form: IntegrationViewModel;
  locked: boolean;
  onUpdate: (
    updater: (form: IntegrationViewModel) => IntegrationViewModel,
  ) => void;
}) {
  return (
    <div className="agent-editor__section">
      <div className="agent-editor__section-header">
        <h3 className="agent-editor__section-title">Environment</h3>
        <p className="agent-editor__section-desc">
          {`Values are kept in Station’s secret store ${currentDeviceNoun().onStationComputer}.`}
        </p>
      </div>
      {Object.entries({
        ...Object.fromEntries(
          (editForm.secretEnvKeys || []).map((key) => [key, '']),
        ),
        ...(editForm.env || {}),
        ...(editForm.secretEnv || {}),
      }).map(([key, value], index) => (
        <div key={index} className="editor-kv-row">
          <input
            className="editor-input editor-input--half"
            value={key}
            placeholder="KEY"
            disabled={locked || Boolean(editForm.secretEnvKeys?.includes(key))}
            onChange={(event) => {
              const nextKey = event.target.value;
              // Rename in whichever record holds the variable (both,
              // for an `env` value replaced here), so the old `env`
              // name goes with it and the row keeps its position.
              onUpdate((form) => ({
                ...form,
                env: renameVariable(form.env, key, nextKey),
                secretEnv: renameVariable(form.secretEnv, key, nextKey),
              }));
            }}
          />
          <input
            className="editor-input editor-input--half"
            type="password"
            autoComplete="new-password"
            value={value}
            placeholder={
              editForm.secretEnvKeys?.includes(key)
                ? 'Enter a new value to replace'
                : 'Secret value'
            }
            aria-label={`${key || 'New variable'} secret value`}
            disabled={locked}
            onChange={(event) =>
              onUpdate((form) => ({
                ...form,
                secretEnv: {
                  ...(form.secretEnv || {}),
                  [key]: event.target.value,
                },
              }))
            }
          />
          <button
            type="button"
            className="editor-btn--icon"
            aria-label={`Remove ${key || 'new variable'}`}
            disabled={locked}
            onClick={() =>
              onUpdate((form) => {
                const { [key]: _, ...rest } = form.secretEnv || {};
                const { [key]: _env, ...env } = form.env || {};
                return {
                  ...form,
                  env,
                  secretEnv: rest,
                  removeSecretEnvKeys: [
                    ...new Set([
                      ...(form.removeSecretEnvKeys || []),
                      ...(form.secretEnvKeys?.includes(key) ? [key] : []),
                    ]),
                  ],
                  secretEnvKeys: (form.secretEnvKeys || []).filter(
                    (name) => name !== key,
                  ),
                };
              })
            }
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        className="editor-btn--ghost"
        disabled={locked}
        onClick={() =>
          onUpdate((form) => ({
            ...form,
            secretEnv: { ...(form.secretEnv || {}), '': '' },
          }))
        }
      >
        Add variable
      </button>
    </div>
  );
}
