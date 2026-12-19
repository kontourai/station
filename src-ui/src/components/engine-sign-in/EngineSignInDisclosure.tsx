import { useState } from 'react';
import { Button } from '../Button';
import { EngineSignInPanel } from './EngineSignInPanel';

/**
 * The sign-in panel behind one button, for the add flow's "Setup required"
 * result. Nothing is read from the server until the person opens it, so the
 * result itself stays a plain rendering of the add attempt.
 *
 * `pageLevel`: on an engine's own page the button sits beside the page's other
 * actions (Install), so it takes their size rather than the result's small one.
 */
export function EngineSignInDisclosure({
  connectionId,
  engineName,
  onSignedIn,
  pageLevel = false,
}: {
  connectionId: string;
  engineName: string;
  onSignedIn?: () => void;
  pageLevel?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (open)
    return (
      <EngineSignInPanel connectionId={connectionId} onSignedIn={onSignedIn} />
    );
  return (
    <span className="acp-add-dialog__result-action">
      <Button size={pageLevel ? 'md' : 'sm'} onClick={() => setOpen(true)}>
        Sign in to {engineName}
      </Button>
    </span>
  );
}
