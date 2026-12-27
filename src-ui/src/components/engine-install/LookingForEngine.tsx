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
      Installer finished. Looking for {engineName} on{' '}
      <span className="engine-install__host">{hostName}</span>…
    </p>
  );
}

/**
 * What Home says when the host could not read its own saved settings and earlier
 * reads are still stuck: nothing says the program is missing, and looking again
 * waits on the same settings.
 */
export const SETTINGS_UNREADABLE_LINE =
  'Station couldn’t read its engine settings. Restart Station if this keeps happening.';
