import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { useState } from 'react';
import { Button } from '../../../components/Button';
import { usePersonMentions } from '../../../components/notifications/PersonMentionsSection';
import { SharedProjects } from '../../../components/shared-with-you/SharedProjects';
import { SkeletonBlock } from '../../../components/state';
import { useNavigationActions } from '../../../contexts/NavigationContext';
import { useKeepTrying } from '../../../hooks/useKeepTrying';
import { useOwnFailure } from '../../../hooks/useOwnFailure';
import { OVERVIEW_PRODUCT_NAME } from '../../../lib/productNames';
import { relativeTime } from '../../../utils/relativeTime';
import { HOME_LIST_ROWS } from '../home-card-sizes';
import { useSharedWithMe } from './useSharedWithMe';
import '../../../components/needs/row-words.css';
import './InvitedHome.css';

const projectPath = (slug: string) => `/projects/${encodeURIComponent(slug)}`;
const tasksPath = (slug: string) => `${projectPath(slug)}/layouts/tasks`;

/**
 * Home for a person who isn't this Station's owner: where somebody mentioned
 * them and what is shared with them. It asks Station for nothing they can't
 * use, and offers nothing they can't do.
 */
export function InvitedHome() {
  const { navigate } = useNavigationActions();
  const [all, setAll] = useState(false);
  const { ready, shared, more, total, nameOf, failed, retry } = useSharedWithMe(
    all ? Number.POSITIVE_INFINITY : HOME_LIST_ROWS,
  );
  const { feed, mentions, open } = usePersonMentions();
  const waiting = mentions
    .filter((item) => !readNotificationEnvelope(item)?.readAt)
    .slice(0, HOME_LIST_ROWS);
  useKeepTrying(failed, retry);
  useKeepTrying(feed.isError, () => void feed.refetch());
  const ownFailure = useOwnFailure(failed);
  // Mentions that come after the Projects could be read stand below them.
  const [above, setAbove] = useState<boolean>();
  if (ready && above === undefined) setAbove(waiting.length > 0);

  const forYou = waiting.length > 0 && (
    <section aria-labelledby="home-for-you">
      <h2 id="home-for-you">
        For you <span className="invited-home__count">{waiting.length}</span>
      </h2>
      <ul className="invited-home__card">
        {waiting.map((item) => {
          const project = nameOf(item.metadata?.projectSlug);
          return (
            <li key={item.id} className="invited-home__mention">
              <span className="invited-home__mark" aria-hidden="true">
                @
              </span>
              <span className="invited-home__words">
                <span className="need-row__title">{item.title}</span>
                {(project || item.body) && (
                  <span className="need-row__detail">
                    {[project, item.body].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
              <span className="need-row__time">
                {relativeTime(Date.parse(item.createdAt), Date.now())}
              </span>
              <Button
                size="sm"
                aria-label={`Open: ${item.title}`}
                onClick={() => open(item)}
              >
                Open
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
  return (
    <div className="home-view__dash invited-home">
      <h1 className="sr-only">{OVERVIEW_PRODUCT_NAME}</h1>
      {!ready ? (
        ownFailure ? (
          <p role="status" className="invited-home__note">
            Couldn't load what is shared with you · Trying again
          </p>
        ) : (
          <SkeletonBlock count={3} label="Loading what is shared with you" />
        )
      ) : total === 0 && waiting.length === 0 ? (
        <section aria-labelledby="home-nothing-shared">
          <h2 id="home-nothing-shared">Nothing is shared with you here yet</h2>
          <p className="invited-home__note">
            Ask the person who invited you. What they share appears here by
            itself.
          </p>
        </section>
      ) : (
        <>
          {above && forYou}
          {shared.length > 0 && (
            <section aria-labelledby="home-shared-with-you">
              <h2 id="home-shared-with-you">Shared with you</h2>
              <SharedProjects
                label="Projects shared with you"
                projects={shared}
                onOpen={({ slug }) => navigate(projectPath(slug))}
                onOpenTask={({ slug }, { shareId }) =>
                  navigate(tasksPath(slug), { share: shareId })
                }
                onOpenTasks={({ slug }) => navigate(tasksPath(slug))}
              />
              {more > 0 && (
                <Button
                  variant="ghost"
                  tone="link"
                  onClick={() => setAll(true)}
                >
                  Show all {total}
                </Button>
              )}
            </section>
          )}
          {!above && forYou}
        </>
      )}
    </div>
  );
}
