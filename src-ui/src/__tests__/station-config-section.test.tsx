/** @vitest-environment jsdom */

import {
  fireEvent,
  render as renderTree,
  screen,
} from '@testing-library/react';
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

// These catalog/Advanced tests explicitly expand the controls they exercise.
function render(tree: Parameters<typeof renderTree>[0]) {
  const view = renderTree(tree);
  const summary = view.container.querySelector('details > summary');
  if (summary?.textContent === 'Advanced' && summary.parentElement) {
    summary.parentElement.setAttribute('open', '');
    fireEvent(summary.parentElement, new Event('toggle'));
  }
  return view;
}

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
  'telemetryTier',
  'productTelemetryEndpoint',
  'productTelemetryKeyRef',
  'otelTelemetryEndpoint',
  'otelTelemetryKeyRef',
  'defaultMaxTurns',
  'defaultMaxOutputTokens',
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
  // When the stale checkout warning reads a Project's checkout as stale.
  'checkoutStaleAfterCommits',
  'checkoutStaleAfterDays',
  // #4266: the model that names a chat after its first reply.
  'titleModel',
  'promptSuggestions',
  // #3994: terminal history retention, beside the terminal shell.
  'terminalHistoryEnabled',
  'terminalHistoryDirectory',
  'terminalHistoryMaxAgeDays',
  'terminalHistoryMaxTerminalMiB',
  'terminalHistoryMaxTotalMiB',
  // Past conversations in Knowledge, in the Your knowledge card; it was
  // a hidden setting until then.
  'knowledgeStores',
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

test('the configured runtime explains an inactive step limit without dropping its saved value', () => {
  const props = {
    containerScope: 'station' as const,
    section: 'agent-runs' as const,
    onChange: vi.fn(),
  };
  const view = render(
    <StationConfigSection
      {...props}
      config={{ runtime: 'strands', defaultMaxTurns: 17 }}
    />,
  );
  expect(
    screen
      .getByText(
        'The saved step limit is inactive with this Station configuration.',
      )
      .closest('details:not([open]), [hidden]'),
  ).toBeNull();
  expect(
    (screen.getByLabelText('Default max turns') as HTMLInputElement).value,
  ).toBe('17');

  view.rerender(
    <StationConfigSection
      {...props}
      config={{ runtime: 'voltagent', defaultMaxTurns: 17 }}
    />,
  );
  expect(
    screen
      .getByText(
        'Fallback step limit for supported runs on Station’s own engine.',
      )
      .closest('details:not([open]), [hidden]'),
  ).toBeNull();
  expect(screen.queryByText(/step limit is inactive/)).toBeNull();
  expect(
    (screen.getByLabelText('Default max turns') as HTMLInputElement).value,
  ).toBe('17');
});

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

test('usage sharing stays neutral until status arrives and never saves on load', () => {
  const props = {
    containerScope: 'station',
    section: 'telemetry',
    config: {},
    onChange: vi.fn(),
  } as const;
  const view = render(<StationConfigSection {...props} />);
  const selected = () => screen.queryByRole('radio', { checked: true });
  const sharing = () =>
    screen.getByRole('region', { name: 'Usage sharing choices' });
  expect(selected()).toBeNull();
  expect(sharing().getAttribute('aria-busy')).toBe('true');
  expect(screen.queryByText(/Custom choices are set/)).toBeNull();
  expect(
    screen.getByRole('radio', { name: "Don't share" }).matches(':disabled'),
  ).toBe(true);

  const retry = vi.fn();
  const retryChoices = vi.fn();
  const failed = {
    ...props,
    telemetryChoiceAuthority: 'error',
    onTelemetryChoiceRetry: retryChoices,
    telemetryStatusError: { retry, retrying: false },
  } as const;
  view.rerender(<StationConfigSection {...failed} />);
  expect(selected()).toBeNull();
  expect(screen.queryByText(/Custom choices are set/)).toBeNull();
  expect(
    screen.getByRole('radio', { name: "Don't share" }).matches(':enabled'),
  ).toBe(true);
  const retryStatus = () =>
    screen.getByRole('button', { name: 'Retry sharing status' });
  fireEvent.click(retryStatus());
  expect(retry).toHaveBeenCalledTimes(1);
  expect(retryChoices).not.toHaveBeenCalled();
  view.rerender(
    <StationConfigSection
      {...failed}
      telemetryStatusError={{ retry, retrying: true }}
    />,
  );
  expect(retryStatus().matches(':disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading' }));
  expect(retryChoices).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledTimes(1);

  view.rerender(
    <StationConfigSection
      {...props}
      telemetryPublishers={{ operator: { tier: 'lite', reason: 'default' } }}
    />,
  );
  expect(selected()).toBeNull();
  expect(screen.queryByText(/Custom choices are set/)).toBeNull();

  for (const [tier, label] of [
    ['off', "Don't share"],
    ['lite', 'Anonymous usage counts'],
  ] as const) {
    const status = { tier, reason: 'environment' } as const;
    view.rerender(
      <StationConfigSection
        {...props}
        telemetryPublishers={{ kontour: status, operator: status }}
      />,
    );
    expect(sharing().getAttribute('aria-busy')).toBe('false');
    expect(selected()).toBe(screen.getByRole('radio', { name: label }));
  }
  expect(props.onChange).not.toHaveBeenCalled();
});

test('per-publisher telemetry controls round-trip the saved choice and retain Off under DNT', () => {
  const onChange = vi.fn();
  const view = render(
    <StationConfigSection
      containerScope="station"
      section="telemetry"
      config={{ telemetryTier: { kontour: 'lite', operator: 'full' } }}
      onChange={onChange}
      telemetryPublishers={{
        kontour: { tier: 'off', reason: 'DNT' },
        operator: { tier: 'off', reason: 'DNT' },
      }}
    />,
  );
  const operator = screen.getByRole('combobox', {
    name: 'Operator telemetry',
  }) as HTMLSelectElement;
  expect(operator.value).toBe('full');
  expect(screen.getAllByText(/DO_NOT_TRACK is active/)).toHaveLength(2);
  fireEvent.change(operator, { target: { value: 'off' } });
  expect(onChange).toHaveBeenLastCalledWith({
    telemetryTier: { kontour: 'lite', operator: 'off' },
  });
  view.rerender(
    <StationConfigSection
      containerScope="station"
      section="telemetry"
      config={onChange.mock.calls[0][0]}
      onChange={onChange}
    />,
  );
  expect(
    (
      screen.getByRole('combobox', {
        name: 'Operator telemetry',
      }) as HTMLSelectElement
    ).value,
  ).toBe('off');
  fireEvent.change(
    screen.getByRole('combobox', { name: 'Kontour telemetry' }),
    { target: { value: 'off' } },
  );
  expect(onChange).toHaveBeenLastCalledWith({
    telemetryTier: { kontour: 'off', operator: 'off' },
  });
});

test('DNT does not masquerade as a saved Off choice and selecting Off records a durable withdrawal', () => {
  const onChange = vi.fn();
  render(
    <StationConfigSection
      containerScope="station"
      section="telemetry"
      config={{}}
      onChange={onChange}
      telemetryPublishers={{
        kontour: { tier: 'off', reason: 'DNT' },
        operator: { tier: 'off', reason: 'DNT' },
      }}
    />,
  );
  const operator = screen.getByRole('combobox', {
    name: 'Operator telemetry',
  }) as HTMLSelectElement;
  expect(operator.value).toBe('');
  fireEvent.change(operator, { target: { value: 'off' } });
  expect(onChange).toHaveBeenCalledWith({ telemetryTier: { operator: 'off' } });
});

test('telemetry destination controls edit separate addresses and references without turning keys into settings values', () => {
  const onChange = vi.fn();
  render(
    <StationConfigSection
      containerScope="station"
      section="telemetry"
      config={{}}
      onChange={onChange}
    />,
  );
  const values = [
    [
      'Product receiver address',
      'https://receiver.test/v1/product/events',
      'productTelemetryEndpoint',
    ],
    [
      'Product receiver key reference',
      'product-source',
      'productTelemetryKeyRef',
    ],
    ['Collector address', 'https://collector.test', 'otelTelemetryEndpoint'],
    ['Collector key reference', 'otel-source', 'otelTelemetryKeyRef'],
  ] as const;
  for (const [label, value, key] of values) {
    const input = screen.getByRole('textbox', { name: label });
    expect((input as HTMLInputElement).value).toBe('');
    fireEvent.change(input, { target: { value } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ [key]: value }),
    );
  }
});

/**
 * #1582 D9: "Terminal shell" rendered as an empty box with no placeholder and
 * no current value, so the field said nothing about what a terminal would
 * actually start. Its default is a property of the HOST — `SHELL`, or a
 * platform fallback, or a Windows path — so it cannot be written into the
 * settings registry; the server derives it from the resolver a spawn walks and
 * reports it on `GET /api/config/app`. This asserts the whole wiring through
 * the real section: the reported value becomes the input's hint.
 */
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

test('publisher controls render registry publishers without borrowing Kontour identity or choices', () => {
  const onChange = vi.fn();
  const onFeedback = vi.fn();
  render(
    <StationConfigSection
      containerScope="station"
      section="telemetry"
      config={{}}
      onChange={onChange}
      onTelemetryFeedback={onFeedback}
      telemetryPublishers={{
        'publisher:example.tools': { tier: 'lite', reason: 'default' },
      }}
    />,
  );
  expect(
    screen.getByRole('combobox', { name: 'Kontour telemetry' }),
  ).toHaveProperty('value', '');
  fireEvent.change(
    screen.getByRole('combobox', { name: 'example.tools telemetry' }),
    { target: { value: 'off' } },
  );
  expect(
    screen.getByRole('heading', {
      name: /Changing sharing with example.tools/,
    }),
  ).toBe(document.activeElement);
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  expect(onFeedback).toHaveBeenCalledWith('publisher:example.tools', 'skip');
  expect(
    screen.getByRole('combobox', { name: 'example.tools telemetry' }),
  ).toBe(document.activeElement);
  expect(onChange).toHaveBeenCalledWith({
    telemetryTier: { 'publisher:example.tools': 'off' },
  });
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
  // A current personal host lists the graduated entry.
  const served = servedStationSettingKeys('host-runtime', [
    { id: 'local-v1-gateway', graduated: true },
  ]);
  expect(served).toContain('localV1Gateway');
  expect(served).not.toContain('memberPasskeys');
  // Ordinary settings never depend on the catalog.
  expect(served).toContain('terminalShell');
  expect(servedStationSettingKeys('agent-runs', undefined)).toContain(
    'defaultMaxTurns',
  );
});
