/** @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { ChatSettingsPanel } from '../components/chat/ChatSettingsPanel';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { chooseOverflow, openOverflow } from './helpers/overflow-menu';

const dismissSummary = vi.fn();
const showSummary = vi.fn();
vi.mock('@kontourai/station-sdk', () => ({
  useDismissSessionSummaryMutation: () => ({ mutate: dismissSummary }),
  useShowSessionSummaryMutation: () => ({ mutate: showSummary }),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate }),
}));

function props() {
  return {
    isOpen: true,
    onClose: vi.fn(),
    chatFontSize: 14,
    setChatFontSize: vi.fn(),
    defaultFontSize: 14,
    showReasoning: false,
    setShowReasoning: vi.fn(),
    showToolDetails: false,
    setShowToolDetails: vi.fn(),
    autoHideEnabled: false,
    setAutoHideEnabled: vi.fn(),
  };
}

describe('ChatSettingsPanel accessibility', () => {
  /**
   * #585 / #2144 slice 6 item B: the "Smooth answer reveal" toggle became a
   * "Answer delivery" control over the two device-local delivery booleans.
   */
  test('saves Return behavior on this device and restores it when the panel reopens', () => {
    deviceSettingsStore.reset('chatReturnBehavior');
    const panel = render(<ChatSettingsPanel {...props()} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Return in chat' }), {
      target: { value: 'newline' },
    });
    expect(deviceSettingsStore.get('chatReturnBehavior')).toBe('newline');
    panel.unmount();
    const reopened = render(<ChatSettingsPanel {...props()} />);
    expect(
      (
        screen.getByRole('combobox', {
          name: 'Return in chat',
        }) as HTMLSelectElement
      ).value,
    ).toBe('newline');
    reopened.unmount();
    deviceSettingsStore.reset('chatReturnBehavior');
  });

  test('persists answer delivery to this device, both ways, and defaults to token', () => {
    deviceSettingsStore.reset('featureSettings');
    const rendered = render(<ChatSettingsPanel {...props()} />);

    const select = screen.getByLabelText(
      'Answer delivery',
    ) as HTMLSelectElement;
    expect(select.value).toBe('token');
    expect([...select.options].map((option) => option.value)).toEqual([
      'token',
      'smooth',
      'buffered',
    ]);

    fireEvent.change(select, { target: { value: 'smooth' } });
    expect(deviceSettingsStore.get('featureSettings').smoothReveal).toBe(true);
    expect(deviceSettingsStore.get('featureSettings').bufferedDelivery).toBe(
      false,
    );
    expect(select.value).toBe('smooth');

    fireEvent.change(select, { target: { value: 'buffered' } });
    expect(deviceSettingsStore.get('featureSettings').smoothReveal).toBe(false);
    expect(deviceSettingsStore.get('featureSettings').bufferedDelivery).toBe(
      true,
    );
    expect(select.value).toBe('buffered');

    fireEvent.change(select, { target: { value: 'token' } });
    expect(deviceSettingsStore.get('featureSettings').smoothReveal).toBe(false);
    expect(deviceSettingsStore.get('featureSettings').bufferedDelivery).toBe(
      false,
    );
    expect(select.value).toBe('token');
    rendered.unmount();
    deviceSettingsStore.reset('featureSettings');
  });

  /**
   * #2144 decision 3: this panel stays a SHORTCUT to the controls someone
   * changes mid-conversation, and links to the rest rather than growing to
   * hold them. The link is asserted through its effect — it closes the panel
   * and navigates — because a link that renders and goes nowhere is exactly
   * the failure a text assertion would miss.
   */
  test('links to the full Chat settings section and closes on the way', () => {
    navigate.mockReset();
    const panelProps = props();
    const rendered = render(<ChatSettingsPanel {...panelProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'More chat settings' }));

    expect(panelProps.onClose).toHaveBeenCalled();
    // The exact deep link, not merely "navigate was called": a link to the
    // section this panel is the shortcut FOR is the whole contract.
    expect(navigate).toHaveBeenCalledWith(
      '/settings?view=chat&highlight=diff-style',
    );
    rendered.unmount();
  });

  test('owns focus, traps both Tab directions, closes on Escape, and restores the trigger', async () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'Settings trigger';
    document.body.append(trigger);
    trigger.focus();
    const panelProps = props();
    const rendered = render(<ChatSettingsPanel {...panelProps} />);
    const dialog = screen.getByRole('dialog', { name: 'Chat settings' });
    expect(document.activeElement).toBe(dialog);

    const first = screen.getByRole('combobox', { name: 'Return in chat' });
    const last = screen.getByRole('button', { name: 'Done' });
    first.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    last.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(panelProps.onClose).toHaveBeenCalledOnce();
    rendered.rerender(<ChatSettingsPanel {...panelProps} isOpen={false} />);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    trigger.remove();
  });

  test('replay controls load only for developer tools and can retry without closing settings', async () => {
    const loadControls = vi.fn(() => {
      throw new Error('Replay controls unavailable');
    });
    vi.doMock('../components/chat/ReplayCaptureControls', loadControls);
    const panelProps = { ...props(), onReplayConversation: vi.fn() };
    try {
      deviceSettingsStore.set('developerToolsEnabled', false);
      const hidden = render(<ChatSettingsPanel {...panelProps} />);
      expect(
        screen.queryByRole('button', { name: 'Step through this chat' }),
      ).toBeNull();
      expect(loadControls).not.toHaveBeenCalled();
      hidden.unmount();

      deviceSettingsStore.set('developerToolsEnabled', true);
      const shown = render(<ChatSettingsPanel {...panelProps} />);
      expect((await screen.findByRole('alert')).textContent).toContain(
        "Couldn't load replay controls.",
      );
      expect(panelProps.onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();

      vi.doUnmock('../components/chat/ReplayCaptureControls');
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(
        await screen.findByRole('button', { name: 'Import replay file…' }),
      ).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: 'Step through this chat' }),
      );
      expect(panelProps.onReplayConversation).toHaveBeenCalledOnce();
      expect(panelProps.onClose).toHaveBeenCalledOnce();
      shown.unmount();
    } finally {
      vi.doUnmock('../components/chat/ReplayCaptureControls');
      deviceSettingsStore.reset('developerToolsEnabled');
    }
  });

  test('dismisses from the non-tabbable overlay without exposing a backdrop button', () => {
    const panelProps = props();
    render(<ChatSettingsPanel {...panelProps} />);
    const overlay = document.querySelector('.chat-settings-overlay');
    expect(overlay).toBeTruthy();
    fireEvent.pointerDown(overlay as Element);
    expect(panelProps.onClose).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole('button', { name: 'Close chat settings' }),
    ).toBeNull();
  });

  // #3310: "Summarize chat" demoted out of the transcript — this panel is
  // the entry point, present only when a conversation is active.
  test('offers Summarize chat for an active conversation and closes after triggering', () => {
    const panelProps = props();
    const onGenerate = vi.fn();
    render(
      <ChatSettingsPanel
        {...panelProps}
        sessionSummary={{
          isGenerating: false,
          onGenerate,
          agentSlug: 'station',
          conversationId: 'c1',
        }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Summarize chat' }));
    expect(onGenerate).toHaveBeenCalledOnce();
    expect(panelProps.onClose).toHaveBeenCalledOnce();
  });

  test('disables the summarize action while generation is in flight', () => {
    const panelProps = props();
    render(
      <ChatSettingsPanel
        {...panelProps}
        sessionSummary={{
          isGenerating: true,
          onGenerate: vi.fn(),
          agentSlug: 'station',
          conversationId: 'c1',
        }}
      />,
    );
    const button = screen.getByRole('button', {
      name: 'Generating summary…',
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  test('dismisses and re-shows a persisted summary without regenerating', () => {
    const panelProps = props();
    dismissSummary.mockClear();
    showSummary.mockClear();
    render(
      <ChatSettingsPanel
        {...panelProps}
        sessionSummary={{
          isGenerating: false,
          onGenerate: vi.fn(),
          agentSlug: 'station',
          conversationId: 'c1',
        }}
      />,
    );
    // #3045: the row shows one labelled action; putting a summary away and
    // bringing it back are the menu's, not two more buttons that wrap.
    const group = screen
      .getByRole('button', { name: 'Summarize chat' })
      .closest('fieldset') as HTMLElement;
    expect(
      [...group.querySelectorAll('button:not([aria-haspopup])')].map(
        (button) => button.textContent,
      ),
    ).toEqual(['Summarize chat']);
    expect(
      screen.queryByRole('button', { name: 'Dismiss summary' }),
    ).toBeNull();

    chooseOverflow('More summary actions', 'Dismiss summary');
    expect(dismissSummary).toHaveBeenCalledWith({
      agentSlug: 'station',
      conversationId: 'c1',
    });
    expect(panelProps.onClose).toHaveBeenCalledOnce();
    chooseOverflow('More summary actions', 'Show dismissed summary');
    expect(showSummary).toHaveBeenCalledWith({
      agentSlug: 'station',
      conversationId: 'c1',
    });
  });

  test('distinguishes account display preferences, device options and server summary actions', () => {
    render(
      <ChatSettingsPanel
        {...props()}
        sessionSummary={{
          isGenerating: false,
          onGenerate: vi.fn(),
          agentSlug: 'station',
          conversationId: 'c1',
        }}
      />,
    );
    expect(
      screen.getByText(
        'Synced to your account when signed in. Some options apply to this device only.',
      ),
    ).toBeTruthy();
    const group = screen
      .getByRole('button', { name: 'Summarize chat' })
      .closest('fieldset') as HTMLElement;
    expect(group.textContent).toContain('Adds a summary above the chat.');
    expect(openOverflow('More summary actions')).toBeTruthy();
  });

  test('renders no session section when no conversation is active', () => {
    render(<ChatSettingsPanel {...props()} />);
    expect(screen.queryByRole('button', { name: 'Summarize chat' })).toBeNull();
  });

  test('keeps each full visible toggle label clickable, described only when it adds detail', () => {
    const panelProps = props();
    render(<ChatSettingsPanel {...panelProps} />);
    // A label that says it all carries no hint restating it.
    const cases = [
      {
        name: 'Show reasoning',
        hint: null,
        setter: panelProps.setShowReasoning,
      },
      {
        name: 'Show tool details',
        hint: null,
        setter: panelProps.setShowToolDetails,
      },
      {
        name: 'Auto-hide dock',
        hint: 'chat-settings-autohide-hint',
        setter: panelProps.setAutoHideEnabled,
      },
    ];
    for (const item of cases) {
      const toggle = screen.getByRole('switch', { name: item.name });
      expect(toggle.getAttribute('aria-describedby')).toBe(item.hint);
      fireEvent.click(screen.getByText(item.name));
      expect(item.setter).toHaveBeenCalledWith(true);
    }
    // Its description is resolved, not merely referenced: an id that names
    // no element describes nothing.
    const autoFloat = screen.getByRole('switch', {
      name: 'Automatically show agent browser sessions',
    });
    const describedBy = autoFloat.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)?.textContent).toMatch(
      /float it over the chat/,
    );
  });
});
