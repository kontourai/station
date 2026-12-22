import type { Server } from 'node:http';
import type { BrowserContext, Locator } from '@playwright/test';
import {
  ensureChatDockOpen,
  waitForSeededAgent,
} from './helpers/agents-journey';
import {
  type AuthenticatedE2ERequest,
  expect,
  test,
} from './helpers/authenticated-request';
import { monitorBrowserHealth } from './helpers/browser-health';
import { checkDictationRetry, installSpeechInput } from './helpers/dictation';
import { requireE2EOperatorCredential } from './helpers/e2e-operator-credential';
import { resolveE2EApiBase } from './helpers/e2e-target';
import { pairBrowserDevice } from './helpers/live-station-task';
import {
  closeFixtureServer,
  type OllamaFixtureStream,
  startOllamaFixture,
} from './helpers/ollama-fixture';
import { closeRunSetup, runSetupControl } from './helpers/run-setup';

/**
 * The archive#4518 journey: the merge-gating suite never actually sent a real chat
 * message from a paired device. This proves the whole round trip — pair a
 * real device (the same public handshake `device-pairing-mobile.spec.ts`
 * proves: access-request -> operator confirm -> exchange -> a real
 * `station-device` cookie, via `pairBrowserDevice`, never a mocked route),
 * the paired context opens a chat, sends a real message through the REAL
 * `POST /api/orchestration/chat`, and observes a streamed reply from a real
 * local HTTP model server (`tests/helpers/ollama-fixture.ts`).
 *
 * The load-bearing assertion is the one archive#4518 broke: the paired context's
 * principal must resolve.
 *
 * The raw `PrincipalUnresolvedError` text ("Unable to resolve a principal…")
 * never reaches this UI by design — `chatErrorTranslation.ts`
 * deliberately replaced it with a CANNED,
 * human-facing message ("This Station couldn't verify who's asking" /
 * "isn't authorized to chat on this Station yet…") specifically so the raw
 * engineering string can never leak as a headline. Only the canned copy
 * renders, never the
 * raw pattern, so a race against the raw pattern alone silently falls back to
 * a 60s timeout instead of naming the cause. `PRINCIPAL_UNRESOLVED_PATTERN`
 * is kept as a defense-in-depth negative (the raw string leaking would
 * itself be a regression of that translation decision), and
 * `PRINCIPAL_UNRESOLVED_CANNED_COPY_PATTERN` is the one that actually
 * appears and drives the race below.
 */

const FIXTURE_CONNECTION_ID = 'e2e-paired-device-chat-fixture';
const FIXTURE_MODEL = 'station-paired-device-chat:latest';
const FIXTURE_REPLY = 'Paired device chat fixture answered the composer.';
const PRINCIPAL_UNRESOLVED_PATTERN = /Unable to resolve a principal/i;
// `chatErrorTranslation.ts`'s actual rendered copy for PRINCIPAL_UNRESOLVED_CODE
// (archive#4518) — see the file docblock above for why this, not the
// raw pattern above, is what an injected regression actually shows.
const PRINCIPAL_UNRESOLVED_CANNED_COPY_PATTERN =
  /isn't authorized to chat on this Station yet/i;

interface LlmConnection extends Record<string, unknown> {
  id: string;
  enabled?: boolean;
  capabilities?: string[];
}

/** Every enabled connection the create/turn path would treat as "a ready model" — see agents-new-model-turn.spec.ts. */
async function enabledLlmConnections(
  request: AuthenticatedE2ERequest,
): Promise<LlmConnection[]> {
  const response = await request.get('/api/connections/models');
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { data?: LlmConnection[] };
  return (body.data ?? []).filter(
    (connection) =>
      connection.enabled !== false &&
      (connection.capabilities ?? []).includes('llm'),
  );
}

async function setConnectionsEnabled(
  request: AuthenticatedE2ERequest,
  connections: LlmConnection[],
  enabled: boolean,
): Promise<void> {
  for (const connection of connections) {
    const response = await request.put(
      `/api/connections/${encodeURIComponent(connection.id)}`,
      { data: { ...connection, enabled } },
    );
    expect(response.ok()).toBe(true);
  }
}

async function expectSettledAnswer(transcript: Locator, text: string) {
  const answer = transcript.getByText(text, { exact: true });
  await expect(answer).toBeVisible();
  await expect(transcript.locator('.streaming-message')).toHaveCount(0);
  await expect(
    transcript.page().locator('[data-chat-status-pill]'),
  ).toHaveCount(0);
  await expect(answer).toBeInViewport({ ratio: 1 });
  return answer;
}

async function expectDraftBelowAnswer(
  answer: Locator,
  composer: Locator,
  draft: string,
) {
  await expect(composer).toHaveValue(draft);
  await expect(answer).toBeInViewport({ ratio: 1 });
  await expect(composer).toBeInViewport({ ratio: 1 });
  const bottom = await answer.evaluate(
    (el) => el.getBoundingClientRect().bottom,
  );
  const top = await composer.evaluate((el) => el.getBoundingClientRect().top);
  expect(bottom).toBeLessThanOrEqual(top);
}

test.describe('Paired-device chat round trip', () => {
  let fixtureServer: Server | null = null;
  let suspended: LlmConnection[] = [];
  let seededAgentSlug = '';

  test.afterEach(async ({ authenticatedRequest }) => {
    if (seededAgentSlug) {
      await authenticatedRequest.delete(
        `/agents/${encodeURIComponent(seededAgentSlug)}`,
      );
      seededAgentSlug = '';
    }
    await authenticatedRequest.delete(
      `/api/connections/${FIXTURE_CONNECTION_ID}`,
    );
    await setConnectionsEnabled(
      authenticatedRequest,
      suspended.splice(0),
      true,
    );
    await closeFixtureServer(fixtureServer);
    fixtureServer = null;
  });

  for (const broadcast of [false, true]) {
    test(
      broadcast
        ? 'two clients receive matching SSE text and tools and reconnect without losing the answer'
        : 'a paired device sends a real message and receives a real streamed reply, with the principal resolved',
      async ({ page, browser, authenticatedRequest, baseURL }, testInfo) => {
        test.setTimeout(150_000);
        if (!baseURL) throw new Error('Playwright baseURL is required');

        // Provision a real model connection + agent as the ONLY ready model —
        // same "own the model landscape" reasoning as agents-new-model-turn.spec.ts.
        suspended = await enabledLlmConnections(authenticatedRequest);
        await setConnectionsEnabled(authenticatedRequest, suspended, false);
        const chatRequests: unknown[] = [];
        const streams: OllamaFixtureStream[] = [];
        type ModelRequest = {
          messages?: Array<{ role?: string; content?: unknown }>;
          tools?: Array<{
            function?: {
              name?: string;
              parameters?: { properties?: { name?: { enum?: string[] } } };
            };
          }>;
        };
        const streamRequests: ModelRequest[] = [];
        const fixture = await startOllamaFixture(
          FIXTURE_MODEL,
          (body) => chatRequests.push(body),
          FIXTURE_REPLY,
          broadcast
            ? (stream, body) => {
                // Station acknowledges dispatch when the model stream opens.
                // Flush headers before either client waits for the receipt.
                stream.text('');
                streams.push(stream);
                streamRequests.push(body as ModelRequest);
              }
            : undefined,
        );
        fixtureServer = fixture.server;
        const connectionCreated = await authenticatedRequest.post(
          '/api/connections',
          {
            data: {
              id: FIXTURE_CONNECTION_ID,
              kind: 'model',
              type: 'ollama',
              name: 'Paired device chat fixture',
              enabled: true,
              capabilities: ['llm'],
              config: { baseUrl: fixture.origin, defaultModel: FIXTURE_MODEL },
              status: 'ready',
              prerequisites: [],
            },
          },
        );
        expect(connectionCreated.ok()).toBe(true);

        const agentSlug = `e2e-paired-device-chat-${Date.now()}`;
        const agentName = `E2E Paired Device Chat ${Date.now()}`;
        const agentCreated = await authenticatedRequest.post('/agents', {
          data: {
            slug: agentSlug,
            name: agentName,
            prompt: 'Answer in one short sentence.',
            ...(broadcast ? { tools: { mcpServers: ['station-docs'] } } : {}),
          },
        });
        expect(agentCreated.ok()).toBe(true);
        seededAgentSlug = agentSlug;
        await waitForSeededAgent(authenticatedRequest, agentSlug);

        const operatorCredential = requireE2EOperatorCredential(
          process.env.STATION_E2E_HOST_CREDENTIAL,
        );
        const pairDevice = async (context: BrowserContext, name: string) => {
          const { credential, device } = await pairBrowserDevice(
            { api: resolveE2EApiBase(), ui: baseURL },
            operatorCredential,
            name,
          );
          await context.addCookies([
            {
              name: 'station-device',
              value: credential,
              url: baseURL,
              httpOnly: true,
              sameSite: 'Strict',
            },
          ]);
          return device;
        };

        // Keep onboarding state, but neither the operator nor its device session.
        const hostStorage = await page.context().storageState();
        const peerStorage = {
          ...hostStorage,
          cookies: hostStorage.cookies.filter(
            (cookie) =>
              cookie.name !== 'station-device' &&
              cookie.name !== '__Host-station-device',
          ),
          origins: hostStorage.origins.map((origin) => ({
            ...origin,
            localStorage: origin.localStorage
              .filter(
                (entry) =>
                  entry.name !== 'station-connect-connections-credentials',
              )
              .map((entry) =>
                entry.name === 'station-connect-connections'
                  ? {
                      ...entry,
                      value: JSON.stringify(
                        (
                          JSON.parse(entry.value) as Array<
                            Record<string, unknown>
                          >
                        ).map((profile) => ({
                          ...profile,
                          credentialState: 'device-session',
                        })),
                      ),
                    }
                  : entry,
              ),
          })),
        };
        const peerContext = await browser.newContext({
          storageState: peerStorage,
          ...(broadcast ? { viewport: { width: 390, height: 844 } } : {}),
        });
        if (broadcast) {
          // Abort alone can leave a WebKit fetch reader waiting. Interrupt
          // the response body after it has carried real Station events.
          await peerContext.addInitScript(() => {
            const originalFetch = window.fetch.bind(window);
            const streams = new Set<
              TransformStreamDefaultController<Uint8Array>
            >();
            let disconnected = false;
            Object.assign(window, {
              __disconnectChatStream(value: boolean) {
                disconnected = value;
                if (!value) return;
                if (!streams.size)
                  throw new Error('No event stream to interrupt');
                for (const stream of streams)
                  stream.error(new TypeError('Fixture connection lost'));
                streams.clear();
              },
            });
            window.fetch = async (input, init) => {
              const url = input instanceof Request ? input.url : String(input);
              if (
                !new URL(url, location.href).pathname.endsWith(
                  '/api/orchestration/events',
                )
              )
                return originalFetch(input, init);
              if (disconnected) throw new TypeError('Fixture connection lost');
              const response = await originalFetch(input, init);
              if (!response.ok || !response.body) return response;
              const channel = new TransformStream<Uint8Array, Uint8Array>({
                start(controller) {
                  streams.add(controller);
                },
                flush(controller) {
                  streams.delete(controller);
                },
              });
              return new Response(response.body.pipeThrough(channel), response);
            };
          });
        }
        const viewerContext = broadcast
          ? await browser.newContext({ storageState: peerStorage })
          : undefined;
        const peer = await peerContext.newPage();
        if (!broadcast) await installSpeechInput(peer, true);
        const browserHealth = await monitorBrowserHealth(peer);

        try {
          await pairDevice(peerContext, 'Paired Device Chat E2E');
          await peer.goto(baseURL);
          await expect(
            peer.getByText(PRINCIPAL_UNRESOLVED_PATTERN),
          ).toHaveCount(0);
          await expect(
            peer.getByText(PRINCIPAL_UNRESOLVED_CANNED_COPY_PATTERN),
          ).toHaveCount(0);

          // Pick the seeded Agent in the paired device's actual Home draft.
          const draft = peer.getByRole('form', { name: 'Start work' });
          await (
            await runSetupControl(draft, (panel) =>
              panel.getByRole('button', { name: /^Agent:/ }),
            )
          ).click();
          await peer
            .getByRole('dialog', { name: 'Choose agent' })
            .locator(`[data-agent-slug="${agentSlug}"]`)
            .click();
          await closeRunSetup(peer);
          await draft
            .getByRole('textbox', { name: 'What would you like done?' })
            .fill('Confirm the paired-device round trip.');
          const dispatchResponse = peer.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              new URL(response.url()).pathname === '/api/orchestration/chat',
          );
          await draft
            .getByRole('button', { name: 'Start', exact: true })
            .click();
          const dispatched = await dispatchResponse;
          expect(dispatched.ok()).toBe(true);
          expect(dispatched.request().postDataJSON().target.agent).toBe(
            agentSlug,
          );
          // A bare 60s poll on `chatRequests.length`
          // reads a reintroduced archive#4529/#4518 regression as a generic dispatch
          // timeout with no indication of why. Race the dispatch against the
          // principal-refusal copy actually appearing, so such a
          // regression fails fast with the named cause instead of a 60s
          // timeout.
          const principalRefused = peer
            .getByText(PRINCIPAL_UNRESOLVED_CANNED_COPY_PATTERN)
            .waitFor({ state: 'visible', timeout: 60_000 })
            .then(() => {
              throw new Error(
                `"${PRINCIPAL_UNRESOLVED_CANNED_COPY_PATTERN}" copy appeared instead of a dispatched chat request`,
              );
            });
          principalRefused.catch(() => undefined); // avoid an unhandled rejection if dispatch wins the race
          await Promise.race([
            expect
              .poll(() => chatRequests.length, { timeout: 60_000 })
              .toBeGreaterThan(0),
            principalRefused,
          ]);
          if (viewerContext) {
            await expect.poll(() => streams.length).toBe(1);
            await expect
              .poll(() => new URL(peer.url()).searchParams.get('chat'))
              .toBeTruthy();
            const dispatchBody = await dispatched.json();
            const receipt = dispatchBody.data ?? dispatchBody;
            expect(typeof receipt.sessionId).toBe('string');
            expect(typeof receipt.conversationId).toBe('string');
            const sharedUrl = new URL(peer.url());
            sharedUrl.searchParams.set('chat', receipt.conversationId);
            const viewerDevice = await pairDevice(
              viewerContext,
              'Desktop SSE viewer',
            );
            const viewer = await viewerContext.newPage();
            const viewerHealth = await monitorBrowserHealth(viewer);
            await viewer.goto(sharedUrl.toString());
            await ensureChatDockOpen(viewer);
            const hostTranscript = viewer.getByRole('log', {
              name: 'Conversation transcript',
            });
            const peerTranscript = peer.getByRole('log', {
              name: 'Conversation transcript',
            });
            // The dock opens before the saved conversation finishes loading.
            await expect(hostTranscript).toBeVisible({ timeout: 30_000 });
            await expect(hostTranscript).toContainText(
              'Confirm the paired-device round trip.',
            );
            streams[0].text('First shared chunk.');
            const sharedSessionId = receipt.sessionId as string;
            const operatorRead = await authenticatedRequest.get(
              `/api/orchestration/sessions/${encodeURIComponent(sharedSessionId)}`,
            );
            expect(operatorRead.ok()).toBe(true);
            await expect
              .poll(
                async () => {
                  const response = await peerContext.request.get(
                    new URL(
                      `/api/orchestration/sessions/${encodeURIComponent(sharedSessionId)}`,
                      baseURL,
                    ).toString(),
                  );
                  if (!response.ok())
                    throw new Error(
                      `Execution lookup ${sharedSessionId} returned ${response.status()}: ${await response.text()}; dispatch=${JSON.stringify(receipt)}`,
                    );
                  const body = await response.json();
                  const detail = body.data ?? body;
                  return (detail.events ?? [])
                    .filter(
                      (event: { method?: string; delta?: string }) =>
                        event.method === 'content.text-delta',
                    )
                    .map((event: { delta?: string }) => event.delta)
                    .join('');
                },
                { timeout: 15_000 },
              )
              .toContain('First shared chunk.');
            await expect(hostTranscript).toContainText('First shared chunk.');
            await expect(peerTranscript).toContainText('First shared chunk.');
            // Execute a real read-only documentation tool offered to this model.
            const definition = streamRequests[0].tools?.find(
              (entry) =>
                entry.function?.name === 'stationDocs_listStationDocsTopics',
            )?.function;
            expect(
              definition,
              `The model must be offered its documentation tool: ${JSON.stringify(streamRequests[0].tools)}`,
            ).toBeTruthy();
            streams[0].tool(
              'stationDocs_listStationDocsTopics',
              {},
              'shared-read-only-tool',
            );
            streams[0].finish('tool_calls');
            await expect(
              peer.getByRole('dialog', { name: 'Needs approval' }),
            ).toBeVisible();
            await hostTranscript
              .getByRole('button', { name: 'Allow once', exact: true })
              .click();
            await expect
              .poll(() => streams.length, { timeout: 30_000 })
              .toBe(2);
            await expect(hostTranscript.locator('.tool-call')).toHaveCount(1);
            await expect(peerTranscript.locator('.tool-call')).toHaveCount(1);
            await peer.evaluate(() => {
              (
                window as unknown as Window & {
                  __disconnectChatStream: (value: boolean) => void;
                }
              ).__disconnectChatStream(true);
            });
            const reconnecting = peer.locator(
              '[data-chat-status-pill="reconnecting"]',
            );
            await expect(reconnecting).toBeVisible();
            await expect(reconnecting).toContainText('Reconnecting');
            streams[1].text('Recovered after disconnect.');
            await expect(hostTranscript).toContainText(
              'Recovered after disconnect.',
            );
            await expect(peerTranscript).not.toContainText(
              'Recovered after disconnect.',
            );
            await peer.evaluate(() => {
              (
                window as unknown as {
                  __disconnectChatStream(value: boolean): void;
                }
              ).__disconnectChatStream(false);
            });
            await expect(peerTranscript).toContainText(
              'Recovered after disconnect.',
              { timeout: 30_000 },
            );
            await expect(reconnecting).toBeHidden();
            streams[1].text(` ${FIXTURE_REPLY}`);
            streams[1].finish();
            for (const transcript of [hostTranscript, peerTranscript]) {
              await expect(transcript).toContainText(FIXTURE_REPLY);
              await expect(
                transcript.locator('.streaming-message'),
              ).toHaveCount(0);
              await expect(
                transcript.getByText(FIXTURE_REPLY, { exact: false }),
              ).toHaveCount(1);
            }
            const viewerComposer = viewer.getByRole('textbox', {
              name: 'Message',
              exact: true,
            });
            await viewerComposer.fill(
              'Continue this conversation from the desktop.',
            );
            await viewer
              .getByRole('button', { name: 'Send', exact: true })
              .click();
            await expect
              .poll(() => streams.length, { timeout: 30_000 })
              .toBe(3);
            expect(
              JSON.stringify(
                streamRequests[2].messages?.filter(
                  (message) => message.role === 'assistant',
                ),
              ),
            ).toContain(FIXTURE_REPLY);
            await expect(peerTranscript).toContainText(
              'Continue this conversation from the desktop.',
            );
            const answer = 'The second turn reaches both paired devices.';
            streams[2].text(answer);
            streams[2].finish();
            await expectSettledAnswer(hostTranscript, answer);
            const phoneAnswer = await expectSettledAnswer(
              peerTranscript,
              answer,
            );
            const phoneComposer = peer.getByRole('textbox', {
              name: 'Message',
              exact: true,
            });
            const draftAfterReconnect = 'Verify access after revocation.';
            await peer.setViewportSize({ width: 390, height: 430 });
            await phoneComposer.click();
            await phoneComposer.fill(draftAfterReconnect);
            await expectDraftBelowAnswer(
              phoneAnswer,
              phoneComposer,
              draftAfterReconnect,
            );
            await peer.setViewportSize({ width: 390, height: 844 });
            await expectDraftBelowAnswer(
              phoneAnswer,
              phoneComposer,
              draftAfterReconnect,
            );
            await expect(phoneComposer).toBeEnabled();
            await expect(
              peer.getByText('Session record missing.', { exact: true }),
            ).toHaveCount(0);
            await expect(
              peer.getByRole('button', {
                name: 'Restore chat size',
                exact: true,
              }),
            ).toBeVisible();
            await peer.screenshot({
              path: testInfo.outputPath('paired-phone-two-turns.png'),
            });
            await viewer.screenshot({
              path: testInfo.outputPath('paired-desktop-two-turns.png'),
            });
            viewerHealth.assertHealthy();
            const revoked = await authenticatedRequest.delete(
              `/api/pairing/devices/${encodeURIComponent(viewerDevice.id)}`,
            );
            expect(revoked.ok()).toBe(true);
            const denied = await viewerContext.request.get(
              new URL(
                `/api/orchestration/sessions/${encodeURIComponent(sharedSessionId)}`,
                baseURL,
              ).toString(),
            );
            expect(denied.status()).toBe(401);
            await expect(phoneComposer).toHaveValue(draftAfterReconnect);
            await peer
              .getByRole('button', { name: 'Send', exact: true })
              .click();
            await expect
              .poll(() => streams.length, { timeout: 30_000 })
              .toBe(4);
            streams[3].text(
              'Only the still-authorized device receives this turn.',
            );
            streams[3].finish();
            await expect(peerTranscript).toContainText(
              'Only the still-authorized device receives this turn.',
            );
            // Revocation replaces the protected workspace with access recovery.
            await expect(
              viewer.getByRole('heading', {
                name: 'Station access required',
                exact: true,
              }),
            ).toBeVisible({ timeout: 60_000 + 15_000 });
            await expect(
              viewer.getByRole('button', {
                name: 'Review Station',
                exact: true,
              }),
            ).toBeVisible();
            await expect(hostTranscript).toHaveCount(0);
            await expect(viewer.locator('body')).not.toContainText(
              'Only the still-authorized device receives this turn.',
            );
          }
          await expect(
            peer
              .locator('#chat-dock, #chat-workspace-pane')
              .getByText(FIXTURE_REPLY, { exact: !broadcast }),
          ).toBeVisible({ timeout: 30_000 });

          await expect(
            peer.getByText(PRINCIPAL_UNRESOLVED_PATTERN),
          ).toHaveCount(0);
          await expect(
            peer.getByText(PRINCIPAL_UNRESOLVED_CANNED_COPY_PATTERN),
          ).toHaveCount(0);
          if (!broadcast) {
            const dock = peer.locator('#chat-dock, #chat-workspace-pane');
            // The last text chunk can paint before the turn releases the composer.
            await expect(
              peer.getByRole('button', {
                name: 'This chat — Idle',
                exact: true,
              }),
            ).toBeVisible({ timeout: 30_000 });
            await checkDictationRetry(
              peer,
              dock.getByRole('textbox', { name: 'Message', exact: true }),
              dock.getByRole('button', { name: 'Dictate message' }),
            );
          }
          browserHealth.assertHealthy();
        } finally {
          await peerContext.close();
          await viewerContext?.close();
        }
      },
    );
  }
});
