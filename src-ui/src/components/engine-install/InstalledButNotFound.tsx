import { openExternalLink } from '../../platform/openExternalLink';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { InfoGlyph } from '../icons/Glyph';
import { PageCallout } from '../PageCallout';
import { SETTINGS_UNREADABLE_LINE } from './LookingForEngine';
import './EngineInstallTerminal.css';

/**
 * The look for the program after a good install could not be made, so nothing
 * says whether it is there. Install is not offered again over a program that may
 * be installed; the one way on is to look again.
 */
export function CouldNotCheckInstall({
  hostName,
  onTryAgain,
  settingsUnreadable,
}: {
  hostName: string;
  onTryAgain: () => void;
  /** Station could not read its own settings, so the look was never made. */
  settingsUnreadable?: boolean;
}) {
  return (
    <div className="engine-install-failure">
      <p role="status">
        {settingsUnreadable ? (
          SETTINGS_UNREADABLE_LINE
        ) : (
          <>
            Station couldn’t check this install on{' '}
            <span className="engine-install__host">{hostName}</span>.
          </>
        )}
      </p>
      <ActionRow
        overflowLabel="More install options"
        primary={
          <Button variant="secondary" onClick={onTryAgain}>
            Try again
          </Button>
        }
      />
    </div>
  );
}

/**
 * The installer finished with a good exit, and when Station looked for the
 * program it was not there yet. Nothing failed, so this is information, with
 * the two things a person can do. Home's engine cards load it only when it is
 * needed, so nobody else's start waits for it.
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
