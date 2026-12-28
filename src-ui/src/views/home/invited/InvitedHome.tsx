import { useConnections } from '@kontourai/station-connect';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { useState } from 'react';
import { Button } from '../../../components/Button';
import { usePersonMentions } from '../../../components/notifications/person-mentions';
import { SharedProjects } from '../../../components/shared-with-you/SharedProjects';
import { SkeletonBlock } from '../../../components/state';
import { useNavigationActions } from '../../../contexts/NavigationContext';
import { useKeepTrying } from '../../../hooks/useKeepTrying';
import { useOwnFailure } from '../../../hooks/useOwnFailure';
import { OVERVIEW_PRODUCT_NAME } from '../../../lib/productNames';
import { relativeTime } from '../../../utils/relativeTime';
import { HOME_LIST_ROWS, rowsShown } from '../home-card-sizes';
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
  // Their sign-in ran out: the app put away what it had read for them.
  const locked =
    useConnections().activeConnection?.credentialState === 'required';
  const [all, setAll] = useState(false);
  const { feed, mentions, open } = usePersonMentions();
  const readMentions = () => void feed.refetch({ cancelRefetch: false });
  const { ready, stands, lookNow, shared, more, total, nameOf, failed, retry } =
    useSharedWithMe(
      all ? Number.POSITIVE_INFINITY : HOME_LIST_ROWS,
      readMentions,
    );
  const waiting = mentions.filter(
    (item) => !readNotificationEnvelope(item)?.readAt,
  );
  useKeepTrying(failed, retry);
  useKeepTrying(feed.isError, readMentions);
  const ownFailure = useOwnFailure(failed);
  // The mentions that were there when the Projects could be read stand above
  // them, and keep their rows until the next look. Those that come later wait
  // behind the heading's button or, where none was there, below the Projects.
  const [first, setFirst] = useState<{
    look: number;
    rows: readonly string[];
    known: readonly string[];
  }>();
  if (stands !== undefined && first?.look !== stands) {
    const known = waiting.map(({ id }) => id);
    const rows = known.slice(0, rowsShown(known.length, HOME_LIST_ROWS));
    setFirst({ look: stands, rows, known });
  }
  const [opened, setOpened] = useState<number>();
  const standing = waiting.filter(({ id }) => first?.rows.includes(id));
  const above = standing.length > 0;
  const rows =
    opened !== undefined && opened === first?.look
      ? waiting
      : above
        ? standing
        : waiting.slice(0, rowsShown(waiting.length, HOME_LIST_ROWS));

  const hidden = waiting.filter((item) => !rows.includes(item));
  const added = hidden.filter(({ id }) => !first?.known.includes(id)).length;

  const forYou = waiting.length > 0 && (
    <section aria-labelledby="home-for-you">
      <div className="invited-home__heading">
        <h2 id="home-for-you">
          For you <span className="invited-home__count">{waiting.length}</span>
        </h2>
        {hidden.length > 0 && (
          <Button
            variant="ghost"
            tone="link"
            aria-label={
              added > 0 ? `${added} new: show all ${waiting.length}` : undefined
            }
            onClick={() => setOpened(first?.look)}
          >
            {added > 0 ? `${added} new` : `Show all ${waiting.length}`}
          </Button>
        )}
      </div>
      <ul className="invited-home__card">
        {rows.map((item) => {
          const project = nameOf(item.metadata?.projectSlug);
          const since = relativeTime(Date.parse(item.createdAt), Date.now());
          return (
            <li key={item.id} className="invited-home__mention">
              <span className="invited-home__mark" aria-hidden="true">
                @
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
      {locked ? (
        // What to do about it stands in the app's own notice above.
        <p role="status" className="invited-home__note">
          Renew your access to see what is shared with you
        </p>
      ) : !ready ? (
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
                  onClick={() => {
                    setAll(true);
                    lookNow();
                  }}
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
