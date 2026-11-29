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
import { cleanup, render, screen, within } from '@testing-library/react';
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

import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';
import { applyAccountPreferencePatch } from '../lib/account-preference-values';
import { CustomizeLanding } from '../views/customize/CustomizeLanding';
import { CustomizeNav } from '../views/customize/CustomizeNav';
import UnpinHeaderAction from '../views/customize/UnpinHeaderAction';

const saved: AccountPreferencesPatch[] = [];

function Account({
  pins,
  status = 'account',
  children,
}: {
  pins: string[];
  status?: 'account' | 'device';
  children: ReactNode;
}) {
  const [values, setValues] = useState<AccountPreferences>(
    pins.length > 0 ? { customizePins: pins } : {},
  );
  const save = useCallback((patch: AccountPreferencesPatch) => {
    saved.push(patch);
    setValues((current) => applyAccountPreferencePatch(current, patch));
  }, []);
  return (
    <AccountPreferencesContext.Provider
      value={{
        status,
        saving: false,
        retrying: false,
        waitingForConnection: false,
        error: false,
        conflict: false,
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
    // The new pin goes last, after what is already pinned.
    expect(saved).toEqual([{ customizePins: ['tools', 'providers'] }]);
    expect(pinButton('Providers').getAttribute('aria-pressed')).toBe('true');
    // The name does not change with the state; only aria-pressed does.
    await user.keyboard(' ');
    expect(saved[1]).toEqual({ customizePins: ['tools'] });
    expect(pinButton('Providers').getAttribute('aria-pressed')).toBe('false');
  });

  test('unpinning the last pin saves no list at all', async () => {
    const user = userEvent.setup();
    render(
      <Account pins={['knowledge']}>
        <CustomizeLanding />
      </Account>,
    );
    await user.click(pinButton('Knowledge'));
    expect(saved).toEqual([{ customizePins: null }]);
  });

  test('is unavailable, and says why, where no person holds the preference', async () => {
    const user = userEvent.setup();
    render(
      <Account pins={[]} status="device">
        <CustomizeLanding />
      </Account>,
    );
    const button = pinButton('Engines') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe('Pins are saved with your account');
    await user.click(button);
    expect(saved).toEqual([]);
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
    expect(saved).toEqual([{ customizePins: ['tools'] }]);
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
