import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  checkoutDestinations,
  openCheckout,
} from '../../platform/native/checkoutOpen';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { ActionOverflowMenu } from '../ActionOverflowMenu';
import { Button } from '../Button';
import { ArrowDownGlyph, CodeGlyph, FolderGlyph } from '../icons/Glyph';
import { ErrorState } from '../state';
import type { ChatInspectorData } from './ChatInspectorDetails';

export function ChatInspectorOpenIn({
  data,
  folder,
  onOpenFiles,
}: {
  data: ChatInspectorData;
  folder: string;
  onOpenFiles: () => void;
}) {
  const { isDesktop, isTauri } = usePlatformProfile();
  const scope = data.requestScope;
  const native =
    isDesktop && isTauri && !!data.accountScope && !!scope?.isCurrent();
  const choices = useQuery({
    queryKey: ['checkout-destinations', data.apiBase, scope?.authorityKey],
    queryFn: () => checkoutDestinations(data.apiBase),
    enabled: native,
    retry: false,
    staleTime: 30_000,
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const destinations = native ? choices.data : undefined;
  if (!destinations?.length)
    return (
      <Button size="sm" variant="ghost" onClick={onOpenFiles}>
        Open files
      </Button>
    );
  async function open(id: string) {
    if (busy || !scope?.isCurrent()) return;
    setFailed(false);
    setBusy(true);
    try {
      await openCheckout(data.apiBase, folder, id);
    } catch {
      setFailed(true);
      void choices.refetch();
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <ActionOverflowMenu
        label="Open in"
        triggerText="Open in"
        triggerGlyph={<ArrowDownGlyph />}
        disabled={busy}
        actions={[
          {
            key: 'station',
            label: 'Files in Station',
            glyph: <FolderGlyph />,
            onSelect: onOpenFiles,
          },
          ...destinations.map(({ id, label }) => ({
            key: id,
            label,
            glyph: id === 'files' ? <FolderGlyph /> : <CodeGlyph />,
            onSelect: () => void open(id),
          })),
        ]}
      />
      {failed && (
        <ErrorState
          variant="compact"
          title="Couldn’t open this folder"
          description="Try another app."
        />
      )}
    </>
  );
}
