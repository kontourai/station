/**
 * #5868: the milestone feed answers a person's own credential and no agent.
 * Nothing in Station Control reaches it: not a tool in any list a session is
 * given, not a route in the authority table. This fails if a tool for it is
 * added before preview-gated tool discovery exists.
 */
import { expect, test } from 'vitest';
import { nativeStationControlToolCatalog } from '../../runtime/mcp/station-control-native-tools.js';
import {
  createSelectedStationControlMcpServer,
  stationControlToolCatalog,
} from '../station-control-mcp-server.js';
import { STATION_CONTROL_TOOL_POLICY } from '../station-control-policy.js';

const FEED = /milestone/iu;

test('no Station Control tool list contains the milestone feed', async () => {
  const lists: Record<string, string[]> = {
    catalog: stationControlToolCatalog().map((tool) => tool.name),
    native: (await nativeStationControlToolCatalog()).map(
      (tool) => tool.originalName,
    ),
  };
  for (const profile of ['station-control', 'station-knowledge'] as const)
    for (const assurance of ['bound', 'bearer-exposed'] as const) {
      const names: string[] = [];
      createSelectedStationControlMcpServer(
        undefined,
        (name) => names.push(name),
        profile,
        assurance,
      );
      lists[`${profile}/${assurance}`] = names;
    }
  // The lists are the real ones: each carries the tools sessions rely on.
  expect(lists.catalog).toContain('list_active_work');
  expect(lists.native).toContain('list_active_work');
  for (const [name, tools] of Object.entries(lists))
    expect([name, tools.filter((tool) => FEED.test(tool))]).toEqual([name, []]);
});

test('no Station Control tool is authorized to reach the feed’s route', () => {
  const reaching = Object.entries(STATION_CONTROL_TOOL_POLICY).filter(
    ([name, policy]) =>
      FEED.test(name) ||
      policy.routes.some((route: { path: string }) => FEED.test(route.path)),
  );
  expect(reaching.map(([name]) => name)).toEqual([]);
});
