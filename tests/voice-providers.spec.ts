/**
 * E2E: Voice Provider Pattern
 *
 * Tests the new provider-registry architecture introduced in feat/station-connect.
 * Uses Playwright route interception to avoid a real server dependency.
 *
 * Coverage:
 *  - Settings › Settings shows STT/TTS provider dropdowns
 *  - Default WebSpeech provider is pre-selected among several
 *  - Provider selection persists to localStorage
 *  - Context provider toggles (geolocation, timezone) render and toggle
 *  - Exactly one floating mic (the S2S pill) on mobile when voice is enabled
 *  - Dictation preserves a draft through permission denial and retry
 *  - Station Voice starts only on request and reviews speech before sending
 *  - /api/system/capabilities response populates provider dropdowns
 */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { expect } from '@playwright/test';
import { checkDictationRetry, installSpeechInput } from './helpers/dictation';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import {
  seedActiveChats,
  seedOrchestrationRoutes,
} from './helpers/orchestration';
import { mockRuntimeConversation } from './helpers/runtime-conversation-fixture';
import { mockShellRecoveryStatus } from './helpers/station-shell-fixtures';

// Seed a connected server so the app skips onboarding
const SEED_STORAGE = () => {
  window.localStorage.setItem(
    'station-connect-connections',
    JSON.stringify([
      {
        id: 'c1',
        name: 'Dev Server',
        url: window.location.origin,
        lastConnected: Date.now(),
      },
    ]),
  );
  window.localStorage.setItem('station-connect-connections-active', 'c1');
};

const CAPABILITIES_RESPONSE = JSON.stringify({
  voice: {
    stt: [
      {
        id: 'webspeech',
        name: 'WebSpeech (Browser)',
        clientOnly: true,
        visibleOn: ['all'],
        configured: true,
      },
    ],
    tts: [
      {
        id: 'webspeech',
        name: 'WebSpeech (Browser)',
        clientOnly: true,
        visibleOn: ['all'],
        configured: true,
      },
    ],
  },
  context: {
    providers: [
      { id: 'geolocation', name: 'Geolocation', visibleOn: ['mobile'] },
      { id: 'timezone', name: 'Timezone', visibleOn: ['all'] },
    ],
  },
});

/**
 * A capabilities response whose STT list is WebSpeech plus the given
 * server-backed (not client-only) providers.
 */
function capabilitiesWithServerSTT(
  ...servers: { id: string; name: string; configured: boolean }[]
) {
  const webspeech = {
    id: 'webspeech',
    name: 'WebSpeech (Browser)',
    clientOnly: true,
    visibleOn: ['all'],
    configured: true,
  };
  return JSON.stringify({
    voice: {
      stt: [
        webspeech,
        ...servers.map((server) => ({
          ...server,
          clientOnly: false,
          visibleOn: ['all'],
        })),
      ],
      tts: [webspeech],
    },
    context: { providers: [] },
  });
}

const STATUS_READY = JSON.stringify({
  ready: true,
  acp: { connected: false, connections: [] },
  clis: {},
  prerequisites: [],
  providers: {
    configuredChatReady: true,
    configured: [
      {
        id: 'voice-test-runtime',
        type: 'codex',
        enabled: true,
        capabilities: ['llm'],
      },
    ],
    detected: { ollama: false, bedrock: false },
  },
  capabilities: {
    chat: {
      ready: true,
      source: 'voice-test-runtime',
    },
  },
});

/** Open the Voice section directly and wait for its real surface. */
async function openSettings(page: import('@playwright/test').Page) {
  await page.goto('/settings?section=voice');
  await expect(page.getByRole('heading', { name: 'Voice' })).toBeVisible();
}

test.describe('Voice Providers — Settings UI', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(SEED_STORAGE);
    // Register catch-all FIRST (Playwright matches LIFO — last registered wins)
    await page.route('**/api/**', (r) => {
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"agents":[],"plugins":[]}',
      });
    });
    await mockShellRecoveryStatus(page);
    // Specific routes registered AFTER catch-all so they take priority
    await page.route('**/api/system/status', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: STATUS_READY,
      }),
    );
    await page.route('**/api/system/capabilities', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: CAPABILITIES_RESPONSE,
      }),
    );
  });

  test('Settings shows STT provider dropdown', async ({ page }) => {
    await openSettings(page);
    await expect(page.locator('text=Speech-to-text')).toBeVisible();
    const sttSelect = page.locator('[data-testid="stt-provider-select"]');
    await expect(sttSelect).toBeVisible();
    await expect(sttSelect).toContainText('WebSpeech');
  });

  test('Settings shows TTS provider dropdown', async ({ page }) => {
    await openSettings(page);
    await expect(page.locator('text=Text-to-speech')).toBeVisible();
    const ttsSelect = page.locator('[data-testid="tts-provider-select"]');
    await expect(ttsSelect).toBeVisible();
    await expect(ttsSelect).toContainText('WebSpeech');
  });

  test('WebSpeech is the default selected STT provider', async ({ page }) => {
    // Clear any saved selection so we get the default
    await page.addInitScript(`
      window.localStorage.removeItem('station-stt-provider');
      window.localStorage.removeItem('station-tts-provider');
    `);
    // A second configured provider, so the default is a CHOICE: a <select>
    // holding only WebSpeech reports it whatever the default logic says.
    // This catches a default that resolves to another registered provider.
    // It cannot catch a default that resolves to nothing: WebSpeech is
    // registered at startup, so it is always the first option, and the
    // browser shows the first option for an unmatched value. The
    // dictation retry test catches that case
    // (the orb renders disabled).
    await page.route('**/api/system/capabilities', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: capabilitiesWithServerSTT({
          id: 'elevenlabs',
          name: 'ElevenLabs Scribe',
          configured: true,
        }),
      }),
    );
    await openSettings(page);
    const sttSelect = page.locator('[data-testid="stt-provider-select"]');
    await expect(sttSelect).toContainText('ElevenLabs Scribe');
    await expect(sttSelect).toHaveValue('webspeech');
  });

  test('provider selection persists to the device-settings envelope', async ({
    page,
  }) => {
    // Persistence is only observable on a GENUINE change — the device
    // store's same-value set() is a deliberate no-op (slice-2 review
    // round). The option list comes from the client-side provider registry
    // (webspeech is the only registered provider here), so seed the
    // envelope with a different stored value pre-boot and select the real
    // provider: value changes 'nova' -> 'webspeech' through the handler.
    await page.addInitScript(() => {
      localStorage.setItem(
        'station-device-settings-v1',
        JSON.stringify({ version: 1, values: { sttProvider: 'nova' } }),
      );
    });
    await openSettings(page);
    const sttSelect = page.locator('[data-testid="stt-provider-select"]');
    await sttSelect.selectOption('webspeech');
    // Slice 2 (archive#1271): the raw station-stt-provider key migrated into
    // the versioned device-settings envelope.
    const stored = await page.evaluate(() => {
      const raw = localStorage.getItem('station-device-settings-v1');
      return raw ? JSON.parse(raw).values?.sttProvider : null;
    });
    expect(stored).toBe('webspeech');
  });

  test('context provider toggle changes enabled state', async ({ page }) => {
    await openSettings(page);
    await expect(
      page.getByText('Message context', { exact: true }),
    ).toBeVisible();
    // Timezone is registered unconditionally, so it renders on desktop too.
    const toggle = page.getByRole('switch', { name: 'Timezone' });
    const before = await toggle.getAttribute('aria-checked');
    expect(before === 'true' || before === 'false').toBe(true);
    const after = before === 'true' ? 'false' : 'true';
    // In-memory by design (the context registry persists nothing), so the
    // flip is observed on the switch, and a second click flips it back.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', after);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', before as string);
  });

  test('dictation app guidance is displayed alongside the speech-to-text setting', async ({
    page,
  }) => {
    await openSettings(page);
    await expect(
      page.getByText(
        'Using a dictation app? Focus the chat input and use its shortcut.',
        { exact: true },
      ),
    ).toBeVisible();
  });

  test('TTS readback toggle is still present', async ({ page }) => {
    await openSettings(page);
    await expect(page.locator('text=Read replies aloud')).toBeVisible();
  });
});

test.describe('Voice Providers — server capability discovery', () => {
  test('only configured server providers are registered in the STT dropdown', async ({
    page,
  }) => {
    await page.addInitScript(SEED_STORAGE);
    await page.route('**/api/**', (r) => {
      r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await mockShellRecoveryStatus(page);
    await page.route('**/api/system/status', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: STATUS_READY,
      }),
    );
    await page.route('**/api/system/capabilities', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: capabilitiesWithServerSTT(
          { id: 'elevenlabs', name: 'ElevenLabs Scribe', configured: true },
          { id: 'nova-sonic', name: 'Nova Sonic', configured: false },
        ),
      }),
    );

    await openSettings(page);
    const sttSelect = page.locator('[data-testid="stt-provider-select"]');
    // The configured provider arriving proves the capabilities response has
    // been applied, so the absence below is not read before it lands.
    await expect(sttSelect).toContainText('ElevenLabs Scribe');
    await expect(sttSelect).not.toContainText('Nova Sonic');
  });
});

test.describe('Voice Providers — global floating mic', () => {
  test.use({ viewport: { width: 390, height: 844 } }); // iPhone 14 Pro

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(SEED_STORAGE);
    // The floating voice affordance is gated behind the voice-S2S toggle
    // (default off) so the user never sees a non-functional mic. Enable it
    // here to exercise the rendered path. There is exactly ONE floating mic —
    // the S2S pill; the legacy STT FAB was removed because the two together
    // showed a mic in each bottom corner.
    await page.addInitScript(() => {
      localStorage.setItem(
        'station-feature-settings',
        JSON.stringify({ voiceS2SEnabled: true }),
      );
    });
    await installSpeechInput(page);
    await page.route('**/api/**', (r) => {
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"agents":[],"plugins":[]}',
      });
    });
    await mockShellRecoveryStatus(page);
    await page.route('**/api/system/status', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: STATUS_READY,
      }),
    );
    await page.route('**/api/system/capabilities', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: CAPABILITIES_RESPONSE,
      }),
    );
  });

  test('exactly one floating mic (the S2S pill) when voice is enabled', async ({
    page,
  }) => {
    await page.goto('/');
    const pill = page.locator('[data-testid="voice-pill"]');
    await expect(pill).toBeVisible();

    // It is a fixed-position floating control.
    const position = await pill.evaluate(
      (el) => window.getComputedStyle(el).position,
    );
    expect(position).toBe('fixed');

    // And it is the ONLY floating mic — the legacy STT FAB must not render,
    // otherwise the user sees a mic in each bottom corner.
    await expect(
      page.locator('[data-testid="global-voice-button"]'),
    ).toHaveCount(0);
  });

  test('no floating mic at all when voice-S2S is disabled', async ({
    page,
  }) => {
    // Override the beforeEach seed: with the voice feature off (the default),
    // there must be zero floating mics — neither the S2S pill nor the (removed)
    // STT FAB.
    await page.addInitScript(() => {
      localStorage.setItem(
        'station-feature-settings',
        JSON.stringify({ voiceS2SEnabled: false }),
      );
    });
    await page.goto('/');
    await expect(page.locator('[data-testid="voice-pill"]')).toHaveCount(0);
    await expect(
      page.locator('[data-testid="global-voice-button"]'),
    ).toHaveCount(0);
  });
});

test('dictation retries a denied microphone and appends once without sending', async ({
  page,
}) => {
  await installSpeechInput(page, true);
  await page.goto('/');
  const form = page.getByRole('form', { name: 'Start work' });
  await checkDictationRetry(
    page,
    form.getByRole('textbox', { name: 'What would you like done?' }),
    form.getByRole('button', { name: 'Dictate message' }),
  );
});

test.describe('Voice Providers — Station Voice calls', () => {
  // Keep the fixture's conversation and preview requests under Playwright routing.
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ page }) => {
    // This suite exercises the chat control, not first-run onboarding. Keep the
    // independently tested engine picker from intercepting the dock controls.
    await page.addInitScript(() => {
      window.localStorage.setItem('station:onboarding-setup-dismissed', '1');
    });
    const conversation = {
      id: 'conv-1',
      agentSlug: agentId('dev-agent'),
      title: 'Dev Agent Chat',
      projectSlug: 'dev',
      provider: 'station-agent',
      model: 'claude-sonnet',
    };
    const { id, agentSlug, title, projectSlug, provider, model } = conversation;
    await seedActiveChats(page, [
      {
        sessionId: id,
        conversationId: id,
        agentSlug,
        model,
        provider,
        providerOptions: {},
        orchestrationSessionStarted: true,
        ephemeralMessages: [],
        inputHistory: [],
      },
    ]);
    await seedOrchestrationRoutes(page, {
      conversationLookups: { [id]: { ...conversation, currentSessionId: id } },
    });
    // Restored provider chats are reconciled against this catalog on mount.
    // An empty live catalog can prune the fixture before Talk loads.
    const session: OrchestrationSessionSummary = {
      threadId: id,
      conversationId: id,
      assignedAgentSlug: agentSlug,
      displayTitle: title,
      projectSlug,
      provider,
      model,
      status: 'ready',
      lifecycleState: 'idle',
      controlMode: 'station-owned',
      answerability: { answerable: true },
      isLoaded: true,
      isPersisted: true,
      eventCount: 0,
      createdAt: '2026-07-19T10:00:00Z',
      updatedAt: '2026-07-19T10:05:00Z',
    };
    await page.route('**/api/orchestration/sessions/read-model', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { success: true, data: [session] } })
        : rejectUnexpectedFixtureRequest(route),
    );
    await mockRuntimeConversation(page, {
      ...conversation,
      canContinue: true,
      turns: () => [],
    });
    await page.route('**/api/system/capabilities', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: CAPABILITIES_RESPONSE,
      }),
    );
    await installSpeechInput(
      page,
      false,
      `${'Review these release notes. '.repeat(100)}Final sentence.`,
    );
  });

  for (const width of [390, 1440]) {
    test(`Station Voice reviews speech before sending at ${width}px`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 850 });
      await page.route('**/api/feature-previews', (route) =>
        route.fulfill({
          json: {
            success: true,
            data: [
              {
                id: 'station-voice',
                label: 'Station Voice',
                enabled: true,
                description: 'Chat voice',
              },
            ],
          },
        }),
      );
      const sends: string[] = [];
      page.on('request', (request) => {
        if (
          request.method() === 'POST' &&
          new URL(request.url()).pathname.endsWith('/chat')
        )
          sends.push(request.url());
      });
      await page.goto('/?dock=open&maximize=true&chat=conv-1');
      if (width === 390) {
        // A phone row carries one voice control; Talk is listed under it.
        await expect(
          page.getByRole('button', { name: 'Talk with Dev Agent' }),
        ).toHaveCount(0);
        await page.getByRole('button', { name: 'Voice', exact: true }).click();
        await page
          .getByRole('menuitem', { name: 'Talk with Dev Agent', exact: true })
          .click();
      } else {
        await page.getByRole('button', { name: 'Talk with Dev Agent' }).click();
      }
      const call = page.getByRole('dialog', { name: /Voice with/ });
      await expect(call.getByRole('checkbox')).not.toBeChecked();
      await expect(page.locator('html')).not.toHaveAttribute(
        'data-mic-started',
        'yes',
      );
      await call.getByRole('button', { name: 'Start call' }).click();
      await expect(page.locator('html')).toHaveAttribute(
        'data-mic-started',
        'yes',
      );
      const activity = call.locator('.call-activity');
      await expect(activity).toBeVisible();
      const pulseDuration = () =>
        activity
          .locator('span')
          .first()
          .evaluate((element) =>
            Number.parseFloat(getComputedStyle(element).animationDuration),
          );
      await expect.poll(pulseDuration).toBeGreaterThan(0.1);
      for (const theme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await call.evaluate(async (element) => {
          const transitions = element
            .getAnimations({ subtree: true })
            .filter((animation) => animation instanceof CSSTransition);
          await Promise.allSettled(
            transitions.map((animation) => animation.finished),
          );
        });
        await page.screenshot({
          path: testInfo.outputPath(`listening-${width}-${theme}.png`),
        });
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect.poll(pulseDuration).toBeLessThan(0.001);
      if (width === 1440) {
        const handle = call.getByText('Dev Agent', { exact: true });
        const start = await call.boundingBox();
        await handle.hover();
        await page.mouse.down();
        await page.mouse.move(550, 250, { steps: 5 });
        await page.mouse.up();
        expect((await call.boundingBox())!.x).toBeLessThan(start!.x - 100);
      }
      await call.getByRole('button', { name: 'Minimize' }).click();
      const strip = page.getByRole('region', { name: /Voice with/ });
      await expect(strip).toHaveCSS('display', 'grid');
      await expect(strip).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(
        strip.getByRole('button', { name: 'End call' }),
      ).toBeInViewport({ ratio: 1 });
      await expect(strip.locator('.call-activity')).toBeInViewport({
        ratio: 1,
      });
      await page.screenshot({
        path: testInfo.outputPath(`compact-${width}.png`),
      });
      await strip.getByRole('button', { name: 'Mute' }).click();
      await expect(strip.getByText('Muted')).toBeVisible();
      await expect(strip.locator('.call-activity')).toHaveCount(0);
      await strip.getByRole('button', { name: 'Resume' }).click();
      await expect(strip.getByText('Listening')).toBeVisible();
      await strip.getByRole('button', { name: 'Expand' }).click();
      await call.getByRole('button', { name: 'Done speaking' }).click();
      await expect(call.getByText('the release notes')).toBeVisible();
      await expect(activity).toHaveCount(0);
      await expect(
        call.getByRole('button', { name: 'Send message' }),
      ).toBeEnabled();
      for (const theme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await call.evaluate(async (element) => {
          await Promise.allSettled(
            element
              .getAnimations({ subtree: true })
              .map((animation) => animation.finished),
          );
        });
        await expect(
          call.getByRole('button', { name: 'End call' }),
        ).toBeInViewport({ ratio: 1 });
        await expect(call).toBeInViewport({ ratio: 1 });
        await page.screenshot({
          path: testInfo.outputPath(`call-${width}-${theme}.png`),
        });
      }
      if (width === 1440) {
        await call.getByRole('button', { name: 'Try again' }).click();
        await call.getByRole('button', { name: 'Done speaking' }).click();
        const transcript = call.getByRole('region', { name: 'Transcript' });
        await expect(transcript).toContainText('Final sentence.');
        await call.getByRole('button', { name: 'Send message' }).focus();
        await page.keyboard.press('Shift+Tab');
        await expect(transcript).toBeFocused();
        await page.keyboard.press('End');
        await expect
          .poll(() => transcript.evaluate((el) => el.scrollTop))
          .toBeGreaterThan(0);
      }
      await call.getByRole('button', { name: 'End call' }).click();
      await expect(call).toHaveCount(0);
      expect(sends).toEqual([]);
    });
  }
});
