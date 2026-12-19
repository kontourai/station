// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, test, vi } from 'vitest';
import type { DockShellChrome } from '../../../hooks/useDockShellChrome';

vi.mock('../../../hooks/useKeyboardShortcut', () => ({
  useShortcutDisplay: () => '',
  useShortcutDisplayLookup: () => () => '',
}));

import { NavigationProvider } from '../../../contexts/NavigationContext';
import { ChatWorkspaceHeader } from '../ChatWorkspaceHeader';

function renderHeader(
  chrome: Partial<DockShellChrome> & { isDockOpen: boolean },
) {
  const fullChrome = {
    canMaximize: true,
    isDockMaximized: false,
    availableDockSlotPlacements: ['bottom'],
    effectiveDockSlotPlacement: 'bottom',
    toggleDockMaximize: vi.fn(),
    setRegionOpen: vi.fn(),
    ...chrome,
  } as unknown as DockShellChrome;
  render(
    <ChatWorkspaceHeader
      chrome={fullChrome}
      title="A chat"
      isMobile={false}
      fullscreen={false}
      paletteAnchor={createRef()}
      inbox={{
        column: true,
        open: false,
        needsYou: 0,
        working: 0,
        unread: 0,
        trigger: createRef(),
        onToggle: vi.fn(),
      }}
      actions={[]}
    />,
  );
  return fullChrome;
}

// The dock toggle's chevron points the way the dock will move: toward its
// edge while open, back out of it while collapsed (CSS turns it on
// the button's `data-placement` and `data-collapsed`).
describe('ChatWorkspaceHeader dock toggle', () => {
  test('an open dock offers Hide chat with the chevron unflipped', () => {
    const chrome = renderHeader({ isDockOpen: true });
    const toggle = screen.getByRole('button', { name: 'Hide chat' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.hasAttribute('data-collapsed')).toBe(false);
    expect(toggle.getAttribute('data-placement')).toBe('bottom');
    fireEvent.click(toggle);
    expect(chrome.setRegionOpen).toHaveBeenCalledWith(false);
  });

  test('a collapsed dock offers Show chat with the chevron flipped', () => {
    const chrome = renderHeader({ isDockOpen: false });
    const toggle = screen.getByRole('button', { name: 'Show chat' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.hasAttribute('data-collapsed')).toBe(true);
    fireEvent.click(toggle);
    expect(chrome.setRegionOpen).toHaveBeenCalledWith(true);
  });

  test('renders a one-tap Coding layout button when provided', () => {
    const onSelect = vi.fn();
    const fullChrome = {
      canMaximize: true,
      isDockMaximized: false,
      availableDockSlotPlacements: ['bottom'],
      effectiveDockSlotPlacement: 'bottom',
      toggleDockMaximize: vi.fn(),
      setRegionOpen: vi.fn(),
      isDockOpen: true,
    } as unknown as DockShellChrome;
    render(
      <ChatWorkspaceHeader
        chrome={fullChrome}
        title="A chat"
        isMobile={false}
        fullscreen={false}
        paletteAnchor={createRef()}
        inbox={{
          column: true,
          open: false,
          needsYou: 0,
          working: 0,
          unread: 0,
          trigger: createRef(),
          onToggle: vi.fn(),
        }}
        codingLayout={{ label: 'Open in Coding', onSelect }}
        actions={[]}
      />,
    );
    const codingButton = screen.getByRole('button', {
      name: 'Open in Coding',
    });
    fireEvent.click(codingButton);
    expect(onSelect).toHaveBeenCalledOnce();
  });
});

describe('ChatWorkspaceHeader automation tag', () => {
  test('a chat an automation owns is tagged beside its title, linking to it', () => {
    window.history.replaceState(null, '', '/');
    render(
      <NavigationProvider>
        <ChatWorkspaceHeader
          chrome={
            {
              canMaximize: false,
              isDockOpen: true,
              availableDockSlotPlacements: [],
              setRegionOpen: vi.fn(),
            } as unknown as DockShellChrome
          }
          title="Stale pull requests"
          automation={{
            name: 'stale-pull-requests',
            label: 'Stale pull requests',
          }}
          isMobile={false}
          fullscreen={false}
          paletteAnchor={createRef()}
          actions={[]}
        />
      </NavigationProvider>,
    );
    const tag = screen.getByRole('button', {
      name: 'Automation: Stale pull requests',
    });
    expect(tag.closest('.chat-workspace-header__title-zone')).not.toBeNull();
    fireEvent.click(tag);
    expect(window.location.pathname).toBe('/automations/stale-pull-requests');
    window.history.replaceState(null, '', '/');
  });
});
