// Chrome serializes this function into the meeting tab's isolated world.
// Only a service name crosses the tab boundary. A lobby lacks a leave control.
export function detectCall() {
  const host = location.hostname;
  const known = {
    'meet.google.com': 'Google Meet',
    'teams.microsoft.com': 'Teams',
    'teams.live.com': 'Teams',
    'teams.cloud.microsoft': 'Teams',
    'app.slack.com': 'Slack',
    'discord.com': 'Discord',
  };
  const service =
    known[host] ??
    (host === 'zoom.us' || host.endsWith('.zoom.us')
      ? 'Zoom'
      : host.endsWith('.webex.com')
        ? 'Webex'
        : null);
  if (!service) return null;
  const controls = document.querySelectorAll('button, [role="button"]');
  for (const button of controls) {
    if (
      button.closest('[hidden],[aria-hidden="true"]') ||
      button.hasAttribute('disabled') ||
      !button.getClientRects().length
    )
      continue;
    const label =
      button.getAttribute('aria-label') ||
      button.getAttribute('title') ||
      button.textContent ||
      '';
    const leave =
      /^(leave (call|meeting|huddle|conference)|hang up|end (call|meeting))(\b|$)/i.test(
        label.trim(),
      ) ||
      (service === 'Discord' && /^disconnect$/i.test(label.trim()));
    if (
      leave ||
      (service === 'Teams' && button.id === 'hangup-button') ||
      (service === 'Zoom' &&
        button.closest(
          '.footer__leave-btn-container, .leave-meeting-options',
        )) ||
      (service === 'Google Meet' &&
        button.querySelector('[data-icon-name="call_end"]'))
    )
      return service;
  }
  return null;
}
