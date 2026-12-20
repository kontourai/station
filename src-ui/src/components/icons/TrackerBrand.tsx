import './TrackerBrand.css';

type Tracker = 'GitHub' | 'Linear' | 'Jira';

export function trackerFromUrl(value: string): Tracker | undefined {
  try {
    const { protocol, hostname, port, username, password, pathname } = new URL(
      value,
    );
    if (protocol !== 'https:' || port || username || password) return;
    if (hostname === 'github.com') return 'GitHub';
    if (hostname === 'linear.app' && /^\/[^/]+\/issue\/[^/]+/.test(pathname))
      return 'Linear';
    if (
      /^[a-z0-9-]+\.atlassian\.net$/.test(hostname) &&
      /^\/(?:jira\/[^?]*\/issues|browse)\/[a-z][a-z0-9_]*-\d+/i.test(pathname)
    )
      return 'Jira';
  } catch {
    // A plain reference can be displayed without a vendor mark.
  }
}

export function TrackerBrand({
  name,
  markOnly = false,
}: {
  name: Tracker;
  markOnly?: boolean;
}) {
  return (
    <span className="tracker-brand">
      <span
        aria-hidden="true"
        className="tracker-brand__mark"
        data-tracker={name}
      />
      {!markOnly && name}
    </span>
  );
}
