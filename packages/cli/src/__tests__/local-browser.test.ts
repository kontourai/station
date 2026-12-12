import { afterEach, describe, expect, test, vi } from 'vitest';
import { runOpenCommand } from '../commands/local-browser.js';

describe('packaged local browser open', () => {
  const instance = {
    type: 'sidecar' as const,
    port: 3492,
    uiPort: 5492,
    pid: 123,
  };
  afterEach(() => vi.unstubAllGlobals());

  test.each([
    ['matching', Response.json({ environmentId: 'target' }), undefined],
    [
      'different',
      Response.json({ environmentId: 'other' }),
      'different Station',
    ],
    ['refused', new Response(null, { status: 403 }), '--allowed-origin='],
  ])(
    'checks a %s dev proxy before authorizing a browser',
    async (_, proxy, error) => {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({ environmentId: 'target' }))
        .mockResolvedValueOnce(proxy);
      vi.stubGlobal('fetch', fetch);
      const token = 'a'.repeat(43);
      const open = vi.fn().mockResolvedValue(true);
      const mintToken = vi.fn().mockResolvedValue(token);
      const stdout = vi.fn();
      const command = runOpenCommand(['--dev-ui-port=40493'], {
        readRegistry: () => ({ version: 1, instances: { preview: instance } }),
        isLive: () => true,
        mintToken,
        open,
        stdout,
      });
      if (error) {
        await expect(command).rejects.toThrow(error);
        expect(mintToken).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
      } else {
        await command;
        expect(open).toHaveBeenCalledWith(
          `http://127.0.0.1:40493/#station-ui-bootstrap=${token}`,
        );
        expect(JSON.stringify(stdout.mock.calls)).not.toContain(token);
      }
      expect(fetch.mock.calls[1][1]?.headers).toMatchObject({
        Origin: 'http://127.0.0.1:40493',
      });
    },
  );

  test('opens only the selected instance and never logs its one-time capability', async () => {
    const token = 'a'.repeat(43);
    const mintToken = vi.fn().mockResolvedValue(token);
    const open = vi.fn().mockResolvedValue(true);
    const stdout = vi.fn();
    await runOpenCommand(['--instance=preview'], {
      readRegistry: () => ({
        version: 1,
        instances: { preview: instance, other: { ...instance, port: 3496 } },
      }),
      isLive: () => true,
      mintToken,
      open,
      stdout,
    });
    expect(mintToken).toHaveBeenCalledWith(
      3492,
      expect.any(String),
      expect.any(String),
    );
    expect(open).toHaveBeenCalledWith(
      `http://localhost:5492/#station-ui-bootstrap=${token}`,
    );
    expect(JSON.stringify(stdout.mock.calls)).not.toContain(token);
  });
  test.each([
    { flags: [], path: '/' },
    { flags: ['--manage'], path: '/station?stationTarget=local' },
  ])(
    '--print hands over the one-time link to $path without launching a browser (#2612)',
    async ({ flags, path }) => {
      const token = 'b'.repeat(43);
      const open = vi.fn().mockResolvedValue(true);
      const stdout = vi.fn();
      await runOpenCommand(['--instance=preview', '--print', ...flags], {
        readRegistry: () => ({ version: 1, instances: { preview: instance } }),
        isLive: () => true,
        mintToken: vi.fn().mockResolvedValue(token),
        open,
        stdout,
      });
      expect(open).not.toHaveBeenCalled();
      const lines = stdout.mock.calls.map(([line]) => line);
      expect(lines).toContain(
        `http://localhost:5492${path}#station-ui-bootstrap=${token}`,
      );
      // Minting replaced any unspent link; the output says so.
      expect(lines.join('\n')).toContain('replaces any earlier unspent link');
    },
  );
  test.each([
    ['127.0.0.1', '127.0.0.1'],
    ['::1', '[::1]'],
    ['192.168.1.20', '192.168.1.20'],
    ['0.0.0.0', 'localhost'],
    ['::', 'localhost'],
    ['::0', 'localhost'],
    ['0:0:0:0:0:0:0:0', 'localhost'],
    [undefined, 'localhost'],
  ])(
    '--print links to the host the instance bound (%s) (#3304)',
    async (host, expected) => {
      const token = 'c'.repeat(43);
      const stdout = vi.fn();
      await runOpenCommand(['--instance=preview', '--print'], {
        readRegistry: () => ({
          version: 1,
          instances: {
            preview: { ...instance, ...(host ? { host } : {}) },
          },
        }),
        isLive: () => true,
        mintToken: vi.fn().mockResolvedValue(token),
        stdout,
      });
      const lines = stdout.mock.calls.map(([line]) => line);
      expect(lines).toContain(
        `http://${expected}:5492/#station-ui-bootstrap=${token}`,
      );
    },
  );
  test('--print takes no value', async () => {
    await expect(
      runOpenCommand(['--print=yes'], {
        readRegistry: () => ({ version: 1, instances: { preview: instance } }),
        isLive: () => true,
      }),
    ).rejects.toThrow('Usage: station open');
  });
  test('a browser that cannot launch points at --print', async () => {
    await expect(
      runOpenCommand([], {
        readRegistry: () => ({ version: 1, instances: { preview: instance } }),
        isLive: () => true,
        mintToken: vi.fn().mockResolvedValue('c'.repeat(43)),
        open: vi.fn().mockResolvedValue(false),
      }),
    ).rejects.toThrow('station open --print');
  });
  test('opens the fixed management page without printing its credential', async () => {
    const open = vi.fn().mockResolvedValue(true);
    const stdout = vi.fn();
    const token = 'c'.repeat(43);
    const deps = {
      readRegistry: () => ({
        version: 1 as const,
        instances: { preview: instance },
      }),
      isLive: () => true,
      mintToken: vi.fn().mockResolvedValue(token),
      open,
      stdout,
    };
    await runOpenCommand(['--manage'], deps);
    expect(open).toHaveBeenCalledWith(
      `http://localhost:5492/station?stationTarget=local#station-ui-bootstrap=${token}`,
    );
    expect(JSON.stringify(stdout.mock.calls)).not.toContain(token);
    await expect(
      runOpenCommand(['--manage=https://other.test'], deps),
    ).rejects.toThrow('Usage');
    expect(deps.mintToken).toHaveBeenCalledTimes(1);
  });
  test('requires a selection when multiple live instances exist', async () => {
    const open = vi.fn();
    await expect(
      runOpenCommand([], {
        readRegistry: () => ({
          version: 1,
          instances: { a: instance, b: instance },
        }),
        isLive: () => true,
        open,
      }),
    ).rejects.toThrow('More than one');
    expect(open).not.toHaveBeenCalled();
  });
  test('failed local authorization does not send the user to a misleading unpaired screen', async () => {
    const open = vi.fn();
    await expect(
      runOpenCommand([], {
        readRegistry: () => ({ version: 1, instances: { a: instance } }),
        isLive: () => true,
        mintToken: async () => null,
        open,
      }),
    ).rejects.toThrow('could not authorize');
    expect(open).not.toHaveBeenCalled();
  });
});
