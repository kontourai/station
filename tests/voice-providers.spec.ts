/**
 * E2E: Voice Provider Pattern
 *
 * Tests the new provider-registry architecture introduced in feat/station-connect.
 * Uses Playwright route interception to avoid a real server dependency.
 *
 * Coverage:
 *  - Settings › Voice shows the Dictation and Read aloud pickers
 *  - Dictation has no recipient until one is chosen, and Off persists
 *  - Provider selection persists to localStorage
 *  - The timezone context toggle renders and toggles, with no location toggle
 *  - Exactly one floating mic (the S2S pill) on mobile when voice is enabled
 *  - Dictation preserves a draft through permission denial and retry
 *  - The microphone test hears a real signal, plays it back and sends nothing
 *  - The transcription test shows its words in Settings only
 *  - Station Voice starts only on request and reviews speech before sending
 *  - /api/system/capabilities response populates provider dropdowns
 */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { FOCUS_PRESENCE_REPORT_PATH } from '@kontourai/station-contracts/presence';
import { expect } from '@playwright/test';
import { checkDictationRetry, installSpeechInput } from './helpers/dictation';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { auditGalleryScreen } from './helpers/gallery-ui-audit';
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
    providers: [{ id: 'timezone', name: 'Timezone', visibleOn: ['all'] }],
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
  await expect(
    page.getByRole('heading', { name: 'Voice', exact: true }),
  ).toBeVisible();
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

  test('Settings shows the dictation service picker', async ({ page }) => {
    await openSettings(page);
    const sttSelect = page.getByRole('combobox', { name: 'Transcribe with' });
    await expect(sttSelect).toBeVisible();
    await expect(sttSelect).toContainText('Browser speech');
  });

  test('Settings shows the playback service picker', async ({ page }) => {
    await openSettings(page);
    const ttsSelect = page.getByRole('combobox', { name: 'Read with' });
    await expect(ttsSelect).toBeVisible();
    await expect(ttsSelect).toHaveValue('webspeech');
  });

  test('dictation has no recipient until one is chosen', async ({ page }) => {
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
    await expect(sttSelect).toContainText('Choose a service');
    await expect(page.getByTestId('dictation-recipient')).toHaveText(
      'Choose who hears you before you record.',
    );
    await sttSelect.click();
    await expect(
      page.getByRole('menuitemradio', { name: 'ElevenLabs Scribe' }),
    ).toBeVisible();
    await page.getByRole('menuitemradio', { name: 'Off', exact: true }).click();
    await page.reload();
    await expect(sttSelect).toHaveText('Off');
  });

  test('links in Voice settings are easy to tap on a phone', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openSettings(page);
    const talk = page.locator('[data-catalog-id="talk"]');
    await expect(
      talk.getByRole('link', { name: 'Feature previews' }),
    ).toBeVisible();
    await expect(page.getByText('Local speech is off.')).toBeVisible();
    const { findings } = await auditGalleryScreen(page, 'voice-settings');
    expect(
      findings
        .map(({ identity }) => identity)
        .filter((identity) => identity.includes('inline-link')),
    ).toEqual([]);
  });

  test('provider selection persists to the device-settings envelope', async ({
    page,
  }) => {
    // A saved service that is gone stays shown as unavailable until the
    // person picks another; only then does the stored choice change.
    await page.addInitScript(() => {
      localStorage.setItem(
        'station-device-settings-v1',
        JSON.stringify({ version: 1, values: { sttProvider: 'nova' } }),
      );
    });
    await openSettings(page);
    const sttSelect = page.locator('[data-testid="stt-provider-select"]');
    await sttSelect.click();
    await page.getByRole('menuitemradio', { name: 'Browser speech' }).click();
    // Slice 2 (archive#1271): the raw station-stt-provider key migrated into
    // the versioned device-settings envelope.
    const stored = await page.evaluate(() => {
      const raw = localStorage.getItem('station-device-settings-v1');
      return raw ? JSON.parse(raw).values?.sttProvider : null;
    });
    expect(stored).toBe('webspeech');
  });

  for (const width of [390, 1440])
    test(`microphone and transcription are tested apart at ${width}px`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await installSpeechInput(page);
      // The recognizer double hands out a silent stream. This test needs sound
      // for the browser's own recorder and analyser.
      await page.addInitScript(() => {
        const silent = navigator.mediaDevices.getUserMedia;
        let tests = 0;
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          if (tests++) return silent(constraints);
          const audio = new AudioContext();
          const tone = audio.createOscillator();
          const output = audio.createMediaStreamDestination();
          tone.connect(output);
          tone.start();
          return output.stream;
        };
      });
      await openSettings(page);
      const microphone = page.getByRole('button', { name: 'Test microphone' });
      await expect(microphone).toBeEnabled();
      const writes: string[] = [];
      page.on('request', (request) => {
        // The app reports window focus on its own schedule, for notifications.
        const { pathname } = new URL(request.url());
        if (
          request.method() !== 'GET' &&
          pathname !== FOCUS_PRESENCE_REPORT_PATH
        )
          writes.push(pathname);
      });

      await microphone.focus();
      await page.keyboard.press('Enter');
      const stop = page.getByRole('button', { name: 'Stop test' });
      await expect(stop).toBeFocused();
      await expect
        .poll(() =>
          page
            .locator('.call-activity > span')
            .last()
            .evaluate((bar) => bar.getBoundingClientRect().height),
        )
        .toBeGreaterThan(8);
      await page.keyboard.press('Enter');
      await expect(page.getByText('Your microphone works.')).toBeVisible();
      const clip = page.getByLabel('Your microphone test');
      await expect
        .poll(() =>
          clip.evaluate((audio: HTMLAudioElement) => audio.readyState),
        )
        .toBeGreaterThan(0);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
      ).toBe(true);

      await page.getByRole('button', { name: 'Test transcription' }).click();
      await page.getByRole('button', { name: 'Stop and transcribe' }).click();
      await expect(page.getByText('the release notes')).toBeVisible();
      expect(writes).toEqual([]);
      await page.getByText('Recognized words').scrollIntoViewIfNeeded();
      await page.screenshot({
        path: testInfo.outputPath(`voice-tests-${width}.png`),
      });
    });

  test('context provider toggle changes enabled state', async ({ page }) => {
    // The row moved to Chat; its old Voice link still lands on it.
    await page.goto('/settings?view=voice&highlight=message-context');
    await expect(page).toHaveURL(/view=chat/);
    await expect(
      page.getByText('Message context', { exact: true }),
    ).toBeVisible();
    // Timezone is registered unconditionally, so it renders on desktop too.
    const toggle = page.getByRole('switch', { name: 'Timezone' });
    await expect(toggle).toBeVisible();
    await expect(page.getByRole('switch', { name: /location/i })).toHaveCount(
      0,
    );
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

  test('dictation app guidance is displayed alongside the dictation setting', async ({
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
    await sttSelect.click();
    const services = page.getByRole('menu');
    await expect(services).toContainText('ElevenLabs Scribe');
    await expect(services).not.toContainText('Nova Sonic');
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

for (const width of [390, 1440]) {
  test(`first microphone use at ${width}px names who hears you, then records on request`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 850 });
    await installSpeechInput(page, false, undefined, false);
    const sends: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (
        request.method() === 'POST' &&
        ['/api/orchestration/chat', '/api/media-tools/download'].includes(
          pathname,
        )
      )
        sends.push(pathname);
    });
    await page.goto('/');
    const form = page.getByRole('form', { name: 'Start work' });
    const draft = form.getByRole('textbox', {
      name: 'What would you like done?',
    });
    await draft.fill('Review');
    const setup = form.getByRole('button', { name: 'Set up dictation' });
    await setup.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Set up dictation' });
    const record = dialog.getByRole('button', { name: 'Record' });
    await expect(record).toBeDisabled();
    await dialog
      .getByRole('combobox', { name: 'Transcribe with' })
      .selectOption({ label: 'Browser speech' });
    await expect(dialog.getByTestId('dictation-recipient')).toContainText(
      'Your browser’s speech service hears you',
    );
    await expect(record).toBeEnabled();
    expect(
      await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    for (const theme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.screenshot({
        path: testInfo.outputPath(`dictation-setup-${width}-${theme}.png`),
      });
    }
    await expect(page.locator('html')).not.toHaveAttribute(
      'data-mic-started',
      'yes',
    );
    await record.click();
    await expect(
      form.getByRole('button', { name: 'Discard recording' }),
    ).toBeVisible();
    await form.getByRole('button', { name: 'Dictate message' }).click();
    await expect(draft).toHaveValue('Review the release notes');
    expect(sends).toEqual([]);
  });
}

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
