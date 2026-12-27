import {
  type ProjectPortableIdentity,
  selectPrimaryResource,
} from '@kontourai/station-contracts/project-identity';
import {
  type ApiRequestScope,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { parseProjectPortableIdentity } from '@kontourai/station-sdk/project-identity';
import {
  useAttachTaskProject,
  useTaskConnectionOwner,
} from '@kontourai/station-sdk/project-task-connections';
import { useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import {
  deriveProjectSlug,
  inferProjectNameFromPath,
  looksLikeWorkspacePath,
  normalizeWorkingDirectory,
} from '../../components/modals/project-form-utils';
import { PageRow } from '../../components/PageRow';
import { PathAutocomplete } from '../../components/PathAutocomplete';
import { ErrorState } from '../../components/state';
import { NameTaken } from '../../components/state/NameTaken';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import {
  suggestedProjectName,
  takenNameRefusal,
} from '../../lib/project-name-conflict';

const maxBytes = 512 * 1024;

export function AttachTaskProject({ stationName }: { stationName: string }) {
  const scope = useHostRequestAuthorityScope();
  return scope ? (
    <AttachmentEntry
      key={scope.authorityKey}
      scope={scope}
      stationName={stationName}
    />
  ) : null;
}

function AttachmentEntry({
  scope,
  stationName,
}: {
  scope: ApiRequestScope;
  stationName: string;
}) {
  const owner = useTaskConnectionOwner(scope);
  const [open, setOpen] = useState(false);
  if (!owner.isSuccess) return null;
  return (
    <>
      <PageRow
        label="Attach a project"
        description="Use setup from another Station with a folder here."
        onSelect={() => setOpen(true)}
      />
      {open && (
        <AttachmentDialog
          scope={scope}
          stationName={stationName}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

function AttachmentDialog({
  scope,
  stationName,
  close,
}: {
  scope: ApiRequestScope;
  stationName: string;
  close: () => void;
}) {
  const id = useId();
  const { navigate } = useNavigation();
  const [text, setText] = useState('');
  const [identity, setIdentity] = useState<ProjectPortableIdentity>();
  const [invalid, setInvalid] = useState(false);
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const currentFile = useRef(0);
  const attach = useAttachTaskProject(scope);
  const { guard, DiscardModal } = useUnsavedGuard(
    !attach.isSuccess && Boolean(text || identity || name || path),
  );
  const slug = deriveProjectSlug(name);
  const taken = takenNameRefusal(attach.error);
  function rename(next: string) {
    setName(next);
    if (attach.isError) attach.reset();
  }
  function review(value: string) {
    try {
      if (value.length > maxBytes) throw new Error();
      const parsed = parseProjectPortableIdentity(JSON.parse(value));
      const primary = selectPrimaryResource(parsed.repos);
      if (!primary.ok) throw new Error();
      setIdentity(parsed);
      setName(inferProjectNameFromPath(primary.resource.id));
      setInvalid(false);
    } catch {
      setInvalid(true);
    }
  }
  return (
    <>
      <Dialog
        title="Attach a project"
        closeLabel="Close project setup"
        subtitle={stationName}
        onClose={() => {
          if (!attach.isPending) guard(close);
        }}
      >
        <div className="content-stack">
          {attach.isSuccess ? (
            <>
              <p>
                {name} is attached. Review which folders can accept tasks next.
              </p>
              <Button
                variant="primary"
                onClick={() =>
                  navigate(
                    `/projects/${encodeURIComponent(attach.data.association.localProjectSlug)}/settings?section=task-connections`,
                  )
                }
              >
                Review folders
              </Button>
            </>
          ) : identity ? (
            <>
              <PageRow label="Project ID" description={identity.id} />
              {identity.repos.map((repo) => (
                <PageRow
                  key={repo.id}
                  label={repo.id}
                  description={
                    repo.kind === 'git' ? 'Repository' : 'Local folder'
                  }
                />
              ))}
              <div>
                <label className="editor-label" htmlFor={`${id}-name`}>
                  Project name here
                </label>
                <input
                  className="editor-input"
                  id={`${id}-name`}
                  value={name}
                  aria-describedby={taken ? `${id}-name-taken` : undefined}
                  onChange={(event) => rename(event.target.value)}
                  disabled={attach.isPending}
                />
                {taken && (
                  <NameTaken
                    id={`${id}-name-taken`}
                    suggestedName={suggestedProjectName(name.trim(), taken)}
                    onUse={rename}
                  />
                )}
              </div>
              <div>
                <label className="editor-label" htmlFor={`${id}-path`}>
                  Existing folder on {stationName}
                </label>
                <PathAutocomplete
                  requestScope={scope}
                  id={`${id}-path`}
                  value={path}
                  onChange={setPath}
                  autoFocus={false}
                  browsable
                  browseLabel="Browse"
                  suggestionsInitiallyOpen={false}
                  disabled={attach.isPending}
                  placeholder="~/code/my-project"
                  className="editor-input path-autocomplete__input"
                />
              </div>
              <p className="editor-hint">
                Creates a Project for this copy. Offering the folder for tasks
                is a separate step.
              </p>
              {attach.isError && !taken && (
                <ErrorState
                  variant="compact"
                  title="Couldn't attach this project"
                  description={
                    attach.error instanceof StationHttpError &&
                    attach.error.code === 'project_short_name_unknown'
                      ? 'Station can’t read one of its files, so it can’t tell whether this name is free. Its log says which file.'
                      : 'Check the local name and folder. The repository must match the setup.'
                  }
                  action={
                    <Button onClick={() => attach.reset()}>
                      Review details
                    </Button>
                  }
                />
              )}
              <Button
                variant="primary"
                pending={attach.isPending}
                disabled={!slug || !looksLikeWorkspacePath(path)}
                onClick={() =>
                  attach.mutate({
                    name: name.trim(),
                    slug,
                    identity,
                    workingDirectory: normalizeWorkingDirectory(path),
                  })
                }
              >
                Attach project
              </Button>
              <Button
                variant="ghost"
                disabled={attach.isPending}
                onClick={() => {
                  attach.reset();
                  setIdentity(undefined);
                  setPath('');
                  setName('');
                }}
              >
                Change setup
              </Button>
            </>
          ) : (
            <>
              <p>
                On the other Station, open the Project’s settings and choose
                Task connections.
              </p>
              <div>
                <label className="editor-label" htmlFor={`${id}-paste`}>
                  Paste setup
                </label>
                <textarea
                  id={`${id}-paste`}
                  className="editor-textarea"
                  rows={4}
                  value={text}
                  onChange={(event) => {
                    currentFile.current++;
                    setInvalid(false);
                    setText(event.target.value);
                  }}
                />
              </div>
              <Button
                variant="primary"
                disabled={!text.trim()}
                onClick={() => review(text)}
              >
                Review setup
              </Button>
              <div>
                <label className="editor-label" htmlFor={`${id}-file`}>
                  Or open a setup file
                </label>
                <input
                  id={`${id}-file`}
                  type="file"
                  accept=".json,application/json"
                  onChange={async (event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    const version = ++currentFile.current;
                    event.target.value = '';
                    try {
                      if (file.size > maxBytes) throw new Error();
                      const content = await file.text();
                      if (version === currentFile.current) review(content);
                    } catch {
                      if (version === currentFile.current) setInvalid(true);
                    }
                  }}
                />
              </div>
              {invalid && (
                <ErrorState
                  variant="compact"
                  title="Invalid project setup"
                  description="Copy setup from a Project with one primary folder."
                  action={
                    <Button
                      onClick={() => {
                        setText('');
                        setInvalid(false);
                      }}
                    >
                      Clear setup
                    </Button>
                  }
                />
              )}
            </>
          )}
        </div>
      </Dialog>
      <DiscardModal />
    </>
  );
}
