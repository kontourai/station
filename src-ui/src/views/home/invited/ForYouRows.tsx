import type { Notification } from '@kontourai/station-contracts/notification';
import { type ReactNode, useRef } from 'react';
import { Button } from '../../../components/Button';
import { AgentGlyph, PeopleGlyph } from '../../../components/icons/Glyph';
import { useForYouSeen } from '../../../components/notifications/for-you-seen';
import { relativeTime } from '../../../utils/relativeTime';

/** What somebody did, by the record's category; else they mentioned them. */
const MARKS: Record<string, ReactNode> = {
  'agent-offer': <AgentGlyph />,
  'member-joined': <PeopleGlyph />,
};

/**
 * What others sent an invited person, with its Project. The bell's dot is for
 * what no list has shown yet, so it goes once these rows were in view.
 */
export function ForYouRows({
  rows,
  nameOf,
  onOpen,
}: {
  rows: readonly Notification[];
  nameOf: (slug: unknown) => string | undefined;
  onOpen: (item: Notification) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useForYouSeen(rows, list);
  return (
    <ul ref={list} className="invited-home__card">
      {rows.map((item) => {
        const project = nameOf(item.metadata?.projectSlug);
        const since = relativeTime(Date.parse(item.createdAt), Date.now());
        return (
          <li key={item.id} className="invited-home__mention">
            <span className="invited-home__mark" aria-hidden="true">
              {MARKS[item.category] ?? '@'}
            </span>
            <span className="invited-home__words">
              <span className="need-row__title">{item.title}</span>
              {(project || item.body) && (
                <span className="need-row__detail">
                  {project}
                  <span className="invited-home__since">
                    {project ? ` · ${since}` : `${since} · `}
                  </span>
                  {project && item.body && ' · '}
                  {item.body}
                </span>
              )}
            </span>
            <span className="need-row__time">{since}</span>
            <Button
              size="sm"
              aria-label={`Open: ${item.title}`}
              onClick={() => onOpen(item)}
            >
              Open
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
