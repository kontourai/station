import { useRef, useState } from 'react';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { useGitLocationByThreadId } from '../../hooks/useGitLocationByThreadId';
import { useProjectAccents } from '../../hooks/useProjectAccents';
import { useProjectIcons } from '../../hooks/useProjectIcons';
import { useProjectNames } from '../../hooks/useProjectNames';
import { useLocale } from '../../i18n/LocaleContext';
import type { useHomeViewModel } from '../../views/home/useHomeViewModel';
import type { HomeWorkLanes } from '../../views/home/useHomeWorkLanes';
import { HideableHeldReadNote } from '../notifications/HideableHeldReadNote';
import {
  ListRefreshActions,
  ListRefreshPull,
  ListRefreshStatus,
} from '../refresh/ListRefresh';
import { renderHomeWorkRow } from './HomeWorkRow';

type HomeViewModel = ReturnType<typeof useHomeViewModel>;

/**
 * Continue: the newest work as the work row itself (the lanes' row, full
 * size), so its agent icon, status, time and hover card read exactly as the
 * rows below it do, rather than a card's own summary line.
 */
export default function HomeContinueCard({
  model,
  id,
  childrenById,
  offerRefresh = false,
}: {
  offerRefresh?: boolean;
  model: HomeViewModel;
  childrenById?: HomeWorkLanes['childrenById'];
  id?: string;
  /**
   * Given when Recent work is not shown (Continue holds the only item), so
   * the way to all work stays on the page, beside this heading.
   */
}) {
  const locale = useLocale();
  const coarsePointer = useCoarsePointer();
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  const [expandedFamilies, setExpandedFamilies] = useState<ReadonlySet<string>>(
    new Set(),
  );
  // The lanes' own row inputs, so the row reads exactly as theirs do.
  const gitLocationByThreadId = useGitLocationByThreadId();
  const projectAccentBySlug = useProjectAccents();
  const projectNames = useProjectNames();
  const projectIconBySlug = useProjectIcons();
  const listRef = useRef<HTMLDivElement>(null);
  const refresh = offerRefresh ? model.refreshWork : undefined;
  const primary = model.primaryWorkItem;
  if (!primary) return null;
  return (
    <section
      id={id}
      className="home-view__continue"
      aria-labelledby="home-continue-label"
      tabIndex={-1}
    >
      {/* A heading at the same rung as Recent work: the page's work starts
          here, not under a smaller label. */}
      <div className="home-view__section-heading">
        <h2 {...locale.textProps} id="home-continue-label">
          {locale.ui('Continue')}
        </h2>
        {refresh && (
          <ListRefreshStatus
            compact="phone"
            activity="Refreshing recent work…"
            phase={refresh.phase}
            updating={model.workUpdating}
          />
        )}
        {refresh && (
          <ListRefreshActions
            direct
            label={locale.ui('Recent work actions')}
            refreshLabel="Refresh recent work"
            refresh={refresh}
          />
        )}
      </div>
      <div ref={listRef}>
        <ListRefreshPull surfaceRef={listRef} refresh={refresh}>
          {/* Recent work is not drawn, so Continue carries the held note: the
              header's status says no failure of its own. */}
          {refresh && model.workHeld && (
            <HideableHeldReadNote
              since={model.workHeld.since}
              failed={model.workHeld.failed}
              warning={{
                id: 'home-work',
                label: 'Recent work could not be refreshed',
                facts: model.workHeld.failedReads ?? [],
              }}
              retrying={model.workUpdating}
              onRefresh={model.retryWork}
            />
          )}
          <ul className="home-view__task-list home-view__continue-list">
            {renderHomeWorkRow({
              task: { ...primary, stableId: `continue:${primary.id}` },
              isWoken: false,
              agents: model.agents,
              onOpen: (item) =>
                model.continueWork(item.id === primary.id ? primary : item),
              context: {
                now: Date.now(),
                workFacts: model.workFacts,
                childrenById,
                expandedFamilies,
                setExpandedFamilies,
                detailsFor,
                setDetailsFor,
                chrome: coarsePointer ? 'touch' : 'hover',
                gitLocationByThreadId,
                projectAccentBySlug,
                projectIconBySlug,
                projectNames,
              },
            })}
          </ul>
        </ListRefreshPull>
      </div>
    </section>
  );
}
