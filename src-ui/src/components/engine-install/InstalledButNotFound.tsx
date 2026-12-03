import { openExternalLink } from '../../platform/openExternalLink';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { InfoGlyph } from '../icons/Glyph';
import { PageCallout } from '../PageCallout';
import './EngineInstallTerminal.css';

/**
 * What the status line says while Station looks for the program after a good
 * install. The notice below shows only once that look has ended, so a program
 * that is found never sees it flash by.
 */
export function LookingForEngine({
  engineName,
  hostName,
  className,
}: {
  engineName: string;
  hostName: string;
  className?: string;
}) {
  return (
    <p role="status" className={className}>
      Installer finished. Looking for {engineName} on {hostName}…
    </p>
  );
}

/**
 * The installer finished with a good exit, and when Station looked for the
 * program it was not there yet. Nothing failed, so this is information, with
 * the two things a person can do. It is small and has no terminal in it, so
 * Home's engine cards can show it without loading the installer's own view.
 */
export function InstalledButNotFound({
  engineName,
  hostName,
  docsUrl,
  onCheckAgain,
}: {
  engineName: string;
  hostName: string;
  docsUrl: string | undefined;
  onCheckAgain: () => void;
}) {
  return (
    <div className="engine-install-failure">
      <PageCallout
        calloutId="engine-install-not-found"
        tone="info"
        role="status"
        icon={<InfoGlyph />}
        ariaLabel="Installed but not found"
        title={`The installer finished, but Station doesn’t see ${engineName} on ${hostName} yet.`}
      >
        Check again; if it still isn’t found, restart Station.
      </PageCallout>
      <ActionRow
        overflowLabel="More install options"
        primary={
          <Button variant="primary" onClick={onCheckAgain}>
            Check again
          </Button>
        }
        secondary={
          docsUrl ? (
            <Button onClick={() => void openExternalLink(docsUrl)}>
              Install guide
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
