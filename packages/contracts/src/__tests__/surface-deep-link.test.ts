import { describe, expect, test } from 'vitest';
import {
  conversationReferenceLinkTargets,
  conversationReferenceUrl,
  parseConversationReferenceIds,
} from '../conversation-reference.js';
import { activityDeepLink, surfaceDeepLink } from '../surface-deep-link.js';

describe('Activity surface deep links', () => {
  test('builds and encodes Activity session ids', () => {
    expect(activityDeepLink({ sessionId: 'thread/alpha' })).toBe(
      '/?surface=chat&session=thread%2Falpha',
    );
    expect(activityDeepLink({ sessionId: 'a b' })).toBe(
      '/?surface=chat&session=a%20b',
    );
    expect(activityDeepLink({ sessionId: 'x&y=z' })).toBe(
      '/?surface=chat&session=x%26y%3Dz',
    );
    expect(activityDeepLink({ focus: 'evidence' })).toBe('/notifications');
    expect(
      activityDeepLink({
        messageAnchor: { direction: 'sent', requestKey: 'k' },
      }),
    ).toBe('/notifications');
    expect(
      activityDeepLink({
        sessionId: 's',
        messageAnchor: { direction: 'sent', requestKey: 'x'.repeat(129) },
      }),
    ).toBe('/?surface=chat&session=s');
    expect(
      activityDeepLink({
        sessionId: 'sender',
        messageAnchor: { direction: 'sent', requestKey: 'key / & 1' },
      }),
    ).toBe(
      '/?surface=chat&session=sender&messageSession=sender&messageDirection=sent&messageRequest=key+%2F+%26+1',
    );
  });

  test('builds arbitrary encoded surface ids', () => {
    expect(surfaceDeepLink({ surfaceId: 'work queue/next' })).toBe(
      '/?surface=work%20queue%2Fnext',
    );
  });
});

test('a delegated child URL preserves both parent and child session identity', () => {
  expect(
    surfaceDeepLink({
      surfaceId: 'chat',
      sessionId: 'parent',
      childSessionId: 'child/one',
      childTitle: 'Review',
    }),
  ).toBe(
    '/?surface=chat&session=parent&childSession=child%2Fone&childTitle=Review',
  );
});

describe('conversation reference links (#5900)', () => {
  test('the reference URL is the Chat deep link for that conversation', () => {
    for (const id of ['conv:1', 'conversation/a b', 'x&y=z']) {
      expect(conversationReferenceUrl(id)).toBe(
        surfaceDeepLink({ surfaceId: 'chat', sessionId: id }),
      );
    }
  });

  test('reads the current link, decoded', () => {
    expect(
      parseConversationReferenceIds(
        `See [A chat](${conversationReferenceUrl('conv:1')}) and [B](${conversationReferenceUrl('conversation/a b')}).`,
      ),
    ).toEqual(['conv:1', 'conversation/a b']);
  });

  test('still reads the legacy /activity link already-sent messages carry', () => {
    expect(
      parseConversationReferenceIds(
        'See [A chat](/activity?session=conv%3A1) and [B](/activity?session=conv-2).',
      ),
    ).toEqual(['conv:1', 'conv-2']);
  });

  test('matches identities, not prefixes, bare URLs, other surfaces or undecodable targets', () => {
    const ids = parseConversationReferenceIds(
      [
        '[x](/activity?session=abcd)',
        '/activity?session=bare',
        '/?surface=chat&session=bare2',
        '[y](/activity?session=%E0%A4%A)',
        '[z](/?surface=chat&session=%E0%A4%A)',
        '[w](/?surface=notes&session=other)',
        '[v](https://evil.test/?surface=chat&session=offsite)',
      ].join(' '),
    );
    expect(ids).toEqual(['abcd']);
  });

  test('each link target is a substring of the link it narrows to', () => {
    const id = 'conversation/a b';
    const [current, legacy] = conversationReferenceLinkTargets(id);
    const currentLink = `[t](${conversationReferenceUrl(id)})`;
    const legacyLink = `[t](/activity?session=${encodeURIComponent(id)})`;
    expect(currentLink).toContain(current);
    expect(legacyLink).toContain(legacy);
    expect(parseConversationReferenceIds(currentLink)).toEqual([id]);
    expect(parseConversationReferenceIds(legacyLink)).toEqual([id]);
    // A longer id sharing the prefix does not contain the target.
    expect(`[t](${conversationReferenceUrl(`${id}0`)})`).not.toContain(current);
  });
});
