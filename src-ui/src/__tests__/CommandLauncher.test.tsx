/**
 * @vitest-environment jsdom
 */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { CommandLauncher } from '../components/chat-dock/CommandLauncher';
import {
  buildCommandLauncherPreview,
  COMMAND_LAUNCHER_SUGGESTIONS,
  submitCommandLauncherIntent,
} from '../components/chat-dock/command-launcher-model';

const context = {
  project: 'Station',
  agent: 'Codex',
  model: 'gpt-5.3-codex',
  mode: 'bottom',
  attachments: ['plan.md', 'screen.png'],
};

afterEach(cleanup);

describe('command launcher preview', () => {
  test('uses current context and explicit unavailable states', () => {
    expect(buildCommandLauncherPreview('  Review this  ', context)).toEqual({
      intent: 'Review this',
      project: 'Station',
      agent: 'Codex',
      model: 'gpt-5.3-codex',
      mode: 'bottom',
      attachments: ['plan.md', 'screen.png'],
      attachmentSummary: '2: plan.md, screen.png',
    });

    expect(
      buildCommandLauncherPreview('Explain', {
        project: null,
        agent: '',
        model: undefined,
        mode: null,
        attachments: [],
      }),
    ).toMatchObject({
      project: 'Project unavailable',
      agent: 'Agent unavailable',
      model: 'Model not reported',
      mode: 'Mode unavailable',
      attachmentSummary: 'None',
    });
  });

  test('submits once through the canonical boundary with current attachments', async () => {
    const handleInputChange = vi.fn();
    const handleSend = vi.fn();
    const attachments = [{ id: 'plan' }, { id: 'screen' }];

    await submitCommandLauncherIntent('  Review this  ', attachments, {
      handleInputChange,
      handleSend,
    });

    expect(handleInputChange).toHaveBeenCalledOnce();
    expect(handleInputChange).toHaveBeenCalledWith('Review this');
    expect(handleSend).toHaveBeenCalledOnce();
    expect(handleSend).toHaveBeenCalledWith('Review this', attachments);
  });
});

describe('CommandLauncher', () => {
  test('suggested and typed intent use the same confirmation callback', async () => {
    const suggestion = COMMAND_LAUNCHER_SUGGESTIONS[1];
    const onConfirm = vi.fn();
    const { unmount } = render(
      <CommandLauncher
        context={context}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: suggestion.label }));
    expect(
      screen.getByRole('region', { name: 'Command preview' }).textContent,
    ).toContain(suggestion.intent);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and send' }));
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith(suggestion.intent),
    );

    onConfirm.mockClear();
    unmount();
    render(
      <CommandLauncher
        context={context}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    fireEvent.change(screen.getByLabelText('What should the agent do?'), {
      target: { value: suggestion.intent },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and send' }));
    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith(suggestion.intent),
    );
  });

  test('dispatches once and closes without waiting for the agent response', () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn(() => new Promise<void>(() => {}));
    render(
      <CommandLauncher
        context={context}
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    );

    fireEvent.change(screen.getByLabelText('What should the agent do?'), {
      target: { value: 'Build the next slice' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and send' }));

    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  test('focus enters the dialog and cancel performs no submission', () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    trigger.focus();
    const onClose = vi.fn();
    const onConfirm = vi.fn();
    render(
      <CommandLauncher
        context={context}
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    );

    expect(document.activeElement).toBe(
      screen.getByLabelText('What should the agent do?'),
    );
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    fireEvent.click(cancel);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    trigger.remove();
  });

  test('closes on a press on the backdrop and on Escape, not on a press inside the dialog', () => {
    const onClose = vi.fn();
    render(
      <CommandLauncher
        context={context}
        onClose={onClose}
        onConfirm={vi.fn()}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Command launcher' });
    fireEvent.pointerDown(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(dialog.closest('.responsive-surface-overlay')!);
    expect(onClose).toHaveBeenCalledOnce();

    fireEvent.keyDown(screen.getByLabelText('What should the agent do?'), {
      key: 'Escape',
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  test('Tab stays inside the dialog: the last control wraps to the first', () => {
    render(
      <CommandLauncher
        context={context}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Command launcher' });
    const close = screen.getByRole('button', {
      name: 'Close command launcher',
    });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const confirm = screen.getByRole('button', { name: 'Confirm and send' });
    expect(dialog.contains(close)).toBe(true);
    // Confirm is disabled until an intent is typed, so Cancel is the last stop.
    cancel.focus();
    fireEvent.keyDown(cancel, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(cancel);
    expect(confirm).toHaveProperty('disabled', true);
  });

  /**
   * archive#1206 gap 3. This surface hand-rolled the same
   * `if (returnFocus?.isConnected) returnFocus.focus` as the shared frame and
   * imports only `ResponsiveDialogCloseButton`, so #1187's fix never reached it
   * — a trigger removed while the launcher is open still dropped focus to
   * `<body>`. It now goes through `@kontourai/station-shared/return-focus`, so it inherits the
   * ancestor fallback along with everything else.
   */
  test('restores to the nearest surviving ancestor when the trigger is gone', async () => {
    const list = document.createElement('div');
    const row = document.createElement('div');
    const trigger = document.createElement('button');
    row.append(trigger);
    list.append(row);
    document.body.append(list);
    trigger.focus();

    const view = render(
      <CommandLauncher
        context={context}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );
    row.remove();

    // The parent closes the dialog by unmounting it; focus then goes to the
    // nearest surviving ancestor of the trigger.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    view.unmount();

    await waitFor(() => expect(document.activeElement).toBe(list));
    expect(document.activeElement).not.toBe(document.body);
    expect(list.getAttribute('tabindex')).toBe('-1');
    list.remove();
  });
});
