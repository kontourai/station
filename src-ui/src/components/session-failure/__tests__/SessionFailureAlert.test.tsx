/**
 * @vitest-environment jsdom
 *
 * archive#3213: the ONE failure banner, proven to be the one both surfaces
 * render. The session detail's own markup was lifted into this component when
 * the chat dock became a second consumer — a parallel banner with the same
 * words is how two surfaces come to describe one failure differently.
 */

import {
  AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE,
  AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
} from '@kontourai/station-contracts/managed-model-binding';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { SessionDetailErrors } from '../../session-detail/SessionDetailErrors';
import { SessionFailureAlert } from '../SessionFailureAlert';

/** The banner's shared ErrorState parts (#6208): its title and its cause. */
function parts(banner: HTMLElement) {
  return {
    alert: within(banner).getByRole('alert'),
    title: banner.querySelector('.empty__label')?.textContent,
    cause: banner.querySelector('.session-failure__cause')?.textContent,
  };
}

describe('SessionFailureAlert', () => {
  test('renders nothing when nothing failed', () => {
    const { container } = render(<SessionFailureAlert failureText={null} />);
    expect(container.innerHTML).toBe('');
  });

  test('announces the cause as an alert, in the shared copy shape — quoted verbatim, because it carries real content', () => {
    // The banner's contract is to QUOTE the recorded cause (archive#3213) —
    // rewriting a cause that names a host would attribute a meaning its
    // producer never stated (see archive#3299's narrow exception below).
    render(<SessionFailureAlert failureText="ECONNREFUSED host:8443" />);

    const banner = screen.getByTestId('session-failure');
    const { alert, title, cause } = parts(banner);
    // #6208: rendered through the shared ErrorState, which owns the role.
    expect(alert.classList.contains('error-state')).toBe(true);
    expect(title).toBe('Failed');
    expect(cause).toBe('ECONNREFUSED host:8443');
    expect(banner.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });

  test('station#3299: a browser-internal stream exception never reaches the banner verbatim', () => {
    // The one rewrite: this cause's entire content is a JS API name plus a
    // parser state — nothing a user can act on — so the banner prints the
    // same product sentence the transcript's error card uses for the shape.
    render(
      <SessionFailureAlert failureText="Failed to execute 'close' on 'ReadableStreamDefaultController': Unexpected end of JSON input" />,
    );

    const banner = screen.getByTestId('session-failure');
    expect(banner.textContent).not.toContain('ReadableStreamDefaultController');
    expect(banner.textContent).not.toContain("Failed to execute 'close'");
    expect(parts(banner).title).toBe('Failed');
    expect(parts(banner).cause).not.toBe('');
  });

  test('an unrecognized cause still renders verbatim — nothing is ever swallowed', () => {
    render(
      <SessionFailureAlert failureText="Session process exited with code 137" />,
    );

    expect(parts(screen.getByTestId('session-failure')).cause).toBe(
      'Session process exited with code 137',
    );
  });

  test('the note is opt-in, so a surface that cannot promise a next step says nothing', () => {
    const { rerender } = render(<SessionFailureAlert failureText="boom" />);
    expect(
      screen
        .getByTestId('session-failure')
        .querySelector('.session-failure__note'),
    ).toBeNull();

    rerender(<SessionFailureAlert failureText="boom" note="carry on" />);
    expect(screen.getByText('carry on')).toBeTruthy();
  });

  test('the test id is per-surface, because the dock is mounted over the detail', () => {
    render(<SessionFailureAlert failureText="boom" testId="dock-failure" />);

    expect(screen.getByTestId('dock-failure')).toBeTruthy();
    expect(screen.queryByTestId('session-failure')).toBeNull();
  });

  test('a host className is placement only — the banner keeps its own class', () => {
    render(<SessionFailureAlert failureText="boom" className="host-inset" />);

    const banner = screen.getByTestId('session-failure');
    expect(banner.classList.contains('session-failure')).toBe(true);
    expect(banner.classList.contains('host-inset')).toBe(true);
  });
});

describe('the session detail renders that same component', () => {
  test('its failure banner is the shared one, not a local copy', async () => {
    render(
      <SessionDetailErrors failureText="ECONNREFUSED api.example.com:443" />,
    );

    const banner = await screen.findByTestId('session-failure');
    expect(banner.classList.contains('session-failure')).toBe(true);
    expect(parts(banner).title).toBe('Failed');
    expect(parts(banner).cause).toBe('ECONNREFUSED api.example.com:443');
    // The detail hides its composer for a terminal session, so it must not
    // carry the dock's "you can continue" note.
    expect(banner.querySelector('.session-failure__note')).toBeNull();
  });

  test('a dismissed-failure mutation uses safe Station copy', () => {
    render(
      <SessionDetailErrors
        failureText="Recorded failure"
        dismissFailureError={new Error('internal_machine_code')}
      />,
    );

    expect(screen.getByTestId('session-failure')).toBeTruthy();
    // #6208: the acknowledgement failure is the shared ErrorState too.
    const failure = screen.getByText('Try again in a moment.');
    expect(
      failure.closest('[role="alert"]')?.classList.contains('error-state'),
    ).toBe(true);
    expect(screen.queryByText('internal_machine_code')).toBeNull();
  });
});

// One fixture per server sentence: the provider service's ("application
// default") and an unbound agent's ("explicit default"), each as the
// station-agent relay records it.
const AMBIGUITY_CASES = [
  ['the provider service', AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE],
  ['an unbound agent', AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE],
] as const;

describe.each(AMBIGUITY_CASES)(
  'SessionFailureAlert: a turn refused by %s (slice 0.17)',
  (_source, message) => {
    const raw = `Station agent did not accept the task turn: ${message}`;

    test('reads in plain words, with the recorded text only under Details', () => {
      render(<SessionFailureAlert failureText={raw} />);

      const banner = screen.getByTestId('session-failure');
      expect(parts(banner).title).toContain(
        'Couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
      );
      const details = banner.querySelector('details');
      expect(details?.textContent).toContain(raw);
      const outside = banner.cloneNode(true) as HTMLElement;
      outside.querySelector('details')?.remove();
      expect(outside.textContent).not.toContain(message);
    });

    test('Details starts closed, so the recorded text waits to be asked for', () => {
      render(<SessionFailureAlert failureText={raw} />);

      const details = screen
        .getByTestId('session-failure')
        .querySelector('details');
      expect(details).not.toBeNull();
      expect(details?.open).toBe(false);
      expect(details?.hasAttribute('open')).toBe(false);
    });
  },
);

test('provider owner guidance sits on its own line under the sentence while Details is closed', async () => {
  render(
    <SessionFailureAlert
      failureText="A recorded detail"
      failureCode="model_provider_ambiguous"
    />,
  );
  const guidance = await screen.findByText(
    'Ask the Station owner to turn one off.',
  );
  const banner = screen.getByTestId('session-failure');
  expect(banner.contains(guidance)).toBe(true);
  expect(guidance.closest('details')).toBeNull();
  // #6208: the sentence is the ErrorState title; the guidance is the line
  // under it, not part of the sentence.
  expect(guidance.closest('.empty__description')).not.toBeNull();
  expect(guidance.closest('.empty__label')).toBeNull();
  expect(parts(banner).title).toContain(
    'Couldn’t start: more than one provider',
  );
  expect(
    screen.getByTestId('session-failure').querySelector('details')?.open,
  ).toBe(false);
});
