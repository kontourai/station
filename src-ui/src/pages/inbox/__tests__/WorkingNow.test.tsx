/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import type { AttentionInboxController } from '../../../hooks/useAttentionInbox';
import type { HomeLaneItem } from '../../../views/home/home-lane-model';
import type { useHomeViewModel } from '../../../views/home/useHomeViewModel';
import { WorkingNow } from '../WorkingNow';

const running = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('../../../views/home/useHomeWorkLanes', () => ({
  useHomeWorkLanes: () => ({ running: running.items, now: 0 }),
}));
vi.mock('../../../components/needs/WorkingRow', () => ({
  WorkingRow: (props: { item: { title: string }; children?: ReactNode }) => (
    <li>
      {props.item.title}
      {props.children}
    </li>
  ),
}));
vi.mock('../../../components/conversation/ConversationStopControl', () => ({
  ConversationStopControl: ({ title }: { title: string }) => (
    <button type="button">{title}</button>
  ),
}));

afterEach(cleanup);

const work = (title: string, extra: Partial<HomeLaneItem> = {}) => ({
  id: title,
  stableId: title,
  kind: 'session',
  title,
  controlMode: 'station-owned',
  orchestrationThreadId: title,
  ...extra,
});

test('Stop is offered only for a turn this Station runs itself', () => {
  running.items = [
    work('Here'),
    work('On another Station', { delegationEnvironmentKind: 'peer' }),
    work('In an outside engine', { controlMode: 'read-only-attached' }),
  ];
  render(
    <WorkingNow
      authority={
        {
          apiBase: 'http://station.test',
          authorityKey: 'a',
          isCurrent: () => true,
        } as NonNullable<AttentionInboxController['authority']>
      }
      folded={false}
      model={
        { workItems: [], continueWork: vi.fn() } as Partial<
          ReturnType<typeof useHomeViewModel>
        > as ReturnType<typeof useHomeViewModel>
      }
    />,
  );
  expect(screen.getByText('On another Station')).toBeTruthy();
  expect(
    screen.getAllByRole('button').map((button) => button.textContent),
  ).toEqual(['Stop Here']);
});
