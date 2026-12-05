import { afterEach, describe, expect, test } from 'vitest';
import {
  createSelectedStationControlMcpServer,
  offerStationControlToolWhen,
  stationControlToolCatalog,
} from '../station-control-mcp-server.js';

/**
 * #5868: `list_milestones` is listed for a session only while its Feature
 * Preview is on. The runtime wires the preview to this condition
 * (`runtime-routes-station-control-project-activity.test.ts` proves that
 * wiring and the route's own refusal); this pins the listing rule itself.
 */
describe('a tool offered only while a condition holds', () => {
  afterEach(() => offerStationControlToolWhen('list_milestones', () => true));

  /** The tools a server built for one session lists. */
  const listedForSession = (allowed?: readonly string[]) => {
    const names: string[] = [];
    createSelectedStationControlMcpServer(
      allowed,
      (name) => names.push(name),
      'station-control',
      'bound',
    );
    return names;
  };

  test('a session’s server leaves the tool out while the condition is false, and nothing else', () => {
    let on = true;
    offerStationControlToolWhen('list_milestones', () => on);
    const whileOn = listedForSession();
    expect(whileOn).toContain('list_milestones');
    on = false;
    const whileOff = listedForSession();
    expect(whileOff).not.toContain('list_milestones');
    expect(whileOn.filter((name) => !whileOff.includes(name))).toEqual([
      'list_milestones',
    ]);
    // An Agent's own tool selection cannot bring it back.
    expect(listedForSession(['list_milestones', 'list_active_work'])).toEqual([
      'list_active_work',
    ]);
    // The condition is read each time a server is built.
    on = true;
    expect(listedForSession()).toContain('list_milestones');
  });

  test('the static catalog lists the tool whatever the condition, as read-only', () => {
    offerStationControlToolWhen('list_milestones', () => false);
    expect(
      stationControlToolCatalog().find(
        (tool) => tool.name === 'list_milestones',
      ),
    ).toMatchObject({ readOnly: true, group: 'Chats' });
  });
});
