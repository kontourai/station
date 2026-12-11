import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { z } from 'zod/v3';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { AccountPreferencesStore } from '../../../services/identity/account-preferences.js';
import { createAccountPreferencesRoutes } from '../account-preferences.js';

const makeTempDir = trackTempDirs();

async function fixture() {
  const home = makeTempDir('station-account-preferences-');
  const app = new Hono();
  const build = () =>
    createAccountPreferencesRoutes({
      store: new AccountPreferencesStore(home),
      resolvePrincipal: (c) =>
        humanPrincipal(
          c.req.header('x-test-person') === 'unbound' ? 'device' : 'fixture',
          c.req.header('x-test-person') === 'other' ? 'other' : 'person',
          'Fixture person',
        ),
      tenantId: (request) => request.headers.get('x-test-tenant') ?? undefined,
      isInternal: (request) => request.headers.has('x-test-internal'),
    });
  app.route('/api/me', build());
  const call = (
    patch?: unknown,
    headers?: Record<string, string | undefined>,
    target = app,
  ) =>
    target.request('/api/me/preferences', {
      method: patch === undefined ? 'GET' : 'PATCH',
      headers: new Headers(
        Object.entries({
          ...headers,
          'Content-Type': 'application/json',
        }).filter((pair): pair is [string, string] => pair[1] !== undefined),
      ),
      ...(patch === undefined ? {} : { body: JSON.stringify(patch) }),
    });
  return { home, call, build };
}

describe('account preference HTTP persistence', () => {
  test('answer width persists across devices and restart, validates choices, and resets independently', async () => {
    const f = await fixture();
    for (const chatAnswerWidth of ['comfortable', 'wide', 'full']) {
      expect(
        (await f.call({ chatAnswerWidth }, { 'x-test-device': 'phone' }))
          .status,
      ).toBe(200);
      const restarted = new Hono().route('/api/me', f.build());
      expect(
        await (
          await f.call(undefined, { 'x-test-device': 'desktop' }, restarted)
        ).json(),
      ).toMatchObject({
        data: { values: { chatAnswerWidth } },
      });
    }
    expect((await f.call({ chatAnswerWidth: 'unbounded' })).status).toBe(400);
    expect(await (await f.call()).json()).toMatchObject({
      data: { values: { chatAnswerWidth: 'full' } },
    });
    expect(
      (await f.call({ chatAnswerWidth: null, theme: 'dark' })).status,
    ).toBe(200);
    expect(await (await f.call()).json()).toMatchObject({
      data: { values: { theme: 'dark' } },
    });
    const reset = (await (await f.call()).json()) as {
      data: { values: Record<string, unknown> };
    };
    expect(reset.data.values).not.toHaveProperty('chatAnswerWidth');
  });

  test('two devices of one person share durable preferences while another person and tenant remain separate', async () => {
    const f = await fixture();
    expect((await f.call()).status).toBe(200);
    expect(
      (
        await f.call(
          { theme: 'light', interactiveApprovalModes: { codex: 'never' } },
          { 'x-test-device': 'phone' },
        )
      ).status,
    ).toBe(200);
    const desktop = await f.call(undefined, { 'x-test-device': 'desktop' });
    expect(await desktop.json()).toMatchObject({
      data: {
        values: {
          theme: 'light',
          interactiveApprovalModes: { codex: 'never' },
        },
      },
    });
    for (const headers of [
      { 'x-test-person': 'other' },
      { 'x-test-tenant': 'other-tenant' },
    ]) {
      expect(await (await f.call(undefined, headers)).json()).toMatchObject({
        data: { values: {} },
      });
    }
    const restarted = new Hono().route('/api/me', f.build());
    expect(
      await (await f.call(undefined, undefined, restarted)).json(),
    ).toEqual(await (await f.call()).json());
  });

  test('independent concurrent field updates survive, and reset removes only the named account preference', async () => {
    const f = await fixture();
    const results = await Promise.all([
      f.call({ theme: 'light' }),
      f.call({ diffWrap: true }),
    ]);
    expect(results.map((response) => response.status)).toEqual([200, 200]);
    expect(await (await f.call()).json()).toMatchObject({
      data: { values: { theme: 'light', diffWrap: true } },
    });
    const store = new AccountPreferencesStore(f.home);
    const owner = {
      principalId: humanPrincipal('fixture', 'person', 'Fixture person').id,
    };
    await store.patch(owner, { theme: 'dark', chatShowReasoning: true }, true);
    expect(store.read(owner).values).toMatchObject({
      theme: 'light',
      chatShowReasoning: true,
    });
    await store.patch(owner, { interactiveApprovalModes: { codex: 'auto' } });
    await store.patch(owner, { interactiveApprovalModes: { claude: 'ask' } });
    await store.patch(owner, { interactiveApprovalModes: { codex: null } });
    expect(store.read(owner).values.interactiveApprovalModes).toEqual({
      claude: 'ask',
    });
    await store.patch(owner, {
      chatShowReasoning: null,
      interactiveApprovalModes: null,
    });
    expect((await f.call({ theme: null })).status).toBe(200);
    expect(await (await f.call()).json()).toMatchObject({
      success: true,
      data: { schemaVersion: 1, values: { diffWrap: true } },
    });
  });

  test.each([
    { chatDockWidth: 500 },
    { sttProvider: 'remote' },
    { principalId: 'another-person' },
    { featureSettings: { pushNotificationsEnabled: true } },
    { approvalGrant: 'full-access' },
    { interactiveApprovalModes: { unknown: 'never' } },
    { interactiveApprovalDefault: 'connection-default' },
    { interactiveApprovalModes: { opencode: 'connection-default' } },
    { chatFontSize: 200 },
    { modelPickerPreferences: { favorites: ['x'] } },
  ])(
    'rejects nonportable, unknown, or malformed input %j without changing saved state',
    async (patch) => {
      const f = await fixture();
      expect((await f.call({ theme: 'dark' })).status).toBe(200);
      expect((await f.call(patch)).status).toBe(400);
      expect(await (await f.call()).json()).toMatchObject({
        data: { values: { theme: 'dark' } },
      });
    },
  );

  test('a stale composite replacement is refused instead of losing another device’s favorites', async () => {
    const f = await fixture();
    const first = (await (await f.call()).json()) as {
      data: { revision: string };
    };
    const picker = { favorites: ['a'], recents: [], hidden: [], order: [] };
    expect(
      (
        await f.call(
          { modelPickerPreferences: picker },
          { 'If-Match': first.data.revision },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await f.call(
          { modelPickerPreferences: { ...picker, favorites: ['b'] } },
          { 'If-Match': first.data.revision },
        )
      ).status,
    ).toBe(409);
    expect(await (await f.call()).json()).toMatchObject({
      data: { values: { modelPickerPreferences: { favorites: ['a'] } } },
    });
  });

  test('unbound devices and internal callers cannot store personal preferences', async () => {
    const f = await fixture();
    for (const headers of [
      { 'x-test-person': 'unbound' },
      { 'x-test-internal': 'true' },
    ]) {
      expect((await f.call(undefined, headers)).status).toBe(403);
      expect((await f.call({ theme: 'dark' }, headers)).status).toBe(403);
    }
    expect(await (await f.call()).json()).toMatchObject({
      data: { values: {} },
    });
  });

  test('color-theme ids round-trip as ids, including a family this server has never heard of', async () => {
    const f = await fixture();
    // A newer client may name a family the UI catalog here does not have; the
    // server keeps the id (the UI resolves an unknown one to Station) instead
    // of refusing the whole patch.
    expect(
      (
        await f.call({
          colorTheme: 'some-future-family',
          colorThemeFlavor: 'mocha',
          colorThemeAccent: 'mauve',
        })
      ).status,
    ).toBe(200);
    expect(await (await f.call()).json()).toMatchObject({
      data: {
        values: {
          colorTheme: 'some-future-family',
          colorThemeFlavor: 'mocha',
          colorThemeAccent: 'mauve',
        },
      },
    });
    // Null resets to the family default, as for every account preference.
    expect((await f.call({ colorThemeFlavor: null })).status).toBe(200);
    const after = (await (await f.call()).json()) as {
      data: { values: Record<string, unknown> };
    };
    expect(after.data.values).not.toHaveProperty('colorThemeFlavor');
    // An id is still parsed: not text, markup or an unbounded string.
    for (const colorTheme of ['Catppuccin', '<style>', '', 'a'.repeat(49), 42])
      expect((await f.call({ colorTheme })).status).toBe(400);
    expect((await f.call({ colorThemeAccent: 'x y' })).status).toBe(400);
  });

  test('a strict older server can read and update preferences without losing newer choices', async () => {
    // Verbatim from src-server/services/identity/account-preferences.ts at
    // e880e9c9203 (the last main without color themes): that reader parses
    // its document strictly, so one unknown key would fail every account
    // preference after a downgrade or with a shared home.
    const list = z.array(z.string().min(1).max(1024)).max(512);
    const mode = z.enum(['ask', 'auto', 'never']);
    const fields = {
      theme: z.enum(['light', 'dark']),
      accentColor: z.string().max(128).nullable(),
      diffStyle: z.enum(['unified', 'split']),
      diffWrap: z.boolean(),
      chatShowReasoning: z.boolean(),
      chatShowToolDetails: z.boolean(),
      chatFontSize: z.number().int().min(10).max(24).nullable(),
      chatDockAutoHide: z.boolean(),
      confirmConversationDelete: z.boolean(),
      developerToolsEnabled: z.boolean(),
      modelPickerPreferences: z
        .object({ favorites: list, recents: list, hidden: list, order: list })
        .strict(),
      smoothReveal: z.boolean(),
      bufferedDelivery: z.boolean(),
      interactiveApprovalModes: z
        .object({
          codex: mode.optional(),
          claude: mode.optional(),
          muse: mode.optional(),
        })
        .strict(),
    };
    const oldDocument = z
      .object({
        schemaVersion: z.literal(1),
        values: z.object(fields).partial().strict(),
      })
      .strict();

    const f = await fixture();
    expect(
      (
        await f.call({
          theme: 'light',
          interactiveApprovalDefault: 'auto',
          interactiveApprovalModes: { codex: 'ask', opencode: 'never' },
          colorTheme: 'catppuccin',
          colorThemeFlavor: 'frappe',
          colorThemeAccent: 'pink',
          density: 'compact',
          motion: 'reduce',
          chatDefaultSendMode: 'steer',
        })
      ).status,
    ).toBe(200);
    const dir = join(f.home, 'config', 'account-preferences');
    const files = (await readdir(dir)).filter((name) => name.endsWith('.json'));
    const mainFile = files.find((name) => /^[a-f0-9]{64}\.json$/.test(name))!;
    // Main, appearance, approval and chat send-mode files.
    expect(files).toHaveLength(4);
    // The old reader opens only <key>.json, and it parses.
    const old = oldDocument.parse(
      JSON.parse(await readFile(join(dir, mainFile), 'utf8')),
    );
    expect(old.values).toEqual({
      theme: 'light',
      interactiveApprovalModes: { codex: 'ask' },
    });
    old.values.interactiveApprovalModes = { codex: 'auto', claude: 'ask' };
    await writeFile(join(dir, mainFile), JSON.stringify(old));
    const restarted = new Hono().route('/api/me', f.build());
    // The upgraded server combines the older write with the saved sidecars.
    expect(await (await f.call(undefined, {}, restarted)).json()).toMatchObject(
      {
        data: {
          values: {
            theme: 'light',
            interactiveApprovalDefault: 'auto',
            chatDefaultSendMode: 'steer',
            interactiveApprovalModes: {
              codex: 'auto',
              claude: 'ask',
              opencode: 'never',
            },
            colorTheme: 'catppuccin',
            colorThemeFlavor: 'frappe',
            colorThemeAccent: 'pink',
            density: 'compact',
            motion: 'reduce',
          },
        },
      },
    );
    for (const header of [
      { 'x-test-person': 'other' },
      { 'x-test-tenant': 'other' },
    ]) {
      const other = (await (await f.call(undefined, header)).json()) as {
        data: { values: Record<string, unknown> };
      };
      // Another person has set nothing; the pin list is always present.
      expect(other.data.values).toEqual({ customizePins: [] });
    }
    const reset = await f.call({
      interactiveApprovalDefault: null,
      interactiveApprovalModes: { opencode: null },
    });
    expect(reset.status).toBe(200);
    const resetBody = (await reset.json()) as {
      data: { values: Record<string, unknown> };
    };
    const resetValues = resetBody.data.values;
    expect(resetValues.interactiveApprovalModes).toEqual({
      codex: 'auto',
      claude: 'ask',
    });
    expect(resetValues).not.toHaveProperty('interactiveApprovalDefault');
  });

  test.each([null, 'queue'])(
    'persists a scoped Steer default and clears it with %s',
    async (reset) => {
      const f = await fixture();
      expect((await f.call({ chatDefaultSendMode: 'steer' })).status).toBe(200);
      expect((await f.call({ chatDefaultSendMode: 'later' })).status).toBe(400);
      const restarted = new Hono().route('/api/me', f.build());
      expect(
        await (await f.call(undefined, undefined, restarted)).json(),
      ).toMatchObject({
        data: { values: { chatDefaultSendMode: 'steer' } },
      });
      for (const headers of [
        { 'x-test-person': 'other' },
        { 'x-test-tenant': 'other' },
      ]) {
        const result = (await (
          await f.call(undefined, headers, restarted)
        ).json()) as { data: { values: Record<string, unknown> } };
        expect(result.data.values).not.toHaveProperty('chatDefaultSendMode');
      }
      expect((await f.call({ chatDefaultSendMode: reset })).status).toBe(200);
      const result = (await (
        await f.call(undefined, undefined, restarted)
      ).json()) as { data: { values: Record<string, unknown> } };
      expect(result.data.values).not.toHaveProperty('chatDefaultSendMode');
    },
  );

  describe('Customize pins', () => {
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    type Headers = Record<string, string | undefined>;
    const send = (f: Fixture, customizePinOp: unknown, headers?: Headers) =>
      f.call({ customizePinOp }, headers);
    const pins = async (f: Fixture, headers?: Headers, target?: Hono) =>
      (
        (await (await f.call(undefined, headers, target)).json()) as {
          data: { values: { customizePins?: string[] } };
        }
      ).data.values.customizePins;
    const pinAll = async (f: Fixture, ids: string[], headers?: Headers) => {
      for (const id of ids)
        expect((await send(f, { op: 'pin', id }, headers)).status).toBe(200);
    };

    test('answer with a list even when nothing is pinned, so a Station that cannot store pins is told apart', async () => {
      const f = await fixture();
      expect(await pins(f)).toEqual([]);
      await pinAll(f, ['tools']);
      expect(await pins(f)).toEqual(['tools']);
    });

    test('round-trip the pin order across devices and restart, and a move swaps two neighbours', async () => {
      const f = await fixture();
      await pinAll(f, ['providers', 'tools', 'agents'], {
        'x-test-device': 'phone',
      });
      const restarted = new Hono().route('/api/me', f.build());
      expect(await pins(f, { 'x-test-device': 'desktop' }, restarted)).toEqual([
        'providers',
        'tools',
        'agents',
      ]);
      expect(
        (
          await send(f, {
            op: 'move',
            id: 'agents',
            place: 'before',
            over: 'tools',
          })
        ).status,
      ).toBe(200);
      expect(await pins(f, undefined, restarted)).toEqual([
        'providers',
        'agents',
        'tools',
      ]);
    });

    test('two devices that last read the same list keep both devices changes', async () => {
      const f = await fixture();
      await pinAll(f, ['providers']);
      // Both devices hold [providers]. One pins Tools and Agents; the other,
      // still holding its old copy, pins Engines. No write names the list, so
      // none can put an old copy back.
      await pinAll(f, ['tools', 'agents'], { 'x-test-device': 'first' });
      await pinAll(f, ['engines'], { 'x-test-device': 'second' });
      expect(await pins(f)).toEqual([
        'providers',
        'tools',
        'agents',
        'engines',
      ]);
    });

    test('a stale reorder or unpin does not bring back an item another device unpinned', async () => {
      const f = await fixture();
      await pinAll(f, ['providers', 'tools', 'engines']);
      // Another device unpins Tools.
      expect((await send(f, { op: 'unpin', id: 'tools' })).status).toBe(200);
      // This device still shows Tools and asks to move Engines above it, then
      // to unpin it again. Neither does anything to the list.
      expect(
        (
          await send(f, {
            op: 'move',
            id: 'engines',
            place: 'before',
            over: 'tools',
          })
        ).status,
      ).toBe(200);
      // The reorder alone brings nothing back.
      expect(await pins(f)).toEqual(['providers', 'engines']);
      expect((await send(f, { op: 'unpin', id: 'tools' })).status).toBe(200);
      expect(await pins(f)).toEqual(['providers', 'engines']);
    });

    test('pinning an item twice lists it once, and the last unpin leaves an empty list', async () => {
      const f = await fixture();
      await pinAll(f, ['tools', 'tools']);
      expect(await pins(f)).toEqual(['tools']);
      expect((await send(f, { op: 'unpin', id: 'tools' })).status).toBe(200);
      expect(await pins(f)).toEqual([]);
    });

    test('belong to one person and tenant, and sit beside the other preferences', async () => {
      const f = await fixture();
      expect((await f.call({ theme: 'light' })).status).toBe(200);
      expect((await send(f, { op: 'pin', id: 'engines' })).status).toBe(200);
      for (const headers of [
        { 'x-test-person': 'other' },
        { 'x-test-tenant': 'other' },
      ])
        expect(await pins(f, headers)).toEqual([]);
      expect((await f.call({ theme: 'dark' })).status).toBe(200);
      expect(await pins(f)).toEqual(['engines']);
      await pinAll(f, ['tools']);
      expect(await (await f.call()).json()).toMatchObject({
        data: {
          values: { theme: 'dark', customizePins: ['engines', 'tools'] },
        },
      });
    });

    test('refuse a pin past the limit, keep every stored id, and still allow an unpin', async () => {
      const f = await fixture();
      const ids = Array.from({ length: 32 }, (_, i) => `item-${i}`);
      await pinAll(f, ids);
      const full = await send(f, { op: 'pin', id: 'tools' });
      expect(full.status).toBe(422);
      expect(await full.json()).toEqual({
        error: { code: 'customize_pins_full' },
      });
      expect(await pins(f)).toEqual(ids);
      // Pinning what is already there is not an addition.
      expect((await send(f, { op: 'pin', id: 'item-3' })).status).toBe(200);
      expect((await send(f, { op: 'unpin', id: 'item-0' })).status).toBe(200);
      expect((await send(f, { op: 'pin', id: 'tools' })).status).toBe(200);
      expect(await pins(f)).toEqual([...ids.slice(1), 'tools']);
    });

    test.each([
      ['an unknown operation', { op: 'sort', id: 'tools' }],
      ['an id with a capital', { op: 'pin', id: 'Tools' }],
      ['an empty id', { op: 'pin', id: '' }],
      [
        'a move with no neighbour',
        { op: 'move', id: 'tools', place: 'before' },
      ],
      ['a move with no side', { op: 'move', id: 'tools', over: 'agents' }],
      [
        'a move to an unknown side',
        { op: 'move', id: 'tools', place: 'above', over: 'agents' },
      ],
      ['an extra field', { op: 'pin', id: 'tools', first: true }],
      ['a value that is not an operation', 'tools'],
    ])('refuse %s and keep the pins it had', async (_name, customizePinOp) => {
      const f = await fixture();
      await pinAll(f, ['agents']);
      expect((await send(f, customizePinOp)).status).toBe(400);
      expect(await pins(f)).toEqual(['agents']);
    });

    test('a move states the order meant, so a stale device repeating another device’s reorder changes nothing', async () => {
      const f = await fixture();
      await pinAll(f, ['agents', 'tools']);
      // Both devices show [agents, tools]. Device A moves Tools up: Tools
      // goes before Agents. Device B, still stale, moves Agents down: Agents
      // goes after Tools. Both mean Tools first, and both succeed.
      expect(
        (
          await send(f, {
            op: 'move',
            id: 'tools',
            place: 'before',
            over: 'agents',
          })
        ).status,
      ).toBe(200);
      expect(await pins(f)).toEqual(['tools', 'agents']);
      expect(
        (
          await send(f, {
            op: 'move',
            id: 'agents',
            place: 'after',
            over: 'tools',
          })
        ).status,
      ).toBe(200);
      expect(await pins(f)).toEqual(['tools', 'agents']);
    });

    test('a move places the item immediately before or after the other, wherever each was', async () => {
      const f = await fixture();
      await pinAll(f, ['a', 'b', 'c', 'd']);
      const move = (id: string, place: 'before' | 'after', over: string) =>
        send(f, { op: 'move', id, place, over });
      await move('d', 'before', 'b');
      expect(await pins(f)).toEqual(['a', 'd', 'b', 'c']);
      await move('a', 'after', 'c');
      expect(await pins(f)).toEqual(['d', 'b', 'c', 'a']);
      // Itself, or an item that is not pinned: nothing.
      await move('b', 'before', 'b');
      await move('b', 'before', 'gone');
      await move('gone', 'after', 'b');
      expect(await pins(f)).toEqual(['d', 'b', 'c', 'a']);
    });

    test('refuse a pin operation that comes with another preference, and write none of it', async () => {
      const f = await fixture();
      await pinAll(f, ['agents']);
      for (const companion of [
        { theme: 'light' },
        { chatDefaultSendMode: 'steer' },
        { density: 'compact' },
      ]) {
        const response = await f.call({
          ...companion,
          customizePinOp: { op: 'pin', id: 'tools' },
        });
        expect(response.status).toBe(400);
      }
      const after = (await (await f.call()).json()) as {
        data: { values: Record<string, unknown> };
      };
      expect(after.data.values).toEqual({ customizePins: ['agents'] });
    });

    test('a pin refused for a full list saves nothing beside it', async () => {
      const f = await fixture();
      await pinAll(
        f,
        Array.from({ length: 32 }, (_, i) => `item-${i}`),
      );
      const response = await f.call({
        theme: 'light',
        customizePinOp: { op: 'pin', id: 'tools' },
      });
      expect(response.status).toBe(400);
      const after = (await (await f.call()).json()) as {
        data: { values: Record<string, unknown> };
      };
      expect(after.data.values).not.toHaveProperty('theme');
      expect((after.data.values.customizePins as string[]).length).toBe(32);
    });

    test('refuse a whole list: a device that read the list earlier must not write it back', async () => {
      const f = await fixture();
      await pinAll(f, ['agents']);
      expect((await f.call({ customizePins: ['tools'] })).status).toBe(400);
      expect(await pins(f)).toEqual(['agents']);
    });

    test('are kept in a file of their own, so an older server never opens them', async () => {
      const f = await fixture();
      expect((await f.call({ theme: 'light' })).status).toBe(200);
      expect((await send(f, { op: 'pin', id: 'providers' })).status).toBe(200);
      const dir = join(f.home, 'config', 'account-preferences');
      const files = (await readdir(dir)).filter((name) =>
        name.endsWith('.json'),
      );
      const mainFile = files.find((name) => /^[a-f0-9]{64}\.json$/.test(name))!;
      expect(files).toHaveLength(2);
      expect(JSON.parse(await readFile(join(dir, mainFile), 'utf8'))).toEqual({
        schemaVersion: 1,
        values: { theme: 'light' },
      });
    });

    test('leave the model picker revision and the other preferences alone', async () => {
      const f = await fixture();
      const picker = { favorites: ['a'], recents: [], hidden: [], order: [] };
      const initial = (await (await f.call()).json()) as {
        data: { revision: string };
      };
      const first = (await (
        await f.call(
          { modelPickerPreferences: picker },
          { 'If-Match': initial.data.revision },
        )
      ).json()) as { data: { revision: string } };
      await pinAll(f, ['tools']);
      const after = (await (await f.call()).json()) as {
        data: { revision: string };
      };
      expect(after.data.revision).toBe(first.data.revision);
      expect((await f.call({ chatDefaultSendMode: 'steer' })).status).toBe(200);
      expect(await pins(f)).toEqual(['tools']);
    });
  });

  test('density and motion persist across devices and restart, validate choices, and reset (#4692)', async () => {
    const f = await fixture();
    expect(
      (
        await f.call(
          { density: 'compact', motion: 'reduce' },
          { 'x-test-device': 'phone' },
        )
      ).status,
    ).toBe(200);
    const restarted = new Hono().route('/api/me', f.build());
    expect(
      await (
        await f.call(undefined, { 'x-test-device': 'desktop' }, restarted)
      ).json(),
    ).toMatchObject({
      data: { values: { density: 'compact', motion: 'reduce' } },
    });
    for (const patch of [
      { density: 'roomy' },
      { density: 13 },
      { motion: 'full' },
    ])
      expect((await f.call(patch)).status).toBe(400);
    expect((await f.call({ density: null, motion: null })).status).toBe(200);
    const reset = (await (await f.call()).json()) as {
      data: { values: Record<string, unknown> };
    };
    expect(reset.data.values).not.toHaveProperty('density');
    expect(reset.data.values).not.toHaveProperty('motion');
  });

  test('a key written by a newer server is kept on write and left out of the view', async () => {
    const f = await fixture();
    await f.call({ theme: 'dark' });
    const dir = join(f.home, 'config', 'account-preferences');
    const [file] = (await readdir(dir)).filter((name) =>
      name.endsWith('.json'),
    );
    const path = join(dir, file!);
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        values: { theme: 'dark', someFutureKey: { nested: true } },
      }),
    );
    const read = (await (await f.call()).json()) as {
      data: { values: Record<string, unknown> };
    };
    // The pins list is always answered, so a client can tell this server stores them.
    expect(read.data.values).toEqual({ theme: 'dark', customizePins: [] });
    expect((await f.call({ diffWrap: true })).status).toBe(200);
    expect(JSON.parse(await readFile(path, 'utf8')).values).toEqual({
      theme: 'dark',
      diffWrap: true,
      someFutureKey: { nested: true },
    });
    // A known key is still validated.
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, values: { theme: 'sepia' } }),
    );
    expect((await f.call()).status).toBe(503);
  });

  test('a corrupt saved record is reported rather than replaced by defaults or a later patch', async () => {
    const f = await fixture();
    await f.call({ theme: 'light' });
    const [file] = await readdir(join(f.home, 'config', 'account-preferences'));
    const path = join(f.home, 'config', 'account-preferences', file!);
    await writeFile(path, '{broken');
    expect((await f.call()).status).toBe(503);
    expect((await f.call({ diffWrap: false })).status).toBe(503);
    expect(await readFile(path, 'utf8')).toBe('{broken');
  });
});

describe('interruption and snooze preferences', () => {
  const responseShape = z.object({
    data: z.object({
      supportsInterruptionPreferences: z.literal(true),
      values: z.record(z.unknown()),
    }),
  });
  async function readValues(response: Response) {
    expect(response.status).toBe(200);
    return responseShape.parse(await response.json()).data.values;
  }

  test('two devices can change different kinds and reset only the kind they name', async () => {
    const f = await fixture();
    const empty = await readValues(await f.call());
    expect(empty).not.toHaveProperty('interruptions');
    expect(empty).not.toHaveProperty('snoozeShortcuts');
    const responses = await Promise.all([
      f.call(
        { interruptions: { 'chat-finished': 'popup' } },
        { 'x-test-device': 'phone' },
      ),
      f.call(
        { interruptions: { 'future-kind': 'off' } },
        { 'x-test-device': 'desktop' },
      ),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect((await readValues(await f.call())).interruptions).toEqual({
      'chat-finished': 'popup',
      'future-kind': 'off',
    });
    const memberReset = await f.call({
      interruptions: { 'chat-finished': null },
    });
    expect(memberReset.status).toBe(200);
    expect((await readValues(memberReset)).interruptions).toEqual({
      'future-kind': 'off',
    });

    const reset = await f.call({ interruptions: null });
    expect(reset.status).toBe(200);
    expect(await readValues(reset)).not.toHaveProperty('interruptions');
  });

  test.each([
    { interruptions: { approval: 'off' } },
    { interruptions: { 'access-request': 'off' } },
    { interruptions: { 'Upper-case': 'bell' } },
    { interruptions: { mention: 'silent' } },
    {
      interruptions: Object.fromEntries(
        Array.from({ length: 33 }, (_, index) => [`kind-${index}`, 'bell']),
      ),
    },
    { snoozeShortcuts: [] },
    { snoozeShortcuts: ['next-week', 'next-week'] },
    {
      snoozeShortcuts: [
        'in-1-hour',
        'in-3-hours',
        'this-evening',
        'this-weekend',
        'next-week',
      ],
    },
    { snoozeShortcuts: ['Invalid'] },
  ])('refuses invalid interruption or snooze choices %j', async (patch) => {
    const f = await fixture();
    expect(
      (
        await f.call({
          interruptions: { mention: 'off' },
          snoozeShortcuts: ['this-weekend'],
        })
      ).status,
    ).toBe(200);
    expect((await f.call(patch)).status).toBe(400);
    expect(await readValues(await f.call())).toMatchObject({
      interruptions: { mention: 'off' },
      snoozeShortcuts: ['this-weekend'],
    });
  });

  test('the 32-kind limit also applies across individually valid patches', async () => {
    const f = await fixture();
    const interruptions = Object.fromEntries(
      Array.from({ length: 32 }, (_, index) => [`kind-${index}`, 'bell']),
    );
    expect((await f.call({ interruptions })).status).toBe(200);
    expect(
      (await f.call({ interruptions: { mention: 'off' }, theme: 'dark' }))
        .status,
    ).toBe(400);
    expect(await readValues(await f.call())).not.toHaveProperty('theme');
    expect((await readValues(await f.call())).interruptions).toEqual(
      interruptions,
    );
  });

  test('a stale model-picker revision leaves a companion interruption patch unapplied', async () => {
    const f = await fixture();
    const response = await f.call(
      {
        modelPickerPreferences: {
          favorites: [],
          recents: [],
          hidden: [],
          order: [],
        },
        interruptions: { mention: 'off' },
      },
      { 'If-Match': 'stale' },
    );
    expect(response.status).toBe(409);
    expect(await readValues(await f.call())).not.toHaveProperty(
      'interruptions',
    );
  });

  test('a newer sibling keeps unknown values through a downgrade and current writes', async () => {
    const f = await fixture();
    expect((await f.call({ interruptions: { mention: 'bell' } })).status).toBe(
      200,
    );
    const directory = join(f.home, 'config', 'account-preferences');
    const [sibling] = await readdir(directory);
    const path = join(directory, sibling);
    const futureKinds = Object.fromEntries(
      Array.from({ length: 32 }, (_, index) => [`future-${index}`, 'bell']),
    );
    const unknownChoices = {
      approval: 'off',
      'future-choice': 'quiet-v2',
      ...futureKinds,
    };
    const snoozeShortcuts = [
      'next-week',
      'this-weekend',
      'in-3-hours',
      'tomorrow-morning',
      'in-1-hour',
    ];
    const futureMetadata = { version: 2 };
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        values: {
          interruptions: { ...unknownChoices, mention: 'bell' },
          snoozeShortcuts,
          futureMetadata,
        },
      }),
    );
    const before = await readFile(path, 'utf8');
    const current = await readValues(await f.call());
    expect(current.interruptions).toMatchObject({ mention: 'bell' });
    expect(Object.keys(current.interruptions as object)).toHaveLength(32);
    expect(current.interruptions).not.toHaveProperty('future-choice');
    expect(current.interruptions).not.toHaveProperty('approval');
    expect(current).not.toHaveProperty('snoozeShortcuts');
    expect(await readValues(await f.call({ theme: 'dark' }))).toEqual({
      ...current,
      theme: 'dark',
    });
    expect(await readFile(path, 'utf8')).toBe(before);
    const updated = await readValues(
      await f.call({ interruptions: { mention: 'popup' } }),
    );
    expect(updated.interruptions).toMatchObject({ mention: 'popup' });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      schemaVersion: 1,
      values: {
        interruptions: { ...unknownChoices, mention: 'popup' },
        snoozeShortcuts,
        futureMetadata,
      },
    });
  });

  test('the new keys survive restart in a sibling while the strict legacy reader still accepts the main file', async () => {
    const f = await fixture();
    expect((await f.call({ theme: 'dark' })).status).toBe(200);
    const directory = join(f.home, 'config', 'account-preferences');
    const [main] = await readdir(directory);
    const mainPath = join(directory, main);
    const before = await readFile(mainPath, 'utf8');
    const first = await f.call({
      interruptions: { 'monitor-result': 'popup' },
      snoozeShortcuts: ['next-week', 'future-shortcut'],
    });
    expect(first.status).toBe(200);
    const next = await f.call({
      snoozeShortcuts: ['tomorrow-morning', 'future-shortcut'],
    });
    expect(next.status).toBe(200);
    const restarted = new Hono().route('/api/me', f.build());
    const response = await f.call(undefined, undefined, restarted);
    expect(response.status).toBe(200);
    const values = {
      interruptions: { 'monitor-result': 'popup' },
      snoozeShortcuts: ['tomorrow-morning', 'future-shortcut'],
    };
    expect(await readValues(response)).toMatchObject(values);

    const mainBytes = await readFile(mainPath, 'utf8');
    expect(mainBytes).toBe(before);
    const legacy = z
      .object({
        schemaVersion: z.literal(1),
        values: z.object({ theme: z.enum(['light', 'dark']) }).strict(),
      })
      .strict();
    expect(legacy.parse(JSON.parse(mainBytes)).values).toEqual({
      theme: 'dark',
    });
    expect(
      JSON.parse(
        await readFile(
          join(directory, main.replace(/\.json$/, '.interruptions.json')),
          'utf8',
        ),
      ),
    ).toEqual({ schemaVersion: 1, values });
    const reset = await f.call({ snoozeShortcuts: null });
    expect(reset.status).toBe(200);
    expect(await readValues(reset)).toMatchObject({
      interruptions: values.interruptions,
    });
    expect(await readValues(await f.call())).not.toHaveProperty(
      'snoozeShortcuts',
    );
  });
});
