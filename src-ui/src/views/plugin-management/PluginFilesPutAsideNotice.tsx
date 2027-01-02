import { useDeletePluginFilesPutAsideMutation } from '@kontourai/station-sdk';
import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { userFacingErrorMessage } from '../../utils/errorText';
import { formatBytes } from '../../utils/formatBytes';
import type { Plugin } from './types';

type FilesPutAside = NonNullable<Plugin['filesPutAside']>;

/** What a change to this app put aside stays until a person deletes it. */
export function PluginFilesPutAsideNotice({
  plugin: { name, filesPutAside },
}: {
  plugin: Pick<Plugin, 'name' | 'filesPutAside'>;
}) {
  return filesPutAside ? (
    <EarlierFiles name={name} filesPutAside={filesPutAside} />
  ) : null;
}

function EarlierFiles({
  name,
  filesPutAside,
}: {
  name: string;
  filesPutAside: FilesPutAside;
}) {
  const remove = useDeletePluginFilesPutAsideMutation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setOpen(false);
    remove.reset();
  };
  return (
    <section
      className="plugins__message plugins__put-aside"
      aria-label="Earlier files"
    >
      <span>
        Earlier files of this app are kept in{' '}
        <code>{filesPutAside.folder}</code> ({formatBytes(filesPutAside.bytes)}
        ).
      </span>
      <Button
        onClick={(event) => {
          trigger.current = event.currentTarget;
          setOpen(true);
        }}
      >
        Delete them
      </Button>
      <ConfirmModal
        isOpen={open}
        title="Delete the earlier files?"
        message="The app itself stays as it is. If you changed its files by hand before an update, your changes are only in this folder."
        confirmLabel="Delete"
        variant="danger"
        returnFocusTarget={trigger.current}
        pending={remove.isPending}
        error={remove.error ? userFacingErrorMessage(remove.error) : null}
        onCancel={close}
        onConfirm={() => remove.mutate(name, { onSuccess: close })}
      />
    </section>
  );
}
