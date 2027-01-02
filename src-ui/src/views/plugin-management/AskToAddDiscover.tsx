import { useState } from 'react';
import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';
import { Empty } from '../../components/state';
import { loadAskToAddPluginModal } from './loadAskToAddPluginModal';

/**
 * Discover for a person who is not the operator: the catalogue is the
 * operator's to browse and install from, so the page says who adds apps and
 * offers "Ask to add".
 */
export function AskToAddDiscover() {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  return (
    <>
      <Empty
        variant="prominent"
        label="This Station's operator adds apps"
        description={
          sent ??
          "Ask them for an app you'd like. They'll see your request and can review it."
        }
        action={
          <Button variant="primary" onClick={() => setOpen(true)}>
            Ask to add
          </Button>
        }
      />
      {open && (
        <LazyBoundary
          load={loadAskToAddPluginModal}
          componentProps={{ onClose: () => setOpen(false), onSent: setSent }}
          opens={{ title: 'Ask to add an app', closeLabel: 'Close ask to add' }}
        />
      )}
    </>
  );
}
