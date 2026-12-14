import { beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * The wire shape of a foreground turn's `target`.
 *
 * This moved down from `tests/cross-runtime-chat-switching.spec.ts`, which was
 * asserting a seven-field request body in a browser. Two of those fields are
 * conditional in `dispatchForeground` and the browser test had drifted from
 * both — it demanded `environment: { kind: 'current' }` on a project-scoped
 * turn (mutually exclusive with `workspace`) and a `model.override` for a turn
 * its own fixture reported as `engine-selected`. A request body is a contract,
 * not a journey; the browser keeps the journey (right agent, right project,
 * one turn) and this file owns the shape.
 *
 * `sendExecutionMessage` is the seam under test: every branch below is a
 * spread in `src-ui/src/lib/foregroundMessageDispatch.ts:36-59`.
 */
const sendExecutionMessage = vi.fn(
  async (
    _apiBase: string,
    _input: { target: Record<string, unknown> },
    _options?: unknown,
  ) => ({}) as unknown,
);
const attachmentQueueImported = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  sendExecutionMessage,
}));
vi.mock('../lib/attachment-staging-queue', () => {
  attachmentQueueImported();
  return {
    inlineComposerAttachments: (attachments: unknown[]) => attachments,
  };
});

const { dispatchForeground } = await import('../lib/foregroundMessageDispatch');

type DispatchInput = Parameters<typeof dispatchForeground>[0];

function baseInput(overrides: Partial<DispatchInput> = {}): DispatchInput {
  return {
    apiBase: 'http://localhost:3242',
    sessionId: 'session-1',
    agentSlug: 'claude',
    message: 'Run the deterministic smoke confirmation.',
    clientTurnId: 'turn-1',
    signal: new AbortController().signal,
    ...overrides,
  };
}

function dispatchedTarget(): Record<string, unknown> {
  expect(sendExecutionMessage).toHaveBeenCalledTimes(1);
  const [call] = sendExecutionMessage.mock.calls;
  return call[1].target;
}

describe('dispatchForeground target', () => {
  beforeEach(() => {
    sendExecutionMessage.mockClear();
    attachmentQueueImported.mockClear();
  });

  test('a restricted first send pins a private Project chat to this Station and refuses a background or existing send', async () => {
    const input = baseInput({
      initialChatMemoryMode: 'read-only',
      projectSlug: 'alpha',
    });
    await dispatchForeground(input);
    expect(sendExecutionMessage.mock.calls[0][1]).toMatchObject({
      initialChatMemoryMode: 'read-only',
      target: {
        environment: { kind: 'current' },
        workspace: { projectSlug: 'alpha' },
      },
    });
    for (const unsupported of [
      { automaticBackground: true },
      { conversationId: 'existing' },
      { executionOnCurrentStation: false },
    ]) {
      await expect(
        dispatchForeground({ ...input, ...unsupported }),
      ).rejects.toThrow(/private memory/);
    }
    expect(sendExecutionMessage).toHaveBeenCalledTimes(1);
  });
  // `expectedEngine` is judged against THIS Station's catalog, so it travels
  // only when the request is addressed to this Station explicitly. A Project
  // turn without explicit placement resolves to the Project's configured
  // Environment, which may be another Station.
  describe('expectedEngine', () => {
    const expectedEngine = { kind: 'station' } as const;

    test('travels with an explicit current Environment (no Project)', async () => {
      await dispatchForeground(baseInput({ expectedEngine }));
      expect(dispatchedTarget()).toMatchObject({
        environment: { kind: 'current' },
        expectedEngine,
      });
    });

    test.each([
      ['an execution override', { executionAgentId: 'codex' }],
      ['a workspace choice', { startWorkspaceMode: 'shared' as const }],
      ['private memory', { initialChatMemoryMode: 'read-only' as const }],
      [
        'an explicit current-Station placement',
        { executionOnCurrentStation: true },
      ],
    ])('travels for %s even on a Project turn', async (_label, placement) => {
      await dispatchForeground(
        baseInput({ projectSlug: 'alpha', expectedEngine, ...placement }),
      );
      expect(dispatchedTarget()).toMatchObject({
        environment: { kind: 'current' },
        expectedEngine,
      });
    });

    test('is dropped on a Project turn without explicit placement', async () => {
      await dispatchForeground(
        baseInput({ projectSlug: 'alpha', expectedEngine }),
      );
      expect(dispatchedTarget()).not.toHaveProperty('expectedEngine');
    });
  });

  // `expectedCredential` is what the person signed in to: a precondition the
  // server refuses on, so it travels with the first send wherever it goes (a
  // Station that cannot check it refuses, rather than run unverified).
  describe('expectedCredential', () => {
    const expectedCredential = {
      profileRef: null,
      namespace: 'ns-default-0001',
    };

    test('travels in the target with the first send', async () => {
      await dispatchForeground(baseInput({ expectedCredential }));
      expect(dispatchedTarget()).toMatchObject({ expectedCredential });
    });

    test('travels on a Project turn too', async () => {
      await dispatchForeground(
        baseInput({ projectSlug: 'alpha', expectedCredential }),
      );
      expect(dispatchedTarget()).toMatchObject({ expectedCredential });
    });

    test('is absent when the chat was not started from a sign-in', async () => {
      await dispatchForeground(baseInput());
      expect(dispatchedTarget()).not.toHaveProperty('expectedCredential');
    });
  });

  test('a Project turn without explicit placement leaves its configured Environment authoritative', async () => {
    await dispatchForeground(baseInput({ projectSlug: 'alpha' }));

    const target = dispatchedTarget();
    expect(target).toMatchObject({
      agent: 'claude',
      workspace: { kind: 'project', projectSlug: 'alpha' },
    });
    expect(target).not.toHaveProperty('environment');
  });

  test('an explicit This Station choice preserves a plain authored Agent and Project workspace', async () => {
    await dispatchForeground(
      baseInput({ projectSlug: 'alpha', executionOnCurrentStation: true }),
    );
    expect(dispatchedTarget()).toMatchObject({
      agent: 'claude',
      workspace: { kind: 'project', projectSlug: 'alpha' },
      environment: { kind: 'current' },
    });
  });

  test('an unbound turn carries environment and NO workspace', async () => {
    await dispatchForeground(baseInput());

    const target = dispatchedTarget();
    expect(target).toMatchObject({
      environment: { kind: 'current' },
      agent: 'claude',
    });
    expect(target).not.toHaveProperty('workspace');
  });

  test('a text-only Send never imports attachment staging', async () => {
    await dispatchForeground(baseInput());
    expect(attachmentQueueImported).not.toHaveBeenCalled();
  });

  test('carries MCP prompt origin into the foreground send', async () => {
    await dispatchForeground(
      baseInput({
        mcpPromptOrigin: {
          serverId: 'mail',
          name: 'summarize',
          receipt: 'opaque',
        },
      }),
    );
    expect(sendExecutionMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        mcpPromptOrigin: {
          serverId: 'mail',
          name: 'summarize',
          receipt: 'opaque',
        },
      }),
      expect.anything(),
    );
  });

  test('a reconciled reference is sendable after reload without File bytes', async () => {
    await dispatchForeground(
      baseInput({
        attachmentStages: [
          {
            clientAttachmentId: 'file-1',
            name: 'notes.txt',
            mimeType: 'text/plain',
            size: 2,
            state: 'complete',
            progress: 1,
            delivery: 'staged',
            reference: {
              stageId: 'stage-1',
              clientAttachmentId: 'file-1',
              source: 'current-composer',
              kind: 'file',
              name: 'notes.txt',
              mimeType: 'text/plain',
              size: 2,
              digest: `sha256-${'a'.repeat(64)}`,
              expiresAt: '2030-01-01T00:00:00.000Z',
            },
          },
        ],
      }),
    );
    expect(sendExecutionMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        attachmentRefs: [expect.objectContaining({ stageId: 'stage-1' })],
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  test('does not resend an accepted-stage tombstone', async () => {
    await expect(
      dispatchForeground(
        baseInput({
          attachments: [
            {
              id: 'file-1',
              name: 'notes.txt',
              type: 'text/plain',
              size: 2,
              data: 'data:text/plain;base64,aGk=',
            },
          ],
          attachmentStages: [
            {
              clientAttachmentId: 'file-1',
              name: 'notes.txt',
              mimeType: 'text/plain',
              size: 2,
              state: 'failed',
              progress: 0,
              stageId: 'stage-accepted',
              needsFile: true,
            },
          ],
        }),
      ),
    ).rejects.toThrow('must complete supervised staging');
    expect(sendExecutionMessage).not.toHaveBeenCalled();
  });

  test('keeps a validated legacy stage on the inline compatibility path', async () => {
    await dispatchForeground(
      baseInput({
        attachments: [
          {
            id: 'legacy-file',
            name: 'legacy.txt',
            type: 'text/plain',
            size: 2,
            data: 'data:text/plain;base64,aGk=',
          },
        ],
        attachmentStages: [
          {
            clientAttachmentId: 'legacy-file',
            name: 'legacy.txt',
            mimeType: 'text/plain',
            size: 2,
            state: 'complete',
            progress: 1,
            delivery: 'legacy-inline',
          },
        ],
      }),
    );
    expect(sendExecutionMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        attachments: [expect.objectContaining({ name: 'legacy.txt' })],
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  test('an engine-selected turn omits model entirely', async () => {
    await dispatchForeground(
      baseInput({
        projectSlug: 'alpha',
        requestedModel: undefined,
        model: undefined,
        providerOptions: { effort: 'high', fastMode: true },
      }),
    );

    // `resolveTurnModel` reports `engine-selected` when nothing was requested
    // and nothing was reported; sending an empty `model` object then would
    // claim an override the engine never received.
    expect(dispatchedTarget()).not.toHaveProperty('model');
  });

  test('a reset suppresses the last reported model and its options', async () => {
    await dispatchForeground(
      baseInput({
        requestedModel: null,
        model: 'previous-model',
        providerOptions: { effort: 'high', fastMode: true },
        requestedProviderOptions: undefined,
      }),
    );
    expect(dispatchedTarget()).not.toHaveProperty('model');
  });

  test('carries a requested ACP mode without overriding the selected model', async () => {
    await dispatchForeground(
      baseInput({
        agentSlug: 'opencode',
        requestedModel: null,
        requestedProviderOptions: { mode: 'plan' },
      }),
    );
    expect(dispatchedTarget().model).toEqual({ options: { mode: 'plan' } });
  });

  test('an explicit override is sent with its options', async () => {
    await dispatchForeground(
      baseInput({
        projectSlug: 'alpha',
        requestedModel: 'claude-sonnet-4-20250514',
        requestedProviderOptions: { effort: 'high' },
      }),
    );

    expect(dispatchedTarget()).toMatchObject({
      model: {
        override: 'claude-sonnet-4-20250514',
        options: { effort: 'high' },
      },
    });
  });

  /**
   * #2436: the approval posture never rides the model options. The server
   * applies the recorded pick, else the Agent's and this Station's defaults.
   * A pick the server has not received yet travels as the message's own
   * `setApprovalMode`, compare-and-set against `setApprovalModeBasedOn`.
   */
  describe('the approval pick', () => {
    test('travels as setApprovalMode with its basis, never inside the options', async () => {
      await dispatchForeground(
        baseInput({
          requestedModel: 'claude-sonnet-4-20250514',
          requestedProviderOptions: { effort: 'high' },
          setApprovalMode: 'ask',
          setApprovalModeBasedOn: 12,
        }),
      );
      expect(dispatchedTarget()).toMatchObject({
        model: { options: { effort: 'high' } },
      });
      expect(
        (dispatchedTarget().model as { options: Record<string, unknown> })
          .options,
      ).not.toHaveProperty('approvalMode');
      expect(sendExecutionMessage.mock.calls[0]?.[1]).toMatchObject({
        setApprovalMode: 'ask',
        setApprovalModeBasedOn: 12,
      });
    });

    test('survives an engine-selected turn, which carries no options at all', async () => {
      await dispatchForeground(
        baseInput({
          requestedModel: null,
          setApprovalMode: 'auto',
          setApprovalModeBasedOn: null,
        }),
      );
      expect(dispatchedTarget()).not.toHaveProperty('model');
      expect(sendExecutionMessage.mock.calls[0]?.[1]).toMatchObject({
        setApprovalMode: 'auto',
        setApprovalModeBasedOn: null,
      });
    });

    test('a pick without its basis is refused before anything is sent', async () => {
      await expect(
        dispatchForeground(baseInput({ setApprovalMode: 'ask' })),
      ).rejects.toThrow(/decision it was based on/);
      expect(sendExecutionMessage).not.toHaveBeenCalled();
    });

    // The send path settles its outbox row by this: a failure before the
    // request reached nothing, one after it proves nothing.
    test('a send refused before the request never reports the request as made', async () => {
      const onRequest = vi.fn();
      await expect(
        dispatchForeground(baseInput({ setApprovalMode: 'ask', onRequest })),
      ).rejects.toThrow(/decision it was based on/);
      expect(onRequest).not.toHaveBeenCalled();
    });

    test('the request is reported as made before it goes out, even when it then fails', async () => {
      const order: string[] = [];
      sendExecutionMessage.mockImplementationOnce(async () => {
        order.push('request');
        throw new SyntaxError('Unexpected token <');
      });
      await expect(
        dispatchForeground(
          baseInput({ onRequest: () => order.push('reported') }),
        ),
      ).rejects.toThrow(SyntaxError);
      expect(order).toEqual(['reported', 'request']);
    });

    test('absent, the send carries no posture at all', async () => {
      await dispatchForeground(
        baseInput({
          requestedModel: 'claude-sonnet-4-20250514',
          requestedProviderOptions: { effort: 'high' },
        }),
      );
      expect(sendExecutionMessage.mock.calls[0]?.[1]).not.toHaveProperty(
        'setApprovalMode',
      );
    });
  });

  test('the target never leaks transport or credential identity', async () => {
    await dispatchForeground(
      baseInput({
        projectSlug: 'alpha',
        requestedModel: 'gpt-5-codex',
        requestedProviderOptions: { effort: 'low' },
      }),
    );

    expect(JSON.stringify(dispatchedTarget())).not.toMatch(
      /provider|connection|engine|apiBase|transport|credential/i,
    );
  });
});
