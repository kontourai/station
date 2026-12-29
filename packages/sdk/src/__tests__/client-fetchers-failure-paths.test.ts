import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getAgent } from '../client/agents';
import { confirmCheckpointRestore } from '../client/checkpoint-restore';
import {
  acknowledgeConversation,
  deleteConversation,
  forkConversation,
  getConversationMessages,
  listAgentConversationPage,
  listAgentConversations,
  listConversationInventory,
  searchConversationMessages,
} from '../client/conversations';
import { StationHttpError, setClientCredentialResolver } from '../client/http';
import { listIntegrations } from '../client/integrations';
import {
  createKnowledgeRoot,
  rebuildKnowledgeIndex,
} from '../client/knowledge';
import {
  getOrchestrationSession,
  getOrchestrationSessionEventWindow,
  getProviderCommands,
  getSessionFlowRun,
  interruptTurn,
  listOrchestrationSessions,
  respondToRequest,
} from '../client/orchestration';
import {
  checkPluginUpdates,
  confirmInterruptedPluginChange,
  deletePluginFilesPutAside,
  listPlugins,
  PluginCollectionHttpError,
  previewPluginRecovery,
  recoverPlugin,
} from '../client/plugins';
import { createProject, listProjects } from '../client/projects';
import { fetchReadMarkerSummary, markRead } from '../client/read-markers';
import {
  createJob,
  disableJob,
  listJobs,
  SchedulerResponseError,
} from '../client/scheduler';
import { createSecretBinding } from '../client/secret-bindings';
import {
  createLocalSkill,
  fetchInstalledSkills,
  fetchRegistrySkills,
  fetchSkillDetail,
  fetchSystemSkills,
  importSkills,
  installRegistrySkill,
  recordSkillOutcome,
  trackSkillRun,
  updateLocalSkill,
} from '../client/skills';

/**
 * #167 iteration-2 (H1 sweep): one representative failure-path test per
 * `client/**` fetcher family, mirroring the shape of `scheduler.test.ts`'s
 * (Wave 3) and `station-control-operations-tools.test.ts`'s (Wave 3)
 * characterization tests — mock a non-2xx response carrying a
 * `{success:false, error}` body and assert the fetcher's thrown error
 * carries the server's `error` text rather than a generic status message.
 * `runs.ts`'s equivalent test lives in `scheduler.test.ts` (it is exercised
 * through `runsQueries.list()`, the only pre-#167 consumer); `scheduler.ts`'s
 * own fetchers already have failure-path coverage via
 * `src-server/tools/__tests__/station-control-operations-tools.test.ts`.
 */
function nonOkJsonResponse(body: unknown, status = 500): Response {
  return {
    ok: false,
    status,
    json: async () => body,
  } as Response;
}

describe('client/** fetcher failure paths (#167 iteration-2)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    setClientCredentialResolver(undefined);
  });

  function installCheckpointAuthority() {
    setClientCredentialResolver(() => ({
      origin: 'http://example.test',
      requestAuthority: {
        apiBase: 'http://example.test',
        authorityKey: 'authority-1',
        isCurrent: () => true,
      },
    }));
  }

  it('checkpoint restore preserves a bounded server refusal reason', async () => {
    installCheckpointAuthority();
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse(
        {
          success: false,
          error: 'Workspace checkpoint restore failed',
          reason: 'workspace_changed',
        },
        409,
      ),
    );

    const failure = await confirmCheckpointRestore(
      'http://example.test',
      'thread-1',
      'turn-1',
      { previewId: 'preview-1', currentTreeSha: 'a'.repeat(40) },
      { apiBase: 'http://example.test', authorityKey: 'authority-1' },
    ).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(StationHttpError);
    expect(failure).toMatchObject({
      status: 409,
      message: 'Workspace checkpoint restore failed',
      reason: 'workspace_changed',
    });
  });

  it('checkpoint restore keeps a non-JSON transport response unclassified', async () => {
    installCheckpointAuthority();
    vi.mocked(fetch).mockResolvedValue(nonJsonResponse(502));

    const failure = await confirmCheckpointRestore(
      'http://example.test',
      'thread-1',
      'turn-1',
      { previewId: 'preview-1', currentTreeSha: 'a'.repeat(40) },
      { apiBase: 'http://example.test', authorityKey: 'authority-1' },
    ).catch((cause: unknown) => cause);

    expect(failure).toMatchObject({
      status: 502,
    });
    expect((failure as { reason?: unknown }).reason).toBeUndefined();
  });

  it('skills import dispatches one POST with the selected markdown files', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({
        success: true,
        data: {
          imported: 1,
          results: [
            {
              filename: 'release-check.md',
              success: true,
              name: 'release-check',
            },
          ],
        },
      }),
    } as Response);

    await expect(
      importSkills('http://example.test', [
        { filename: 'release-check.md', content: '# Release check' },
      ]),
    ).resolves.toEqual(expect.objectContaining({ imported: 1 }));
    expect(fetch).toHaveBeenCalledWith(
      'http://example.test/api/skills/import',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          files: [{ filename: 'release-check.md', content: '# Release check' }],
        }),
      }),
    );
  });

  /**
   * station#3378 review (HIGH). `unwrapOrchestrationResponse` only reached its
   * `StationHttpError` throw AFTER `response.json()` succeeded, so a 401/403
   * whose body is not JSON — what a reverse proxy, tunnel or access gateway in
   * front of Station returns — arrived as a bare `Error`. Every consumer that
   * classifies terminality by `instanceof StationHttpError` (the SSE
   * transport's `classifySseFailure`, and `useSessionEventStream`'s history
   * ladder) then read it as transient and retried a request that can never
   * clear. The status is the only fact a retry decision can be made from, so
   * losing it is the defect, not the missing body.
   */
  function nonJsonResponse(status: number): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON at position 0');
      },
    } as unknown as Response;
  }

  it('orchestration: a non-JSON 401 keeps its status instead of degrading to a bare Error', async () => {
    vi.mocked(fetch).mockResolvedValue(nonJsonResponse(401));

    const failure = await getOrchestrationSessionEventWindow(
      'http://example.test',
      'thread-1',
    ).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(StationHttpError);
    expect((failure as StationHttpError).status).toBe(401);
    // Message unchanged — this preserves a fact, it does not restate one.
    expect((failure as Error).message).toBe('Orchestration API error: 401');
  });

  it('orchestration: a non-JSON 403 keeps its status too', async () => {
    vi.mocked(fetch).mockResolvedValue(nonJsonResponse(403));

    const failure = await getOrchestrationSessionEventWindow(
      'http://example.test',
      'thread-1',
    ).catch((cause: unknown) => cause);

    expect((failure as StationHttpError).status).toBe(403);
  });

  it('orchestration: an unparseable 2xx body stays a plain Error — there is no failure status to carry', async () => {
    vi.mocked(fetch).mockResolvedValue(nonJsonResponse(200));

    const failure = await getOrchestrationSessionEventWindow(
      'http://example.test',
      'thread-1',
    ).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(StationHttpError);
  });

  it('agents: getAgent surfaces the server error body on a non-2xx response', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse({ success: false, error: 'agent not found' }, 404),
    );

    await expect(getAgent('http://example.test', 'slug')).rejects.toThrow(
      'agent not found',
    );
  });

  it('conversations: listAgentConversations surfaces the server error body on a non-2xx response', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse({ success: false, error: 'conversations unavailable' }),
    );

    await expect(
      listAgentConversations('http://example.test', 'agent-slug'),
    ).rejects.toThrow('conversations unavailable');
  });

  it('conversations: listConversationInventory surfaces the server error body on a non-2xx response (S2 of #1302)', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse({
        success: false,
        error: 'conversation inventory unavailable',
      }),
    );

    await expect(
      listConversationInventory('http://example.test'),
    ).rejects.toThrow('conversation inventory unavailable');
  });

  it('conversations: listConversationInventory sends bounded cursor pagination and returns the page envelope', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: { items: [], hasMore: true, nextCursor: 'opaque-next' },
      }),
    } as Response);

    await expect(
      listConversationInventory('http://example.test', {
        cursor: 'opaque-current',
        limit: 25,
      }),
    ).resolves.toEqual({ items: [], hasMore: true, nextCursor: 'opaque-next' });
    expect(fetch).toHaveBeenCalledWith(
      'http://example.test/api/conversations?cursor=opaque-current&limit=25',
      expect.anything(),
    );
  });

  it('conversations: listAgentConversationPage exposes stable second-page traversal while the array helper remains first-page only', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            items: [{ id: 'conversation-first' }],
            hasMore: true,
            nextCursor: 'opaque-second-page',
          },
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { items: [{ id: 'conversation-second' }], hasMore: false },
        }),
      } as Response);

    await expect(
      listAgentConversationPage('http://example.test', 'agent-slug', {
        limit: 25,
      }),
    ).resolves.toEqual({
      items: [{ id: 'conversation-first' }],
      hasMore: true,
      nextCursor: 'opaque-second-page',
    });
    await expect(
      listAgentConversationPage('http://example.test', 'agent-slug', {
        cursor: 'opaque-second-page',
        limit: 25,
      }),
    ).resolves.toEqual({
      items: [{ id: 'conversation-second' }],
      hasMore: false,
    });
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      'http://example.test/agents/agent-slug/conversations?cursor=opaque-second-page&limit=25',
      expect.anything(),
    );
  });

  it('integrations: listIntegrations surfaces the server error body on a non-2xx response', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse({ success: false, error: 'integrations unavailable' }),
    );

    await expect(listIntegrations('http://example.test')).rejects.toThrow(
      'integrations unavailable',
    );
  });

  /**
   * #2708: `readEnvelopeOrThrow` (behind every `client/integrations.ts`,
   * `client/reviews.ts` and `client/workspace-pane-host-actions.ts` fetcher)
   * throws the shared helper's `StationHttpError`, so the refusal keeps its
   * status, code and details instead of arriving as a plain `Error` with the
   * words only.
   */
  it('integrations: listIntegrations keeps status, code and details on a non-2xx refusal', async () => {
    const details = { fieldErrors: { id: ['Unknown integration id.'] } };
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse(
        {
          success: false,
          error: 'Validation failed',
          code: 'station_control_scope_denied',
          details,
        },
        403,
      ),
    );

    const error = await listIntegrations('http://example.test').catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(StationHttpError);
    expect(error).toMatchObject({
      status: 403,
      code: 'station_control_scope_denied',
      details,
      message: 'Validation failed: id Unknown integration id.',
    });
  });

  it('integrations: a validation refusal reads as a sentence naming each field (#2708 M1)', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse(
        {
          success: false,
          error: 'Validation failed',
          details: {
            formErrors: [],
            fieldErrors: { command: ['Required'], name: ['Required'] },
          },
        },
        400,
      ),
    );

    await expect(listIntegrations('http://example.test')).rejects.toThrow(
      /^Validation failed: command Required, name Required$/,
    );
  });

  it('integrations: a 2xx success:false keeps its observed status and code', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: false, error: { code: 'not_ready' } }),
    } as Response);

    const error = await listIntegrations('http://example.test').catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(StationHttpError);
    expect(error).toMatchObject({
      status: 200,
      code: 'not_ready',
      message: 'not_ready',
    });
  });

  it('integrations: a non-JSON non-2xx keeps its status; a non-JSON 2xx stays a protocol error', async () => {
    const notJson = async () => {
      throw new SyntaxError('Unexpected token <');
    };
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 502,
      json: notJson,
    } as unknown as Response);
    const gateway = await listIntegrations('http://example.test').catch(
      (caught: unknown) => caught,
    );
    expect(gateway).toBeInstanceOf(StationHttpError);
    expect(gateway).toMatchObject({
      status: 502,
      message: 'Request failed with HTTP 502',
    });

    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: notJson,
    } as unknown as Response);
    const malformed = await listIntegrations('http://example.test').catch(
      (caught: unknown) => caught,
    );
    expect(malformed).not.toBeInstanceOf(StationHttpError);
    expect(malformed).toMatchObject({ message: 'Expected JSON response' });
  });

  it('orchestration: getProviderCommands surfaces the server error body on a non-2xx response', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse({ success: false, error: 'provider not found' }, 404),
    );

    await expect(
      getProviderCommands('http://example.test', 'acp'),
    ).rejects.toThrow('provider not found');
  });

  it('orchestration: getSessionFlowRun surfaces the server error body on a non-2xx, non-404 response', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse(
        { success: false, error: 'flow run lookup failed' },
        500,
      ),
    );

    await expect(
      getSessionFlowRun('http://example.test', 'thread-1'),
    ).rejects.toThrow('flow run lookup failed');
  });

  it('orchestration: getSessionFlowRun resolves to null on a 404 (no Flow run bound) rather than throwing (#168)', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse(
        { success: false, error: 'No Flow run bound to session' },
        404,
      ),
    );

    await expect(
      getSessionFlowRun('http://example.test', 'thread-1'),
    ).resolves.toBeNull();
  });

  it('orchestration: respondToRequest surfaces the server error and preserves the failure receipt (#165 iteration-2 LOW fix)', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse(
        {
          success: false,
          error: 'decision rejected: request already resolved',
          receipt: { commandId: 'cmd-1', type: 'respondToRequest' },
        },
        400,
      ),
    );

    await expect(
      respondToRequest('http://example.test', {
        threadId: 'thread-1',
        requestId: 'req-1',
        decision: 'accept',
      }),
    ).rejects.toMatchObject({
      message: 'decision rejected: request already resolved',
      receipt: { commandId: 'cmd-1', type: 'respondToRequest' },
    });
  });

  /**
   * station#3437: `respondToRequest` had the identical non-JSON-body status
   * drop `unwrapOrchestrationResponse` was fixed for one function over
   * (station#3378). Same fixture, same shape, message text unchanged.
   */
  it('orchestration: respondToRequest on a non-JSON 401 keeps its status instead of degrading to a bare Error', async () => {
    vi.mocked(fetch).mockResolvedValue(nonJsonResponse(401));

    const failure = await respondToRequest('http://example.test', {
      threadId: 'thread-1',
      requestId: 'req-1',
      decision: 'accept',
    }).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(StationHttpError);
    expect((failure as StationHttpError).status).toBe(401);
    // Message unchanged — this preserves a fact, it does not restate one.
    expect((failure as Error).message).toBe('Orchestration API error: 401');
  });

  it('orchestration: respondToRequest on a non-JSON 403 keeps its status too', async () => {
    vi.mocked(fetch).mockResolvedValue(nonJsonResponse(403));

    const failure = await respondToRequest('http://example.test', {
      threadId: 'thread-1',
      requestId: 'req-1',
      decision: 'accept',
    }).catch((cause: unknown) => cause);

    expect((failure as StationHttpError).status).toBe(403);
  });

  it('orchestration: respondToRequest on an unparseable 2xx body stays a plain Error — there is no failure status to carry', async () => {
    vi.mocked(fetch).mockResolvedValue(nonJsonResponse(200));

    const failure = await respondToRequest('http://example.test', {
      threadId: 'thread-1',
      requestId: 'req-1',
      decision: 'accept',
    }).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(StationHttpError);
  });

  /**
   * station#3437 review (MEDIUM): the fix above only extended the
   * non-JSON-body path. Station's own runtime answers an unauthenticated API
   * request with a JSON envelope that PARSES fine
   * (`c.json({success:false,error}, 401)`, `runtime-http.ts`), so this is the
   * common case the commit's "a future caller can now classify by `instanceof
   * StationHttpError`" claim needs to hold for. Before this fix `payload`
   * parsed successfully and control fell through to a bare `new Error(...)`,
   * losing the status for exactly the response Station itself sends.
   */
  it("orchestration: respondToRequest on a JSON 401 body (Station's own unauthenticated shape) is classified StationHttpError, not a bare Error", async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse({ success: false, error: 'Unauthorized' }, 401),
    );

    const failure = await respondToRequest('http://example.test', {
      threadId: 'thread-1',
      requestId: 'req-1',
      decision: 'accept',
    }).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(StationHttpError);
    expect((failure as StationHttpError).status).toBe(401);
    expect((failure as Error).message).toBe('Unauthorized');
  });

  /**
   * station#3437 review round 2 (LOW-4). `!response.ok || !payload.success`
   * has a case none of the fixtures above cover: an `ok` (2xx) response
   * whose parsed body still says `success: false`. That takes the
   * `response.ok ? new Error(message) : ...` ternary's TRUE arm — a bare
   * `Error`, not a `StationHttpError`, even though the server explicitly
   * reported a failure. Station's own `/commands` route
   * (`src-server/routes/orchestration/orchestration.ts`) never actually
   * answers this way (200 always pairs with `success:true`; a command
   * failure is a 400/409), so this arm is unreachable against Station's own
   * runtime — but the corpus should still name the case rather than leave a
   * silent gap in `!response.ok || !payload.success`'s coverage.
   *
   * #2708 A-1b: it now follows the envelope helper's rule (as
   * `readEnvelopeOrThrow` does): a `success:false` body is a refusal whatever
   * the status, and the error keeps the status it arrived under — 200 — so a
   * status check stays exact and nothing reads it as a 401/403.
   */
  it('orchestration: respondToRequest on an ok (200) response with success:false keeps its observed status', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ success: false, error: 'nope' }),
    } as Response);

    const failure = await respondToRequest('http://example.test', {
      threadId: 'thread-1',
      requestId: 'req-1',
      decision: 'accept',
    }).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(StationHttpError);
    expect(failure).toMatchObject({ status: 200, message: 'nope' });
  });

  it('projects: listProjects surfaces the server error body on a non-2xx response', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse({ success: false, error: 'projects unavailable' }),
    );

    await expect(listProjects('http://example.test')).rejects.toThrow(
      'projects unavailable',
    );
  });

  /**
   * 4-HOME-006. Station's auth refusal is `{"error":{"code":…}}` — an OBJECT,
   * with no `success` key — and the projects client used to coerce it with
   * `new Error(json.error)`, rendering the literal string `[object Object]`
   * in the New Project modal. The assertion below is written against the
   * defect: `not.toThrow('[object Object]')` alone would pass for any
   * message at all, so it pins the code the server actually computed.
   */
  it('projects: an object-shaped 401 auth envelope reports its code, never [object Object]', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse({ error: { code: 'authentication_required' } }, 401),
    );

    const failure = await createProject('http://example.test', {
      name: 'Audit Alpha',
      slug: 'audit-alpha',
    }).catch((cause: unknown) => cause);

    expect((failure as Error).message).toBe('authentication_required');
    expect((failure as Error).message).not.toContain('[object Object]');
    expect(failure).toBeInstanceOf(StationHttpError);
    expect((failure as StationHttpError).status).toBe(401);
  });

  it('projects: an object-shaped envelope prefers its message over its code', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse(
        { error: { code: 'project_slug_taken', message: 'Name is taken' } },
        409,
      ),
    );

    await expect(
      createProject('http://example.test', { name: 'A', slug: 'a' }),
    ).rejects.toThrow('Name is taken');
  });

  it('projects: a non-JSON 502 keeps its status and says so instead of throwing a parse error', async () => {
    vi.mocked(fetch).mockResolvedValue(nonJsonResponse(502));

    const failure = await listProjects('http://example.test').catch(
      (cause: unknown) => cause,
    );

    expect(failure).toBeInstanceOf(StationHttpError);
    expect((failure as StationHttpError).status).toBe(502);
    expect((failure as Error).message).toBe('Request failed with HTTP 502');
  });

  /**
   * The other half of "branch on `response.ok` FIRST": a 200 that carries
   * `success:false` is still a refusal, and must not be reported as a
   * transport failure with a status.
   */
  // #2708 A-2: a 2xx `success:false` is a refusal like any other, and keeps
  // its observed status — the rule every other client follows. (It used to
  // be a plain Error with the message only.)
  it('projects: an ok body with success:false keeps its observed status and code', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: false,
        code: 'project_not_prepared',
        error: 'Project not found',
      }),
    } as Response);

    const failure = await listProjects('http://example.test').catch(
      (cause: unknown) => cause,
    );

    expect(failure).toBeInstanceOf(StationHttpError);
    expect(failure).toMatchObject({
      status: 200,
      code: 'project_not_prepared',
      message: 'Project not found',
    });
  });

  it('projects: an unreadable 2xx stays a plain Error — there is no failure status to carry', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response('<html>ok</html>', { status: 200 }),
    );

    const failure = await listProjects('http://example.test').catch(
      (cause: unknown) => cause,
    );

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(StationHttpError);
  });

  // #2708 A-2: `station projects create` reads the thrown message, so a
  // validation refusal names each field, and `details` survive for the UI.
  it('projects: a validation refusal on create names each field and keeps details', async () => {
    const details = {
      formErrors: [],
      fieldErrors: {
        slug: ['Slug may contain lowercase letters, digits and dashes.'],
      },
    };
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse(
        { success: false, error: 'Validation failed', details },
        400,
      ),
    );

    const failure = await createProject('http://example.test', {
      name: 'Demo',
      slug: 'Not Valid',
    }).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(StationHttpError);
    expect(failure).toMatchObject({
      status: 400,
      details,
      message:
        'Validation failed: slug Slug may contain lowercase letters, digits and dashes.',
    });
  });

  it('scheduler: paused create only sends a write when the selected provider advertises support', async () => {
    const baseUrl = 'http://example.test';
    const request = {
      name: 'digest',
      prompt: 'Summarize the week',
      enabled: false,
    };
    const providers = (capabilities: string[]) =>
      Response.json({
        success: true,
        data: [{ id: 'built-in', capabilities }],
      });
    vi.mocked(fetch).mockResolvedValueOnce(providers(['request-key-replay']));
    await expect(createJob(baseUrl, request)).rejects.toThrow(
      'cannot create a paused automation',
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe(
      `${baseUrl}/scheduler/providers`,
    );

    vi.mocked(fetch)
      .mockResolvedValueOnce(providers(['create-paused']))
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          data: { name: 'digest', output: 'Created' },
        }),
      );
    await expect(createJob(baseUrl, request)).resolves.toMatchObject({
      name: 'digest',
    });
    expect(fetch).toHaveBeenLastCalledWith(
      `${baseUrl}/scheduler/jobs`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(request),
      }),
    );
  });

  /**
   * #2708 A-1: every station-control family fetcher this slice moved onto the
   * envelope helper keeps what the helper keeps. The two bodies are the shapes
   * two real writers produce: the shared zod middleware's validation refusal
   * (`schema-validation.ts`) and the station-control authority guard's typed
   * refusal (`stationControlRefusalBody`). Not every route in these families
   * validates through the middleware (knowledge roots and secret bindings
   * answer a plain string); these rows pin the fetcher contract whatever the
   * route sends. The server-driven counterpart is
   * `station-control-authority-guard.routes.test.ts` (F2).
   */
  const API = 'http://example.test';
  const familyFetchers: ReadonlyArray<
    readonly [string, () => Promise<unknown>]
  > = [
    ['scheduler: listJobs', () => listJobs(API)],
    [
      'scheduler: createJob',
      () => createJob(API, { name: 'j', prompt: 'p' } as never),
    ],
    ['scheduler: disableJob', () => disableJob(API, 'nightly')],
    ['skills: fetchInstalledSkills', () => fetchInstalledSkills(API)],
    ['skills: fetchSystemSkills', () => fetchSystemSkills(API)],
    ['skills: fetchRegistrySkills', () => fetchRegistrySkills(API)],
    ['skills: installRegistrySkill', () => installRegistrySkill(API, 'x')],
    ['skills: fetchSkillDetail', () => fetchSkillDetail(API, 'x')],
    ['skills: trackSkillRun', () => trackSkillRun(API, 'x')],
    [
      'skills: recordSkillOutcome',
      () => recordSkillOutcome(API, 'x', 'success'),
    ],
    ['skills: importSkills', () => importSkills(API, [])],
    [
      'skills: createLocalSkill',
      () => createLocalSkill(API, { name: 'x', body: 'b' }),
    ],
    ['skills: updateLocalSkill', () => updateLocalSkill(API, 'x', {})],
    ['knowledge: rebuildKnowledgeIndex', () => rebuildKnowledgeIndex(API)],
    [
      'knowledge: createKnowledgeRoot',
      () => createKnowledgeRoot(API, { id: 'r' } as never),
    ],
    [
      'conversations: searchConversationMessages',
      () => searchConversationMessages(API, 'q'),
    ],
    [
      'conversations: forkConversation',
      () => forkConversation(API, 'station', 'c1', 'writer'),
    ],
    [
      'conversations: listAgentConversations',
      () => listAgentConversations(API, 'station'),
    ],
    [
      'conversations: getConversationMessages',
      () => getConversationMessages(API, 'station', 'c1'),
    ],
    [
      'conversations: deleteConversation',
      () => deleteConversation(API, 'station', 'c1'),
    ],
    [
      'conversations: listConversationInventory',
      () => listConversationInventory(API),
    ],
    [
      'conversations: acknowledgeConversation',
      () => acknowledgeConversation(API, 'c1', '2026-09-01T00:00:00.000Z'),
    ],
    [
      'read-markers: markRead',
      () =>
        markRead(API, { kind: 'agent-conversation', conversationId: 'c1' }, 1),
    ],
    [
      'read-markers: fetchReadMarkerSummary',
      () =>
        fetchReadMarkerSummary(API, [
          { kind: 'agent-conversation', conversationId: 'c1' },
        ]),
    ],
    [
      'orchestration: getOrchestrationSession',
      () => getOrchestrationSession(API, 't1'),
    ],
    [
      'orchestration: listOrchestrationSessions',
      () => listOrchestrationSessions(API),
    ],
    [
      'orchestration: interruptTurn',
      () => interruptTurn(API, { threadId: 't1' }),
    ],
    [
      'orchestration: respondToRequest',
      () =>
        respondToRequest(API, {
          threadId: 't1',
          requestId: 'r1',
          decision: 'accept',
        }),
    ],
    [
      'secret bindings: createSecretBinding',
      () => createSecretBinding(API, { id: 'b', name: 'B', authRef: 'env:X' }),
    ],
  ];

  it.each(familyFetchers)(
    '%s: a validation refusal keeps status and details, naming each field',
    async (_name, call) => {
      const details = {
        formErrors: [],
        fieldErrors: { command: ['Required'] },
      };
      vi.mocked(fetch).mockResolvedValue(
        nonOkJsonResponse(
          { success: false, error: 'Validation failed', details },
          400,
        ),
      );

      const error = await call().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(StationHttpError);
      expect(error).toMatchObject({
        status: 400,
        details,
        message: 'Validation failed: command Required',
      });
    },
  );

  it.each(familyFetchers)(
    '%s: an authority refusal keeps its typed code',
    async (_name, call) => {
      vi.mocked(fetch).mockResolvedValue(
        nonOkJsonResponse(
          {
            success: false,
            code: 'station_control_caller_required',
            error: 'This action needs a verified calling session.',
          },
          403,
        ),
      );

      await expect(call()).rejects.toMatchObject({
        status: 403,
        code: 'station_control_caller_required',
        message: 'This action needs a verified calling session.',
      });
    },
  );

  // #2708 A-1b: both families used to throw a plain Error for a 200 carrying
  // `success:false`; the envelope helper's rule keeps the observed status.
  it.each([
    [
      'conversations: searchConversationMessages',
      () => searchConversationMessages(API, 'q'),
    ],
    [
      'orchestration: getOrchestrationSession',
      () => getOrchestrationSession(API, 't1'),
    ],
  ] as const)(
    '%s: a 200 success:false keeps its status and code',
    async (_name, call) => {
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: false, code: 'not_ready', error: 'no' }),
      } as Response);

      const error = await call().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(StationHttpError);
      expect(error).toMatchObject({ status: 200, code: 'not_ready' });
    },
  );

  it('scheduler: the error stays a SchedulerResponseError whose detail is only a string error', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse({ error: { code: 'insufficient_scope' } }, 403),
    );

    const error = await listJobs(API).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SchedulerResponseError);
    expect(error).toMatchObject({
      status: 403,
      code: 'insufficient_scope',
      detail: undefined,
    });
  });

  it('knowledge: an unreadable body still keeps the status it arrived under', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    } as unknown as Response);

    await expect(rebuildKnowledgeIndex(API)).rejects.toMatchObject({
      status: 502,
      message: 'Knowledge API error: 502',
    });
  });

  // #2708 A-1 review: a failure whose body is not JSON (a proxy's HTML 502)
  // keeps its status, as knowledge and scheduler already did.
  const nonJson = (status: number) =>
    new Response('<html>Bad gateway</html>', {
      status,
      headers: { 'content-type': 'text/html' },
    });
  it.each([
    ['skills: fetchSystemSkills', () => fetchSystemSkills(API)],
    ['skills: installRegistrySkill', () => installRegistrySkill(API, 'x')],
    [
      'skills: createLocalSkill',
      () => createLocalSkill(API, { name: 'x', body: 'b' }),
    ],
    [
      'secret bindings: createSecretBinding',
      () => createSecretBinding(API, { id: 'b', name: 'B', authRef: 'env:X' }),
    ],
    [
      'conversations: forkConversation',
      () => forkConversation(API, 'station', 'c1', 'writer'),
    ],
    [
      'conversations: listAgentConversations',
      () => listAgentConversations(API, 'station'),
    ],
    [
      'conversations: getConversationMessages',
      () => getConversationMessages(API, 'station', 'c1'),
    ],
    [
      'conversations: deleteConversation',
      () => deleteConversation(API, 'station', 'c1'),
    ],
    [
      'conversations: listConversationInventory',
      () => listConversationInventory(API),
    ],
    [
      'conversations: acknowledgeConversation',
      () => acknowledgeConversation(API, 'c1', '2026-09-01T00:00:00.000Z'),
    ],
    [
      'read-markers: markRead',
      () =>
        markRead(API, { kind: 'agent-conversation', conversationId: 'c1' }, 1),
    ],
    [
      'read-markers: fetchReadMarkerSummary',
      () =>
        fetchReadMarkerSummary(API, [
          { kind: 'agent-conversation', conversationId: 'c1' },
        ]),
    ],
  ] as const)('%s: a non-JSON 502 keeps its status', async (_name, call) => {
    vi.mocked(fetch).mockResolvedValue(nonJson(502));

    await expect(call()).rejects.toMatchObject({
      name: 'StationHttpError',
      status: 502,
    });

    // An unreadable 2xx is a protocol failure: no failure status to carry.
    vi.mocked(fetch).mockResolvedValue(nonJson(200));
    const protocol = await call().catch((caught: unknown) => caught);
    expect(protocol).toBeInstanceOf(SyntaxError);
  });

  it('plugins: an update refusal keeps its status and never becomes an empty scan', async () => {
    vi.mocked(fetch).mockResolvedValue(nonJson(503));
    await expect(checkPluginUpdates(API)).rejects.toMatchObject({
      status: 503,
    });
  });

  it('plugins: the update check preserves coverage and records', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ updates: [] })),
    );
    await expect(checkPluginUpdates(API)).resolves.toEqual({
      status: 'unknown',
      updates: [],
    });

    const updates = [
      {
        name: 'known',
        currentVersion: '1.0',
        latestVersion: '2.0',
        source: 'registry',
      },
    ];
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ status: 'partial', updates })),
    );
    await expect(checkPluginUpdates(API)).resolves.toEqual({
      status: 'partial',
      updates,
    });

    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ status: 'unavailable', updates: [] })),
    );
    await expect(checkPluginUpdates(API)).resolves.toEqual({
      status: 'unavailable',
      updates: [],
    });
  });

  it('plugins: a refused collection read keeps its details', async () => {
    const details = { formErrors: ['Slow down.'], fieldErrors: {} };
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({ success: false, error: 'Too many requests', details }),
        {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '7' },
        },
      ),
    );

    const failure = await listPlugins(API).catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(PluginCollectionHttpError);
    // #2708 A-2: the shared Retry-After parser, through the envelope helper.
    expect(failure).toMatchObject({
      status: 429,
      details,
      retryAfterMs: 7000,
    });
  });

  it('plugins: an unreadable failure keeps its status on the collection error', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response('<html>Bad gateway</html>', { status: 502 }),
    );

    const failure = await listPlugins(API).catch((caught: unknown) => caught);

    expect(failure).toBeInstanceOf(PluginCollectionHttpError);
    expect(failure).toMatchObject({
      status: 502,
      envelope: {
        success: false,
        error: 'Plugin request failed with HTTP 502',
      },
    });
  });

  it.each([
    ['previewPluginRecovery', () => previewPluginRecovery(API, 'demo')],
    [
      'confirmInterruptedPluginChange',
      () => confirmInterruptedPluginChange(API, 'demo', 'change-1'),
    ],
    ['deletePluginFilesPutAside', () => deletePluginFilesPutAside(API, 'demo')],
    [
      'recoverPlugin',
      () =>
        recoverPlugin(API, 'demo', {
          recoveryRevision: 'r1',
          consent: {
            grantRevision: 'g1',
            permissions: [],
            contentDigest: 'sha256:x',
            dependencies: [],
          },
        }),
    ],
  ] as const)(
    'plugins: %s keeps a refusal’s status, code and details',
    async (_name, call) => {
      const details = { formErrors: [], fieldErrors: { consent: ['Stale.'] } };
      vi.mocked(fetch).mockResolvedValue(
        nonOkJsonResponse(
          {
            success: false,
            code: 'plugin_recovery_stale',
            error: 'Validation failed',
            details,
          },
          409,
        ),
      );

      const failure = await call().catch((caught: unknown) => caught);

      expect(failure).toBeInstanceOf(StationHttpError);
      expect(failure).toMatchObject({
        status: 409,
        code: 'plugin_recovery_stale',
        details,
        message: 'Validation failed: consent Stale.',
      });
    },
  );

  // `list_plugins` relays `PluginCollectionHttpError.envelope` whole, so the
  // code has to be ON the envelope, not only on the error.
  it('plugins: a refused collection read keeps the typed code on its envelope', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse(
        {
          success: false,
          code: 'station_control_caller_required',
          error: 'This action needs a verified calling session.',
        },
        403,
      ),
    );

    const error = await listPlugins(API).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PluginCollectionHttpError);
    expect(error).toBeInstanceOf(StationHttpError);
    expect(error).toMatchObject({
      status: 403,
      code: 'station_control_caller_required',
      envelope: {
        success: false,
        code: 'station_control_caller_required',
        error: 'This action needs a verified calling session.',
      },
    });
  });

  it('skills: fetchSystemSkills surfaces the server error body on a non-2xx response', async () => {
    vi.mocked(fetch).mockResolvedValue(
      nonOkJsonResponse({ success: false, error: 'skills unavailable' }),
    );

    await expect(fetchSystemSkills('http://example.test')).rejects.toThrow(
      'skills unavailable',
    );
  });
});
