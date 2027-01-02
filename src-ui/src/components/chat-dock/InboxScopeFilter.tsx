import {
  type LinkedPullRequestFilter,
  linkedPullRequestMatches,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import { INBOX_SCOPE_CURRENT_PROJECT } from '@kontourai/station-contracts/device-settings';
import { useMemo, useState, useSyncExternalStore } from 'react';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useProjectNames } from '../../hooks/useProjectNames';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { WorkFactsById } from '../../views/home/work-facts';
import { workStatus } from '../../views/home/work-status';
import { useInboxDismissals } from './inbox-dismissals';
import { useWorkSnoozes } from './useWorkSnoozes';

export const pullRequestFilters = [
  { value: '', label: 'All pull request states' },
  { value: 'priority', label: 'Sort by PR status' },
  { value: 'failing', label: 'PR failing' },
  { value: 'awaiting-review', label: 'PR awaiting review' },
  { value: 'ready', label: 'PR ready to land' },
  { value: 'merged', label: 'PR merged' },
] as const;

type PullRequestFilter = LinkedPullRequestFilter | 'priority' | '';

export function useInboxScope(
  items: HomeWorkItem[],
  now: number,
  facts?: WorkFactsById,
) {
  const [pullRequestFilter, setPullRequestFilter] =
    useState<PullRequestFilter>('');
  const showPullRequestFilter = items.some(
    (item) => facts?.get(item.id)?.pullRequests?.length,
  );
  const effectivePullRequestFilter = showPullRequestFilter
    ? pullRequestFilter
    : '';
  const { visible } = useInboxDismissals(items, facts);
  const snoozed = useWorkSnoozes(items, now, facts);
  const projectNames = useProjectNames();
  const { inboxScope } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  // #4405 (A36): the project page on screen, for the default scope.
  const routeProject = useSyncExternalStore(
    navigationStore.subscribe,
    () => navigationStore.getSnapshot().selectedProject,
    () => null,
  );
  return useMemo(() => {
    const options = new Map<string, string>([
      [
        INBOX_SCOPE_CURRENT_PROJECT,
        routeProject
          ? `This project: ${
              items.find(
                (item) =>
                  !item.environmentId &&
                  !facts?.get(item.id)?.station &&
                  item.projectSlug === routeProject,
              )?.projectLabel ??
              projectNames.get(routeProject) ??
              'Current project'
            }`
          : 'All work',
      ],
      ['all', 'All work'],
      ['station:local', 'This Station'],
    ]);
    const stationKey = (item: HomeWorkItem) => {
      const station = facts?.get(item.id)?.station;
      if (station) {
        const key = `station:peer:${station.id}`;
        options.set(key, station.label);
        return key;
      }
      if (item.environmentId) {
        const key = `station:remote:${item.environmentId}`;
        options.set(key, item.environmentLabel ?? item.environmentId);
        return key;
      }
      return 'station:local';
    };
    const stationById = new Map(
      items.map((item) => [item.id, stationKey(item)]),
    );
    const projectKey = (item: HomeWorkItem) =>
      item.projectSlug || item.projectLabel === 'No project'
        ? `project:${JSON.stringify([stationById.get(item.id), item.projectSlug ?? null])}`
        : null;
    const projectChoices = new Map<
      string,
      { key: string; station: string; label: string }
    >();
    for (const item of items) {
      const key = projectKey(item);
      if (!key) continue;
      const station = stationById.get(item.id)!;
      const label = item.projectSlug
        ? ((station === 'station:local'
            ? projectNames.get(item.projectSlug)
            : undefined) ??
          item.projectLabel ??
          item.projectSlug)
        : 'No project';
      projectChoices.set(key, { key, station, label });
      options.set(key, `Always ${label} · ${options.get(station)}`);
    }
    // A saved scope absent from this snapshot stays selected: an outage must
    // not silently change the user's filter or pretend another Station is it.
    if (!options.has(inboxScope) && inboxScope !== INBOX_SCOPE_CURRENT_PROJECT)
      options.set(inboxScope, 'Saved scope (unavailable)');
    // The default follows the project page on screen; anywhere else it is
    // all work. Only this Station's projects have pages here.
    const scope =
      inboxScope !== INBOX_SCOPE_CURRENT_PROJECT
        ? inboxScope
        : routeProject
          ? `project:${JSON.stringify(['station:local', routeProject])}`
          : 'all';
    const matches = (item: HomeWorkItem) =>
      (scope === 'all' ||
        (scope.startsWith('project:')
          ? projectKey(item) === scope
          : stationById.get(item.id) === scope)) &&
      (!effectivePullRequestFilter ||
        effectivePullRequestFilter === 'priority' ||
        facts
          ?.get(item.id)
          ?.pullRequests?.some(
            (link) =>
              link.status.state === 'current' &&
              linkedPullRequestMatches(link.status, effectivePullRequestFilter),
          ));
    const filtered = items.filter(matches);
    const attention = visible.filter(
      (item) =>
        !(snoozed[item.id] > now) &&
        workStatus(item, now, facts?.get(item.id)).lane === 'needsYou',
    );
    const hiddenAttention = attention.filter((item) => !matches(item)).length;
    return {
      items: filtered,
      pullRequestFilter: effectivePullRequestFilter,
      setPullRequestFilter,
      showPullRequestFilter,
      projectChoices,
      projectNames,
      stationCount: new Set(stationById.values()).size,
      options,
      value: inboxScope,
      // Keep the unchosen default as a display-only option on Home. The
      // selectable All work option must save an explicit scope across routes.
      followPageHidden: !routeProject,
      /** The page's own Project, which "This project" follows. */
      pageProject: routeProject
        ? `project:${JSON.stringify(['station:local', routeProject])}`
        : undefined,
      effectiveValue: scope,
      hiddenAttention,
      visibleAttention: attention.length - hiddenAttention,
      onChange: (value: string) => setDeviceSetting('inboxScope', value),
    };
  }, [
    items,
    projectNames,
    visible,
    now,
    facts,
    inboxScope,
    routeProject,
    setDeviceSetting,
    snoozed,
    effectivePullRequestFilter,
    showPullRequestFilter,
  ]);
}
