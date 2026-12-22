import { useId } from 'react';
import { Button } from '../../components/Button';
import { PathAutocomplete } from '../../components/PathAutocomplete';
import { describeWriteFailure, ErrorState } from '../../components/state';

export interface StorageSettings {
  storageDir: string;
  writeFiles: boolean;
}

export function ProjectKnowledgeNamespaceConfig({
  settings,
  onChange,
  onSave,
  dirty,
  pending,
  error,
}: {
  settings: StorageSettings;
  onChange: (settings: StorageSettings) => void;
  onSave: () => void;
  dirty: boolean;
  pending: boolean;
  error: unknown;
}) {
  const id = useId();
  return (
    <>
      <div className="project-page__ns-config">
        <label htmlFor={id} className="project-page__ns-config-label">
          Storage folder
        </label>
        <PathAutocomplete
          id={id}
          autoFocus={false}
          suggestionsInitiallyOpen={false}
          value={settings.storageDir}
          onChange={(storageDir) => onChange({ ...settings, storageDir })}
          placeholder="Default (built-in)"
          className="project-page__ns-config-input"
          disabled={pending}
        />
        <label className="project-page__ns-config-check">
          <input
            type="checkbox"
            checked={settings.writeFiles}
            disabled={pending}
            onChange={(event) =>
              onChange({ ...settings, writeFiles: event.target.checked })
            }
          />
          Write files
        </label>
        <Button onClick={onSave} disabled={!dirty} pending={pending}>
          Save storage
        </Button>
      </div>
      {dirty && (
        <p>
          Changing the folder leaves existing documents in their original
          location.
        </p>
      )}
      {error != null && (
        <ErrorState
          variant="compact"
          title="Couldn't save storage settings"
          description={describeWriteFailure(error, 'save storage settings')}
        />
      )}
    </>
  );
}
