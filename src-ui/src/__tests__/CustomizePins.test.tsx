/**
 * @vitest-environment jsdom
 */

/**
 * Pinning from the Customize page (`navigation-08` change 5, `navigation-09`
 * change 3): a Pin on every landing card, and a pin glyph on a pinned item in
 * the page's list. The pins are held in the real account-preference
 * projection, so a press changes what the next render reads.
 */
import type {
  AccountPreferences,
  AccountPreferencesPatch,
} from '@kontourai/station-contracts/account-preferences';
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useCallback, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const read = { data: [], isSuccess: true, isError: false };
vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: () => ({ data: [] }),
  useSkillsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => read,
  useEngineConnectionsQuery: () => read,
  useIntegrationsQuery: () => read,
  useGlobalKnowledgeStatusQuery: () => ({ data: undefined }),
  useRecordNewChatDefaultMutation: () => ({ mutate: vi.fn() }),
  useModelPickerCatalogQuery: () => ({ data: undefined, isLoading: false }),
  useACPConnectionsQuery: () => ({ data: [] }),
  useReconnectACPConnectionMutation: () => ({ mutate: vi.fn() }),
  useReconnectIntegrationMutation: () => ({ mutate: vi.fn() }),
  useTestModelConnectionMutation: () => ({ mutate: vi.fn() }),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  telemetry: { track: vi.fn() },
}));
vi.mock('../hooks/useManagedEngines', () => ({
  useManagedEngineStateFor: () => () => null,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
  useAgentsLoaded: () => true,
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => undefined }));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: '' }),
}));
vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({ namespace: null }),
}));
vi.mock('../hooks/useActiveChatSessions', () => ({
  useLaunchChat: () => vi.fn(),
}));
vi.mock('../components/project-sidebar/quietSidebarPreview', () => ({
  useQuietSidebarPreview: () => false,
}));
vi.mock('../views/connections-hub/connection-section-signals', () => ({
  useConnectionSectionSignals: () => ({
    count: () => null,
    problems: () => [],
    needsAttention: () => false,
  }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
  useNavigationActions: () => ({ setDockState: vi.fn() }),
}));

import { PAGE_HEADER_CLASS } from '../components/page-frame';
import { PinAnnouncer } from '../components/project-sidebar/pinAnnouncer';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';
import { applyAccountPreferencePatch } from '../lib/account-preference-values';
import { CustomizeLanding } from '../views/customize/CustomizeLanding';
import { CustomizeNav } from '../views/customize/CustomizeNav';
import UnpinHeaderAction from '../views/customize/UnpinHeaderAction';

/** How the next writes end: confirmed, failed, or held for the test to confirm. */
const writes: { mode: 'ok' | 'fail' | 'hold'; held: Array<() => void> } = {
  mode: 'ok',
  held: [],
};

const saved: AccountPreferencesPatch[] = [];

function Account({
  pins,
  status = 'account',
  refused = false,
  children,
}: {
  /** `undefined`: a Station too old to store pins leaves the field out. */
  pins: string[] | undefined;
  status?: 'account' | 'device' | 'error';
  /** The Station refused a pin operation as one it does not know. */
  refused?: boolean;
  children: ReactNode;
}) {
  const [values, setValues] = useState<AccountPreferences>(
    pins === undefined ? {} : { customizePins: pins },
  );
  const save = useCallback(
    (
      patch: AccountPreferencesPatch,
      _onlyMissing?: boolean,
      onResult?: (saved: boolean) => void,
    ) => {
      saved.push(patch);
      // A confirmed write changes what is shown and then says so; a failed one
      // changes nothing; a held one waits for the test to release it.
      if (writes.mode === 'fail') {
        onResult?.(false);
        return;
      }
      const release = () => {
        setValues((current) => applyAccountPreferencePatch(current, patch));
        onResult?.(true);
      };
      if (writes.mode === 'hold') writes.held.push(release);
      else release();
    },
    [],
  );
  return (
    <AccountPreferencesContext.Provider
      value={{
        status,
        saving: false,
        retrying: false,
        waitingForConnection: false,
        error: false,
        conflict: false,
        pinsRefused: refused,
        data: status === 'account' ? { schemaVersion: 1, values } : undefined,
        save,
        retry: () => {},
      }}
    >
      {children}
    </AccountPreferencesContext.Provider>
  );
}

beforeEach(() => {
  saved.length = 0;
  writes.mode = 'ok';
  writes.held.length = 0;
});
afterEach(cleanup);

const ITEMS = [
  'Agents',
  'Skills',
  'Engines',
  'Providers',
  'Tools',
  'Knowledge',
];
const pinButton = (name: string) =>
  screen.getByRole('button', { name: `Pin ${name} to sidebar` });

describe('the Customize landing’s Pin', () => {
  test('is on every card, in the card’s corner and outside its link', () => {
    render(
      <Account pins={[]}>
        <CustomizeLanding />
      </Account>,
    );
    for (const name of ITEMS) {
      const button = pinButton(name);
      expect(button.getAttribute('aria-pressed')).toBe('false');
      const card = button.closest('li') as HTMLElement;
      expect(
        within(card).getByRole('heading', { level: 3 }).textContent,
      ).toContain(name);
      // The heading's link and the Pin are two controls.
      expect(button.closest('h3')).toBeNull();
    }
    expect(screen.getAllByRole('button', { name: /to sidebar$/ })).toHaveLength(
      6,
    );
  });

  test('pins an item with Enter, then unpins it with Space, from the keyboard alone', async () => {
    const user = userEvent.setup();
    render(
      <Account pins={['tools']}>
        <CustomizeLanding />
      </Account>,
    );
    expect(pinButton('Tools').getAttribute('aria-pressed')).toBe('true');
    pinButton('Providers').focus();
    await user.keyboard('{Enter}');
    // One operation, never the list: the Station puts it last.
    expect(saved).toEqual([{ customizePinOp: { op: 'pin', id: 'providers' } }]);
    expect(pinButton('Providers').getAttribute('aria-pressed')).toBe('true');
    // The name does not change with the state; only aria-pressed does.
    await user.keyboard(' ');
    expect(saved[1]).toEqual({
      customizePinOp: { op: 'unpin', id: 'providers' },
    });
    expect(pinButton('Providers').getAttribute('aria-pressed')).toBe('false');
  });

  test('never sends the list it last read, so a device that is behind cannot erase another device’s pins', async () => {
    const user = userEvent.setup();
    // This device still shows only Tools; other devices have pinned more since.
    render(
      <Account pins={['tools']}>
        <CustomizeLanding />
      </Account>,
    );
    await user.click(pinButton('Engines'));
    await user.click(pinButton('Tools'));
    expect(saved).toEqual([
      { customizePinOp: { op: 'pin', id: 'engines' } },
      { customizePinOp: { op: 'unpin', id: 'tools' } },
    ]);
    for (const patch of saved)
      expect(patch).not.toHaveProperty('customizePins');
  });

  const FULL = Array.from({ length: 32 }, (_, i) => `item-${i}`);

  test.each([
    [
      'no signed-in person',
      { pins: [] as string[] | undefined, status: 'device' as const },
      "Pins are saved to your account, and this device isn't signed in to one.",
    ],
    [
      'preferences that did not load',
      { pins: [] as string[] | undefined, status: 'error' as const },
      "Couldn't load your account preferences, so pins can't be changed right now.",
    ],
    [
      'a Station too old to save pins',
      { pins: undefined, status: 'account' as const },
      "This Station can't save pins yet.",
    ],
    [
      'a full list',
      { pins: FULL, status: 'account' as const },
      'You can pin up to 32 items. Unpin one to pin this.',
    ],
  ])(
    'stays on the card and keyboard-focusable when unavailable for %s, and gives that reason',
    async (_name, account, reason) => {
      const user = userEvent.setup();
      render(
        <Account pins={account.pins} status={account.status}>
          <CustomizeLanding />
        </Account>,
      );
      const button = pinButton('Engines') as HTMLButtonElement;
      // Not natively disabled: a disabled button cannot be reached by Tab.
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).toBe('true');
      // A natively disabled button refuses focus; this one takes it.
      button.focus();
      expect(document.activeElement).toBe(button);
      // The reason is the accessible description and the tooltip's text.
      const tooltip = screen.getAllByRole('tooltip')[2];
      expect(button.getAttribute('aria-describedby')).toBe(tooltip.id);
      expect(tooltip.textContent).toBe(reason);
      await user.click(button);
      await user.keyboard('{Enter}');
      expect(saved).toEqual([]);
    },
  );

  test('a Station that refused a pin operation as unknown says it cannot save pins, though it answered with a list', async () => {
    const user = userEvent.setup();
    render(
      <Account pins={['tools']} refused>
        <CustomizeLanding />
      </Account>,
    );
    const button = pinButton('Engines');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(
      document.getElementById(button.getAttribute('aria-describedby') ?? '')
        ?.textContent,
    ).toBe("This Station can't save pins yet.");
    await user.click(button);
    expect(saved).toEqual([]);
    // A pinned card is the same control, now an Unpin: unavailable too, and it
    // does not unpin.
    const pinnedCard = pinButton('Tools');
    expect(pinnedCard.getAttribute('aria-pressed')).toBe('true');
    expect(pinnedCard.getAttribute('aria-disabled')).toBe('true');
    await user.click(pinnedCard);
    expect(saved).toEqual([]);
    expect(pinButton('Tools').getAttribute('aria-pressed')).toBe('true');
  });

  test('a full list still lets a pinned item be unpinned, and keeps ids this client cannot show', async () => {
    const user = userEvent.setup();
    render(
      <Account pins={[...FULL.slice(0, 31), 'tools']}>
        <CustomizeLanding />
      </Account>,
    );
    expect(pinButton('Tools').getAttribute('aria-disabled')).toBeNull();
    expect(pinButton('Engines').getAttribute('aria-disabled')).toBe('true');
    await user.click(pinButton('Tools'));
    expect(saved).toEqual([{ customizePinOp: { op: 'unpin', id: 'tools' } }]);
    // The room it made is room to pin another, and the 31 stored ids stay.
    expect(pinButton('Engines').getAttribute('aria-disabled')).toBeNull();
    await user.click(pinButton('Engines'));
    expect(saved[1]).toEqual({ customizePinOp: { op: 'pin', id: 'engines' } });
  });

  test('an available Pin has no tooltip and no description', () => {
    render(
      <Account pins={[]}>
        <CustomizeLanding />
      </Account>,
    );
    expect(screen.queryAllByRole('tooltip')).toEqual([]);
    expect(pinButton('Engines').getAttribute('aria-describedby')).toBeNull();
  });
});

describe('the Customize list marks a pinned item', () => {
  test('with a pin glyph and the word “pinned” for assistive technology', () => {
    render(
      <Account pins={['providers']}>
        <CustomizeNav activeId="customize" />
      </Account>,
    );
    const pinned = screen.getByRole('link', { name: /^Providers, pinned/ });
    expect(pinned.querySelector('.customize-item__pin svg')).not.toBeNull();
    const other = screen.getByRole('link', { name: 'Tools' });
    expect(other.querySelector('.customize-item__pin')).toBeNull();
  });
});

describe('the header’s Unpin from sidebar', () => {
  test('is drawn for a pinned item and unpins it', async () => {
    const user = userEvent.setup();
    render(
      <Account pins={['providers', 'tools']}>
        <UnpinHeaderAction id="providers" />
      </Account>,
    );
    await user.click(
      screen.getByRole('button', { name: 'Unpin from sidebar' }),
    );
    expect(saved).toEqual([
      { customizePinOp: { op: 'unpin', id: 'providers' } },
    ]);
  });

  test('moves focus to the page heading and announces it, as the button leaves', async () => {
    const user = userEvent.setup();
    render(
      <Account pins={['providers']}>
        <div className={PAGE_HEADER_CLASS}>
          <h1>Providers</h1>
          <UnpinHeaderAction id="providers" />
        </div>
        <PinAnnouncer />
      </Account>,
    );
    await user.click(
      screen.getByRole('button', { name: 'Unpin from sidebar' }),
    );
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: 'Providers' }),
    );
    expect(screen.getByRole('status').textContent?.trim()).toBe(
      'Providers unpinned',
    );
    // The button is gone with the pin, and focus did not go with it.
    expect(
      screen.queryByRole('button', { name: 'Unpin from sidebar' }),
    ).toBeNull();
  });

  test('stays, focusable and aria-disabled with the reason, when pins cannot be changed, and pressing it does nothing', async () => {
    const user = userEvent.setup();
    render(
      <Account pins={['providers']} refused>
        <div className={PAGE_HEADER_CLASS}>
          <h1>Providers</h1>
          <UnpinHeaderAction id="providers" />
        </div>
        <PinAnnouncer />
      </Account>,
    );
    const quiet = screen.getByRole('status').textContent;
    const button = screen.getByRole('button', { name: 'Unpin from sidebar' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect((button as HTMLButtonElement).disabled).toBe(false);
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(
      document.getElementById(button.getAttribute('aria-describedby') ?? '')
        ?.textContent,
    ).toBe("This Station can't save pins yet.");
    await user.click(button);
    await user.keyboard('{Enter}');
    // No write, no focus move, no announcement; the button is still there.
    expect(saved).toEqual([]);
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole('status').textContent).toBe(quiet);
    expect(screen.getByRole('button', { name: 'Unpin from sidebar' })).toBe(
      button,
    );
  });

  test('says "unpinned" only once the write is confirmed, and says nothing if it fails', async () => {
    const user = userEvent.setup();
    const tree = () => (
      <Account pins={['providers']}>
        <div className={PAGE_HEADER_CLASS}>
          <h1>Providers</h1>
          <UnpinHeaderAction id="providers" />
        </div>
        <PinAnnouncer />
      </Account>
    );
    writes.mode = 'hold';
    const first = render(tree());
    const quiet = screen.getByRole('status').textContent;
    await user.click(
      screen.getByRole('button', { name: 'Unpin from sidebar' }),
    );
    expect(screen.getByRole('status').textContent).toBe(quiet);
    act(() => writes.held.forEach((release) => release()));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent?.trim()).toBe(
        'Providers unpinned',
      ),
    );
    first.unmount();
    // A failed write: the button stays (nothing changed) and nothing is said.
    writes.mode = 'fail';
    // A different item, so an earlier announcement cannot be what is read.
    render(
      <Account pins={['tools']}>
        <div className={PAGE_HEADER_CLASS}>
          <h1>Tools</h1>
          <UnpinHeaderAction id="tools" />
        </div>
        <PinAnnouncer />
      </Account>,
    );
    await user.click(
      screen.getByRole('button', { name: 'Unpin from sidebar' }),
    );
    expect(saved.at(-1)).toEqual({
      customizePinOp: { op: 'unpin', id: 'tools' },
    });
    expect(screen.getAllByRole('status').at(-1)?.textContent?.trim()).not.toBe(
      'Tools unpinned',
    );
    expect(
      screen.getByRole('button', { name: 'Unpin from sidebar' }),
    ).toBeTruthy();
  });

  test('is not drawn for an item that is not pinned', () => {
    render(
      <Account pins={['tools']}>
        <UnpinHeaderAction id="providers" />
      </Account>,
    );
    expect(
      screen.queryByRole('button', { name: 'Unpin from sidebar' }),
    ).toBeNull();
  });
});
