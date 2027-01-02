/** @vitest-environment jsdom */

import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

vi.mock('../views/settings/composite-editors', () => ({
  CUSTOM_ROW_RENDERERS: {},
  DEFERRED_COMPOSITE_KEYS: ['approvalGuardian', 'distributionProfile'],
}));

// It asks the Station; `KeepAwakeNow.test.ts` covers what it says.
vi.mock('../views/settings/KeepAwakeNow', () => ({
  KeepAwakeNow: () => <span>Awake now: 2 chats are working.</span>,
}));

import {
  AGENT_RUNS_KEYS,
  RETIRED_PREVIEW_SETTINGS,
  STATION_SETTING_KEYS_BY_SECTION,
  StationConfigSection,
  servedStationSettingKeys,
} from '../views/settings/StationConfigSection';
import { SETTINGS_CATALOG } from '../views/settings/settings-catalog';

/**
 * Every key the single "Station configuration" card rendered before #2182
 * dissolved it, in the order it rendered them.
 *
 * Pinned as a literal because the split is only safe if it is exhaustive: a
 * key left out of every section's list disappears from Settings entirely, and
 * nothing else would have said so — the catalog would still carry its row,
 * the 54-row count would be unchanged, and the deep link would open a card
 * the control is not on.
 */
const KEYS_THE_DISSOLVED_CARD_RENDERED = [
  'approvalGuardian',
  // `telemetryTier` is a choice for each receiver on the Privacy pages.
  'productTelemetryEndpoint',
  'productTelemetryKeyRef',
  'otelTelemetryEndpoint',
  'otelTelemetryKeyRef',
  'defaultChatFontSize',
  'terminalShell',
  'mcpUiHost',
  'pinnedLocalHost',
  'surfaceTrustFromVeritasEvidence',
  'disableDefaultSkillRegistries',
  'workspaceCheckpoints',
  'defaultWorkspaceIsolation',
  'defaultApprovalMode',
  'registryUrl',
  'distributionProfile',
  'builtinAgentEngineConnectionId',
  // Not in the dissolved card — added later for the host it configures:
  // the local device helper the Device pane lists simulators/emulators
  // through (env fallback STATION_MOBILE_DEVICE_HUB_URL).
  'mobileDeviceHubUrl',
  // The Android SDK folder that host's emulator tools use (live).
  'androidSdkPath',
  // Java for that host's Android SDK tools (live).
  'javaHomePath',
  // Whether the computer stays awake while agents work.
  'keepAwakeWhileAgentsWork',
  // #3157: whether a usage-limit stop resumes itself after the reset.
  'usageLimitAutoResume',
  // #4389: where a new chat with no project runs.
  'noProjectChatFolder',
  // Whether new Claude Code sessions get the Artifact tool.
  'claudeArtifactsEnabled',
  // Graduated from the chat-host-images preview.
  'chatHostImages',
  // Replaced retired Feature Previews; each off by default.
  'continueUnattendedAfterRestart',
  'coordinatorChat',
  'projectSchedules',
  'githubAutomationObservations',
  'githubAutomationTasks',
  'isolatedGitHubRepairs',
  // Became settings when their previews retired on 2026-12-21.
  'pullRequestAgentFeedback',
  'taskTrackerFollowUps',
  // #3386: whether Activity follows conversations outside every project.
  'attachedSessionsOutsideProjects',
  'reviewGuidesEnabled',
  'reviewGuideModel',
  'reviewGuideInstructions',
  // #4266: the model that names a chat after its first reply.
  'titleModel',
  'promptSuggestions',
  // #3994: terminal history retention, beside the terminal shell.
  'terminalHistoryEnabled',
  // Past conversations in Knowledge, in the Your knowledge card; it was
  // a hidden setting until then.
  'pastChatSearchDestination',
  // Agents asking in chat to read the server logs (was a Feature Preview).
  'chatServerLogApproval',
  // Were the conversation-retention and desktop-nearby Feature Previews.
  'conversationRetention',
  'desktopNearbyDiscovery',
  // Retired Feature Previews that became settings on 2026-12-21.
  'codexBoundTools',
  'durableStationAgent',
  'peerDelegationRecovery',
  'fleetConsumerProbes',
  'dynamicRoutePublications',
  'localV1Gateway',
  'memberPasskeys',
  // Retired Feature Previews that became settings on 2026-12-21.
  'pluginToolGateway',
  'storageSizeSamples',
  // Station tools in each new chat (was a Feature Preview).
  'stationDefaultTools',
  // Private memory, in the Your knowledge card (was a Feature Preview,
  // 2026-12-24); off by default.
  'privateMemory',
] as const;

test('#2182: the split renders every key the one card used to, and no other', () => {
  const rendered = Object.values(STATION_SETTING_KEYS_BY_SECTION).flatMap(
    (keys) => [...keys],
  );
  expect(new Set(rendered).size).toBe(rendered.length);
  expect([...rendered].sort()).toEqual(
    [...KEYS_THE_DISSOLVED_CARD_RENDERED].sort(),
  );
});

test('#2182: a key renders under the section its deep link names', () => {
  const sectionForKey = new Map(
    SETTINGS_CATALOG.filter((entry) => entry.configKeys?.length).map(
      (entry) => [entry.configKeys?.[0] as string, entry.section],
    ),
  );
  const disagreements = Object.entries(STATION_SETTING_KEYS_BY_SECTION)
    .flatMap(([section, keys]) =>
      [...keys].map((key) => ({
        section,
        key,
        catalog: sectionForKey.get(key),
      })),
    )
    .filter((row) => row.catalog !== row.section)
    .map(
      (row) =>
        `${row.key}: rendered in ${row.section}, catalog says ${row.catalog}`,
    );
  // A row rendered in one card while `?view=` names another sends a reader
  // who follows the link to a card the control is not on, with no error.
  expect(disagreements).toEqual([]);
});

test('a remote Windows Station explains the restriction and permits switching repairs off', () => {
  const onChange = vi.fn();
  const reason = 'Docker repairs unavailable on the host';
  const editor = (enabled: boolean) => (
    <StationConfigSection
      containerScope="station"
      section="agent-runs"
      settingKeys={['isolatedGitHubRepairs']}
      config={{
        isolatedGitHubRepairs: enabled,
        isolatedGitHubRepairsUnavailable: reason,
      }}
      onChange={onChange}
    />
  );
  const page = render(editor(false));
  const control = () =>
    screen.getByRole('switch', {
      name: 'Isolated GitHub repairs',
      description: reason,
    });
  expect(control().hasAttribute('disabled')).toBe(true);
  fireEvent.click(control());
  expect(onChange).not.toHaveBeenCalled();
  page.rerender(editor(true));
  fireEvent.click(control());
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ isolatedGitHubRepairs: false }),
  );
});

test('Keep terminal history is the only retention control even with saved limits', () => {
  const onChange = vi.fn();
  const config = {
    terminalHistoryEnabled: true,
    terminalHistoryDirectory: '/journals',
    terminalHistoryMaxAgeDays: 7,
    terminalHistoryMaxTerminalMiB: 8,
    terminalHistoryMaxTotalMiB: 128,
  };
  render(
    <StationConfigSection
      containerScope="station"
      section="host-runtime"
      config={config}
      onChange={onChange}
    />,
  );
  expect(
    SETTINGS_CATALOG.filter((row) => row.id.startsWith('terminal-history')).map(
      (row) => row.id,
    ),
  ).toEqual(['terminal-history']);
  expect(screen.queryByDisplayValue('/journals')).toBeNull();
  expect(screen.queryByRole('spinbutton', { name: /history/i })).toBeNull();
  fireEvent.click(
    screen.getByRole('switch', { name: 'Keep terminal history' }),
  );
  expect(onChange).toHaveBeenCalledWith({
    ...config,
    terminalHistoryEnabled: false,
  });
});

test('Chat offers next prompts as an off-by-default Station setting', () => {
  const onChange = vi.fn();
  render(
    <StationConfigSection
      containerScope="station"
      section="chat"
      config={{}}
      onChange={onChange}
    />,
  );
  const toggle = screen.getByRole('switch', { name: 'Suggest next prompt' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  expect(onChange).toHaveBeenCalledWith({ promptSuggestions: true });
});

test.each(['strands', 'voltagent'] as const)(
  'no Station-wide step or output limits for %s',
  (runtime) => {
    render(
      <StationConfigSection
        config={{ runtime }}
        containerScope="station"
        section="agent-runs"
        onChange={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('switch', { name: 'Workspace checkpoints' }),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Stale checkout after commits')).toBeNull();
    expect(screen.queryByLabelText('Stale checkout after days')).toBeNull();
    expect(screen.queryByLabelText('Default max turns')).toBeNull();
    expect(screen.queryByLabelText('Default max output tokens')).toBeNull();
  },
);

test('the keep-awake switch says what it does now, in place of where it comes from', () => {
  render(
    <StationConfigSection
      containerScope="station"
      section="agent-runs"
      settingKeys={AGENT_RUNS_KEYS.first}
      config={{}}
      onChange={vi.fn()}
    />,
  );
  expect(
    screen.getByRole('switch', {
      name: 'Keep this computer awake while agents work',
    }),
  ).toBeTruthy();
  expect(screen.getByText('Awake now: 2 chats are working.')).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: /^Where .* comes from$/ }),
  ).toBeNull();
});

test('#1582 D9: the terminal shell input shows the host default this server reported', () => {
  render(
    <StationConfigSection
      containerScope="station"
      section="host-runtime"
      config={{ defaultTerminalShell: '/opt/homebrew/bin/fish' }}
      onChange={vi.fn()}
    />,
  );
  const input = screen.getByRole('textbox', { name: 'Terminal shell' });
  expect(input.getAttribute('placeholder')).toBe('/opt/homebrew/bin/fish');
  // The field itself stays empty: an empty input honestly reads "no override
  // recorded", which is what the DEFAULT chip beside it is about.
  expect((input as HTMLInputElement).value).toBe('');
});

test('#1582 D9: an override is the value, and the host default stays the hint', () => {
  render(
    <StationConfigSection
      containerScope="station"
      section="host-runtime"
      config={{
        terminalShell: '/usr/bin/nu',
        defaultTerminalShell: '/opt/homebrew/bin/fish',
      }}
      onChange={vi.fn()}
    />,
  );
  const input = screen.getByRole('textbox', { name: 'Terminal shell' });
  expect((input as HTMLInputElement).value).toBe('/usr/bin/nu');
  expect(input.getAttribute('placeholder')).toBe('/opt/homebrew/bin/fish');
});

test('#1582 D9: a server that reports no default leaves the hint absent rather than guessing', () => {
  render(
    <StationConfigSection
      containerScope="station"
      section="host-runtime"
      config={{}}
      onChange={vi.fn()}
    />,
  );
  const input = screen.getByRole('textbox', { name: 'Terminal shell' });
  expect(input.getAttribute('placeholder')).toBeNull();
});

test('#1582 D9: a field with no host default keeps its registry placeholder', () => {
  // The runtime hint must not become a global override of the static ones.
  // Registry URL is in a DIFFERENT section from the shell since #2182, and
  // the host default is still supplied here: a hint that leaked would leak
  // across the split too.
  render(
    <StationConfigSection
      containerScope="station"
      section="sources"
      config={{ defaultTerminalShell: '/opt/homebrew/bin/fish' }}
      onChange={vi.fn()}
    />,
  );
  const registryUrl = screen.getByRole('textbox', { name: 'Registry URL' });
  expect(registryUrl.getAttribute('placeholder')).not.toBe(
    '/opt/homebrew/bin/fish',
  );
});

/**
 * #2144 slice 6 item A: `defaultApprovalMode` is the Station-scope layer
 * `resolveEffectiveApprovalMode` reads between the engine connection's own
 * default and the adapter default. Its precedence is pinned on the resolver
 * (`approvalMode.test.ts`); this pins the row that writes it.
 */
test('#2144 slice 6: the default approval mode row renders its effective value and round-trips', () => {
  const onChange = vi.fn();
  render(
    <StationConfigSection
      containerScope="station"
      section="permissions"
      config={{}}
      onChange={onChange}
    />,
  );
  const select = screen.getByRole('combobox', {
    name: 'Default approval mode',
  }) as HTMLSelectElement;
  // Nothing stored: the row shows the value that IS in force, which is
  // "defer to the connection", not a blank box.
  expect(select.value).toBe('connection-default');
  expect([...select.options].map((option) => option.value)).toEqual([
    'connection-default',
    'ask',
    'auto',
    'never',
  ]);
  fireEvent.change(select, { target: { value: 'ask' } });
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ defaultApprovalMode: 'ask' }),
  );
});

test('#2144 slice 6: the row states who ignores it and when it applies', () => {
  render(
    <StationConfigSection
      containerScope="station"
      section="permissions"
      config={{}}
      onChange={vi.fn()}
    />,
  );
  // The conditions themselves, not a paraphrase. WHEN it applies is the
  // row's checkable promise: since #2436 the server applies it at EVERY
  // session start, unattended ones included (owner decision), and never to a
  // running session. Full access here reaching webhooks, Discord, schedules
  // and delegations must be said where the operator chooses it.
  expect(
    screen.getByText(/Applied when any session starts, including unattended/),
  ).toBeTruthy();
  expect(
    screen.getByText(/webhooks, Discord, scheduled jobs, delegations/),
  ).toBeTruthy();
  expect(screen.getByText(/never to a session already running/)).toBeTruthy();
  // Full access drops prompts; it does not lift Station's workspace
  // confinement from a start that carries no full-access grant (a webhook
  // start, `approval-posture.ts` startConfinement), so the row must not
  // promise "no sandbox".
  expect(
    screen.getByText(/still runs inside Station\u2019s workspace confinement/),
  ).toBeTruthy();
  expect(screen.queryByText(/no sandbox/)).toBeNull();
  // Who it does nothing for: Station's own engine (it keeps a knob-capable
  // connection id and renders no approval control) and every engine whose
  // adapter has no knob.
  expect(screen.getByText(/Chats on Station\u2019s own engine/)).toBeTruthy();
  expect(
    screen.getByText(/engines without an approval knob, ignore it/),
  ).toBeTruthy();
});

test('#2144 slice 6: a stored value is what the row shows', () => {
  render(
    <StationConfigSection
      containerScope="station"
      section="permissions"
      config={{ defaultApprovalMode: 'never' }}
      onChange={vi.fn()}
    />,
  );
  expect(
    (
      screen.getByRole('combobox', {
        name: 'Default approval mode',
      }) as HTMLSelectElement
    ).value,
  ).toBe('never');
});

test.each([
  ['Pull request agent feedback', 'pullRequestAgentFeedback'],
  ['Task tracker follow-ups', 'taskTrackerFollowUps'],
] as const)('%s is an off-by-default switch in Agent runs', (name, key) => {
  const onChange = vi.fn();
  render(
    <StationConfigSection
      containerScope="station"
      section="agent-runs"
      config={{}}
      onChange={onChange}
    />,
  );
  const toggle = screen.getByRole('switch', { name });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ [key]: true }),
  );
});

test('log requests in chat is an off-by-default switch that says the access you grant a chat is separate', () => {
  const onChange = vi.fn();
  render(
    <StationConfigSection
      containerScope="station"
      section="permissions"
      config={{}}
      onChange={onChange}
    />,
  );
  const toggle = screen.getByRole('switch', { name: 'Log requests in chat' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(
    screen.getByText(/Let agents ask in chat to read the server logs/),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /Log access you grant a chat yourself is separate and unaffected/,
    ),
  ).toBeTruthy();
  fireEvent.click(toggle);
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ chatServerLogApproval: true }),
  );
});

test('the own receivers have an address each, saved apart', () => {
  const onChange = vi.fn();
  render(
    <StationConfigSection
      containerScope="station"
      section="own-monitoring"
      config={{}}
      onChange={onChange}
    />,
  );
  for (const [label, value, key] of [
    ['Collector address', 'https://collector.test', 'otelTelemetryEndpoint'],
    [
      'Product receiver address',
      'https://receiver.test/v1/product/events',
      'productTelemetryEndpoint',
    ],
  ] as const) {
    const input = screen.getByRole('textbox', { name: label });
    expect((input as HTMLInputElement).value).toBe('');
    fireEvent.change(input, { target: { value } });
    expect(onChange).toHaveBeenLastCalledWith({ [key]: value });
  }
});

test('an address the operator set shows in its field, which stays open', () => {
  const onChange = vi.fn();
  const view = (
    stored?: string,
    host: string | undefined = 'otel.internal',
  ) => (
    <StationConfigSection
      section="own-monitoring"
      settingKeys={['otelTelemetryEndpoint']}
      embedded
      config={{ otelTelemetryEndpoint: stored } as never}
      provenance={{
        otelTelemetryEndpoint: stored
          ? { source: 'file' }
          : { source: 'env', envVar: 'OTEL_EXPORTER_OTLP_ENDPOINT' },
      }}
      onChange={onChange}
      containerScope="station"
      operatorAddresses={{ otelTelemetryEndpoint: host }}
    />
  );
  const { rerender } = render(view());
  const field = screen.getByRole<HTMLInputElement>('textbox');
  expect(field.placeholder).toBe('otel.internal');
  expect(field.value).toBe('');
  expect(field.disabled).toBe(false);
  expect(
    screen.getByText('Set by operator: OTEL_EXPORTER_OTLP_ENDPOINT'),
  ).toBeTruthy();
  expect(
    screen.getByText(
      'Station uses the operator’s address. One saved here replaces it after a restart',
    ),
  ).toBeTruthy();
  fireEvent.change(field, { target: { value: 'https://mine.example.com' } });
  expect(onChange).toHaveBeenCalledWith({
    otelTelemetryEndpoint: 'https://mine.example.com',
  });

  rerender(view('https://mine.example.com'));
  expect(field.value).toBe('https://mine.example.com');
  expect(screen.queryByText(/the operator’s address/)).toBeNull();
});

test('a retired-preview setting shows only where the host lists its preview as graduated', () => {
  const retired = Object.keys(RETIRED_PREVIEW_SETTINGS);
  // A hosted Station, which ignores these settings, lists none of them.
  expect(
    servedStationSettingKeys('agent-runs', []).filter((key) =>
      retired.includes(key),
    ),
  ).toEqual([]);
  // An older host still offers the preview itself: its switch, not a setting.
  expect(
    servedStationSettingKeys('host-runtime', [
      { id: 'local-v1-gateway' },
    ]).includes('localV1Gateway'),
  ).toBe(false);
  expect(
    servedStationSettingKeys('agent-runs', [{ id: 'isolated-github-repairs' }]),
  ).not.toContain('isolatedGitHubRepairs');
  expect(
    servedStationSettingKeys('agent-runs', [
      { id: 'isolated-github-repairs', graduated: true },
    ]),
  ).toContain('isolatedGitHubRepairs');
  // A current personal host lists the graduated entry.
  const served = servedStationSettingKeys('host-runtime', [
    { id: 'local-v1-gateway', graduated: true },
  ]);
  expect(served).toContain('localV1Gateway');
  expect(served).not.toContain('memberPasskeys');
  // Ordinary settings never depend on the catalog.
  expect(served).toContain('terminalShell');
  const withoutCatalog = servedStationSettingKeys('agent-runs', undefined);
  expect(withoutCatalog).toContain('keepAwakeWhileAgentsWork');
  expect(withoutCatalog).not.toContain('isolatedGitHubRepairs');
});
