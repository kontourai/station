import { beforeEach, describe, expect, test, vi } from 'vitest';

const { authenticatedFetch } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', () => ({ authenticatedFetch }));

import { buildChatActions } from '../chatHeaderActions';
import {
  addStationToolsToAgent,
  offersStationTools,
} from '../station-tools-action';

describe('Station tools from chat', () => {
  beforeEach(() => authenticatedFetch.mockReset());

  test('offers Station tools to an Agent without Station Control, never to the Station Agent', () => {
    expect(offersStationTools(undefined)).toBe(false);
    expect(
      offersStationTools({
        slug: 'station',
        toolsConfig: { mcpServers: [] },
      }),
    ).toBe(false);
    expect(offersStationTools({ slug: 'claude' })).toBe(true);
    expect(
      offersStationTools({
        slug: 'claude',
        toolsConfig: { mcpServers: ['github'] },
      }),
    ).toBe(true);
    expect(
      offersStationTools({
        slug: 'claude',
        toolsConfig: { mcpServers: ['station-control'] },
      }),
    ).toBe(false);
  });

  test('the chat menu row is offered once and disabled while adding', () => {
    const onSelect = vi.fn();
    const row = (pending: boolean) =>
      buildChatActions({
        stationTools: { pending, onSelect },
        onChatSettings: vi.fn(),
      }).filter((action) => action.key === 'add-station-tools');
    expect(row(false)).toEqual([
      expect.objectContaining({
        label: 'Add Station tools',
        group: 'chat',
        disabled: false,
        onSelect,
      }),
    ]);
    expect(row(true)).toEqual([
      expect.objectContaining({
        label: 'Adding Station tools…',
        disabled: true,
      }),
    ]);
    expect(
      buildChatActions({ onChatSettings: vi.fn() }).some(
        (action) => action.key === 'add-station-tools',
      ),
    ).toBe(false);
  });

  test('attaches Station Control on demand through the Agent tools route', async () => {
    authenticatedFetch.mockResolvedValue(
      new Response(
        JSON.stringify({ success: true, data: ['station-control'] }),
        {
          status: 200,
        },
      ),
    );
    await addStationToolsToAgent('http://station.test', 'claude code');
    expect(authenticatedFetch).toHaveBeenCalledWith(
      'http://station.test/agents/claude%20code/tools',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          toolId: 'station-control',
          mcpLoading: 'on-demand',
        }),
      }),
    );
  });

  test("a refused attach reports the server's reason", async () => {
    authenticatedFetch.mockResolvedValue(
      new Response(
        JSON.stringify({ success: false, error: 'Agent not found' }),
        { status: 400 },
      ),
    );
    await expect(
      addStationToolsToAgent('http://station.test', 'gone'),
    ).rejects.toThrow('Agent not found');
  });
});
