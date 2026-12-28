import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { describe, expect, test } from 'vitest';
import {
  PERSON_STREAM_KINDS,
  personStreamCarries,
} from '../../../security/person-stream-audience.js';

const onPersonList = (event: string) => personStreamCarries('events', event);

describe('the event kinds a person’s stream may carry (RD-7)', () => {
  test('notifications, approvals and navigation are the operator’s alone', () => {
    for (const event of [
      SERVER_EVENTS.NOTIFICATION_DELIVERED,
      SERVER_EVENTS.NOTIFICATION_UPDATED,
      SERVER_EVENTS.NOTIFICATION_DISMISSED,
      SERVER_EVENTS.NOTIFICATION_CLEARED,
      SERVER_EVENTS.APPROVAL_OPENED,
      SERVER_EVENTS.APPROVAL_RESOLVED,
      SERVER_EVENTS.UI_NAVIGATE,
    ])
      expect(onPersonList(event), event).toBe(false);
  });

  test('an unknown kind is dropped; an ambient kind is carried', () => {
    expect(onPersonList('made-up:kind')).toBe(false);
    expect(onPersonList(SERVER_EVENTS.CONFIG_CHANGED)).toBe(true);
  });

  test('the owner’s own facts are not on the list', () => {
    for (const event of [
      SERVER_EVENTS.ACP_STATUS,
      SERVER_EVENTS.AGENTS_CHANGED,
      SERVER_EVENTS.RUNTIME_HEALTH_CHANGED,
      SERVER_EVENTS.SERVER_UPDATE_CHANGED,
    ])
      expect(onPersonList(event), event).toBe(false);
  });

  test('the Session stream carries only its own kinds, each filtered per record', () => {
    for (const event of [
      SERVER_EVENTS.ORCHESTRATION_EVENT,
      SERVER_EVENTS.ORCHESTRATION_SESSIONS_CHANGED,
      SERVER_EVENTS.READ_MARKERS_CHANGED,
    ])
      expect(personStreamCarries('orchestration-events', event), event).toBe(
        true,
      );
    for (const event of [
      SERVER_EVENTS.NOTIFICATION_DELIVERED,
      SERVER_EVENTS.APPROVAL_OPENED,
      SERVER_EVENTS.UI_NAVIGATE,
      SERVER_EVENTS.AGENTS_CHANGED,
      'made-up:kind',
    ])
      expect(personStreamCarries('orchestration-events', event), event).toBe(
        false,
      );
  });

  test('every entry says why it is on the list', () => {
    for (const kind of PERSON_STREAM_KINDS) {
      expect(kind.reason.length).toBeGreaterThan(15);
      expect(kind.filter.length).toBeGreaterThan(3);
    }
  });
});
