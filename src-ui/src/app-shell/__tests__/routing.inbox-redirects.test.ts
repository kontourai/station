import { describe, expect, test } from 'vitest';
import { getLegacyPathRedirect, resolveViewFromPath } from '../routing';

describe('legacy Inbox links', () => {
  test.each([
    ['/notifications', '/inbox'],
    ['/notifications/', '/inbox'],
    [
      '/notifications?category=turn-failed&from=yesterday&to=today&view=notifications&q=build',
      '/inbox?q=build',
    ],
    ['/notifications?approval=approval-1', '/inbox?approval=approval-1'],
    ['/notifications?pairing=pairing-1', '/inbox?pairing=pairing-1'],
    ['/notifications?toolRequest=request-1', '/inbox?toolRequest=request-1'],
    [
      '/notifications?openedNotification=notice&station=station-a',
      '/inbox?openedNotification=notice&station=station-a',
    ],
    [
      '/notifications/?surface=activity&approval=approval-1&openedNotification=notice&station=station-a',
      '/inbox?approval=approval-1&openedNotification=notice&station=station-a',
    ],
    ['/activity', '/inbox'],
    ['/activity/', '/inbox'],
    ['/sessions', '/inbox'],
    ['/sessions/', '/inbox'],
    [
      '/activity?openedNotification=notice&station=station-a&dock=open&chat=c',
      '/inbox?openedNotification=notice&station=station-a&dock=open&chat=c',
    ],
    [
      '/connections/models?surface=activity&openedNotification=notice&station=station-a',
      '/inbox?openedNotification=notice&station=station-a',
    ],
    [
      '/connections/models?surface=activity&session=s',
      '/customize/providers?surface=chat&session=s',
    ],
    [
      '/activity?session=s&openedNotification=notice&station=station-a',
      '/?surface=chat&session=s&openedNotification=notice&station=station-a',
    ],
    ['/notifications?surface=activity&session=s', '/?surface=chat&session=s'],
    ['/review-queue', '/inbox'],
    ['/review-queue/', '/inbox'],
    [
      '/review-queue?project=alpha',
      '/projects/alpha/layouts/tasks?lane=in-review',
    ],
    ['/review-queue?project=..&review=r', '/projects/'],
    [
      '/review-queue?project=alpha&review=r',
      '/projects/alpha/layouts/review?review=r',
    ],
    [
      '/review-queue?project=alpha&surface=activity&openedNotification=notice&station=station-a',
      '/projects/alpha/layouts/tasks?openedNotification=notice&station=station-a&lane=in-review',
    ],
    ['/review', '/inbox'],
    ['/review/', '/inbox'],
    [
      '/review?openedNotification=notice&station=station-a',
      '/inbox?openedNotification=notice&station=station-a',
    ],
    [
      '/notifications?redirect=https://example.invalid',
      '/inbox?redirect=https%3A%2F%2Fexample.invalid',
    ],
  ])('rewrites %s in one step', (old, expected) => {
    const result = getLegacyPathRedirect(old);
    expect(result).toBe(expected);
    expect(getLegacyPathRedirect(expected)).toBeNull();
    expect(new URL(expected, 'https://station.test').origin).toBe(
      'https://station.test',
    );
  });

  test('Inbox anchors do not change the destination', () => {
    expect(resolveViewFromPath('/inbox?approval=unrecognized')).toEqual({
      type: 'notifications',
    });
  });
});
