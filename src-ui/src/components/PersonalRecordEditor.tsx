import {
  type ApiRequestScope,
  createKnowledgeRecord,
} from '@kontourai/station-sdk/client';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { userFacingErrorMessage } from '../utils/errorText';
import { Button } from './Button';
import { ErrorState } from './state';

const MAX_FILE_BYTES = 64 * 1024;

export function PersonalRecordEditor({
  rootId,
  registrationId,
  authority,
  linkTo,
  onClose,
}: {
  rootId: string;
  registrationId: string;
  authority: ApiRequestScope;
  linkTo?: { id: string; title: string };
  onClose: (saved?: { id: string; title: string }) => void;
}) {
  const titleId = useId();
  const bodyId = useId();
  const titleInput = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [reading, setReading] = useState(false);
  const [importedFile, setImportedFile] = useState('');
  const [fileError, setFileError] = useState('');
  const { guard, DiscardModal } = useUnsavedGuard(!!(title || body));
  useEffect(() => {
    titleInput.current?.focus();
  }, []);
  const save = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: () =>
      createKnowledgeRecord(
        authority.apiBase,
        rootId,
        {
          expectedRegistrationId: registrationId,
          title: title.trim(),
          body,
          category: 'notes',
          ...(linkTo
            ? { links: [{ target_id: linkTo.id, kind: 'related' }] }
            : {}),
          type: 'raw',
          provenance: { agent: 'station.personal-notes' },
        },
        { requestScope: authority },
      ),
    onSuccess: (record) => onClose({ id: record.id, title: record.title }),
  });
  async function importFile(file: File) {
    setFileError('');
    if (
      !/\.(md|markdown|txt)$/i.test(file.name) ||
      file.size > MAX_FILE_BYTES
    ) {
      setFileError('Choose a .md, .markdown or .txt file up to 64 KB.');
      return;
    }
    setReading(true);
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      if (!text.trim() || text.includes('\0')) throw new Error();
      setImportedFile(file.name);
      setTitle(file.name.replace(/\.[^.]+$/, ''));
      setBody(text);
    } catch {
      setFileError('Choose a nonempty UTF-8 text file.');
    } finally {
      setReading(false);
    }
  }
  const pending = save.isPending || reading;
  const ready = !pending && !!title.trim() && !!body.trim();
  return (
    <div className="content-stack">
      <DiscardModal />
      {linkTo && (
        <p>
          Link to <strong>{linkTo.title}</strong>
        </p>
      )}
      <p>Agents with access can search your personal notes.</p>
      {!title && !body && (
        <label className="content-stack">
          Start from a file (.md, .markdown or .txt)
          <input
            type="file"
            accept=".md,.markdown,.txt"
            disabled={pending}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void importFile(file);
            }}
          />
        </label>
      )}
      {importedFile && (title || body) && (
        <p>
          Copy of <strong>{importedFile}</strong> · Changes won’t sync
        </p>
      )}
      {fileError && (
        <ErrorState
          variant="compact"
          title="Couldn’t read the file"
          description={fileError}
        />
      )}
      <label htmlFor={titleId}>Title</label>
      <input
        id={titleId}
        ref={titleInput}
        className="editor-input"
        value={title}
        disabled={pending}
        onChange={(event) => {
          setFileError('');
          if (!event.target.value && !body) setImportedFile('');
          setTitle(event.target.value);
        }}
      />
      <label htmlFor={bodyId}>Note</label>
      <textarea
        id={bodyId}
        className="editor-input"
        rows={5}
        value={body}
        disabled={pending}
        onChange={(event) => {
          setFileError('');
          if (!event.target.value && !title) setImportedFile('');
          setBody(event.target.value);
        }}
      />
      {save.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t save the note"
          description={userFacingErrorMessage(save.error)}
        />
      )}
      <div className="knowledge-source-search__controls">
        <Button
          variant="primary"
          disabled={!ready}
          onClick={() => save.mutate()}
        >
          {save.isPending ? 'Saving…' : 'Save note'}
        </Button>
        <Button disabled={pending} onClick={() => guard(() => onClose())}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
