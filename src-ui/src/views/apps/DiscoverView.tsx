import type {
  RegistryAppPlacement,
  RegistryAppWorksWith,
} from '@kontourai/station-contracts/catalog';
import {
  type RegistryCatalogTab,
  useInstalledRegistryItemsQuery,
  useInvalidateQuery,
  useRegistryItemsQuery,
  useRemovePluginPaneAppsMutation,
} from '@kontourai/station-sdk';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { Dialog } from '../../components/Dialog';
import {
  ArrowRightGlyph,
  LockGlyph,
  PlugGlyph,
  SparkleGlyph,
} from '../../components/icons/Glyph';
import { MarketplaceSources } from '../../components/registry/MarketplaceSources';
import {
  getRegistryItemId,
  type RegistryItem,
} from '../../components/registry/RegistryCatalog';
import {
  StationExtensionsAccess,
  useStationExtensionsAccess,
} from '../../components/registry/StationExtensionsAccess';
import { StatusChip } from '../../components/StatusChip';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  FilteredEmpty,
  SkeletonList,
} from '../../components/state';
import { INSTALL_WORDS, WriteOutcome } from '../../components/WriteOutcome';
import { useNavigation } from '../../contexts/NavigationContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useLocale } from '../../i18n/LocaleContext';
import {
  appsKeptMessage,
  RemovePluginModal,
} from '../plugin-management/RemovePluginModal';
import { usePluginCatalogInstall } from '../plugin-management/usePluginCatalogInstall';
import { AppShowcase } from './AppShowcase';
import { AppsLoadFailure } from './AppsLoadFailure';
import {
  appFactsOf,
  bringsLine,
  type DiscoverFilter,
  discoverKind,
  facetCounts,
  filterDiscover,
  OPENS_AS_LABELS,
  opensAsLine,
  trustLine,
  WORKS_WITH_LABELS,
} from './discoverModel';

function PhoneFilters({
  active,
  count,
  children,
}: {
  active: string[];
  count: number | undefined;
  children: ReactNode;
}) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button
        className="discover__more-toggle"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span>
          {active.length
            ? `More filters · ${active.join(', ')}`
            : 'More filters'}
        </span>
        <ArrowRightGlyph />
      </Button>
      {open && (
        <Dialog
          title={locale.ui('More filters')}
          closeLabel={locale.ui('Close filters')}
          onClose={close}
          footer={
            <Button variant="primary" onClick={close}>
              {count === undefined
                ? 'View results'
                : `Show ${count} ${count === 1 ? 'app' : 'apps'}`}
            </Button>
          }
        >
          {children}
        </Dialog>
      )}
    </>
  );
}

/**
 * Apps › Discover: the plugin catalogue, described by what each entry's
 * manifest says (`RegistryItem.app`). Facets offer only what the facts back.
 */
export function DiscoverView() {
  const locale = useLocale();
  const { navigate } = useNavigation();
  const invalidateQuery = useInvalidateQuery();
  const extensionAccess = useStationExtensionsAccess();
  const [filter, setFilter] = useState<DiscoverFilter>(() => ({
    worksWith: null,
    opensAs:
      new URLSearchParams(window.location.search).get('opens') ===
      'project-view'
        ? 'project-view'
        : null,
    query: '',
  }));
  const [showExamples, setShowExamples] = useState(false);
  const [source, setSource] = useState('all');
  // On a phone the other filters fold under one control so the apps stay
  // near the top; on a wider screen they are always shown.
  const phone = useIsMobile();
  const removeApps = useRemovePluginPaneAppsMutation();
  const [message, setMessage] = useState<string | null>(null);
  const [overrides, setOverrides] = useState(() => new Map<string, boolean>());
  // Remove asks first, with the question Library asks. Once an app is
  // removed its Remove button is gone, so focus moves to the card's Review.
  const [removeConfirm, setRemoveConfirm] = useState<{
    item: RegistryItem;
    plugin: string;
    separate: boolean;
  } | null>(null);
  const [refocusId, setRefocusId] = useState<string | null>(null);
  const catalog = useRegistryItemsQuery<RegistryItem>('plugins');
  const installedQuery =
    useInstalledRegistryItemsQuery<RegistryItem>('plugins');
  // Each catalogue read updates the sources' freshness, which the source
  // picker shows.
  useEffect(() => {
    if (catalog.dataUpdatedAt || catalog.error)
      void invalidateQuery(['registry', 'sources']);
  }, [catalog.dataUpdatedAt, catalog.error, invalidateQuery]);

  const actionCallbacks = (
    _tab: RegistryCatalogTab,
    item: RegistryItem,
    itemId: string,
    isInstalled: boolean,
    reportSuccess?: () => void,
  ) => ({
    onError: (error: Error) => setMessage(error.message),
    onSuccess: () => {
      setOverrides((current) => new Map(current).set(itemId, !isInstalled));
      if (reportSuccess) reportSuccess();
      else
        setMessage(
          `${isInstalled ? 'Removed' : 'Added'} ${item.displayName || itemId}`,
        );
      void installedQuery.refetch().finally(() => {
        setOverrides((current) => {
          const next = new Map(current);
          next.delete(itemId);
          return next;
        });
      });
    },
  });
  const {
    startInstall,
    previewMutation,
    pluginMutation,
    modal,
    installOutcome,
    pluginsQuery,
  } = usePluginCatalogInstall({
    actionCallbacks,
    setMessage,
    onReviewRemoval: (item, plugin) =>
      setRemoveConfirm({ item, plugin, separate: true }),
  });

  const available = catalog.data ?? [];
  const installedListings = useMemo(
    () =>
      new Map(
        (installedQuery.data ?? []).map((row) => [getRegistryItemId(row), row]),
      ),
    [installedQuery.data],
  );
  // A listing ID can differ from its manifest name. A name match helps find
  // a Library entry, but never grants this source ownership of it.
  const library = useMemo(
    () => new Map((pluginsQuery.data ?? []).map((row) => [row.name, row])),
    [pluginsQuery.data],
  );
  const inventoryFailed = installedQuery.isError || pluginsQuery.isError;
  const inventoryStatus = inventoryFailed
    ? 'failed'
    : installedQuery.isLoading || pluginsQuery.isLoading
      ? 'loading'
      : undefined;
  const sourceItems =
    source === 'all'
      ? available
      : available.filter((item) => item.catalog?.sourceId === source);
  // A source containing only examples must still be browsable on its own.
  const apps = sourceItems.filter((item) => !item.tags?.includes('example'));
  const mixed = apps.length > 0 && apps.length < sourceItems.length;
  const fromSource = mixed && !showExamples ? apps : sourceItems;
  const resetFacets = () =>
    setFilter((current) => ({ ...current, worksWith: null, opensAs: null }));
  const shown = filterDiscover(fromSource, filter).sort(
    (a, b) => Number(Boolean(b.showcase)) - Number(Boolean(a.showcase)),
  );
  // Each facet counts what the search and the other facet leave, so a value
  // offered always has apps behind it; the chosen value stays to be cleared.
  const worksWith = facetCounts(
    filterDiscover(fromSource, { ...filter, worksWith: null }),
    WORKS_WITH_LABELS,
    (facts) => facts.worksWith,
    filter.worksWith,
  );
  const opensAs = facetCounts(
    filterDiscover(fromSource, { ...filter, opensAs: null }),
    OPENS_AS_LABELS,
    (facts) => facts.opensAs,
    filter.opensAs,
  );
  // A catalogue with a value for a facet keeps that facet's group, so a
  // search that matches nothing does not move the filters.
  const catalogueHasWorksWith =
    facetCounts(fromSource, WORKS_WITH_LABELS, (facts) => facts.worksWith)
      .length > 0;
  const catalogueHasOpensAs =
    facetCounts(fromSource, OPENS_AS_LABELS, (facts) => facts.opensAs).length >
    0;
  // What the folded filters are doing, named on their control.
  const activeMoreFilters = [
    mixed && showExamples ? 'Examples' : undefined,
    OPENS_AS_LABELS.find(([value]) => value === filter.opensAs)?.[1],
    source === 'all'
      ? undefined
      : (available.find((item) => item.catalog?.sourceId === source)
          ?.catalogSourceName ?? 'one source'),
  ].filter((label): label is string => label !== undefined);
  const stale = fromSource.some((item) => item.catalogFreshness === 'stale');
  const pendingId = previewMutation.isPending
    ? previewMutation.variables
    : pluginMutation.isPending
      ? pluginMutation.variables?.id
      : undefined;
  const clearFilter = () =>
    setFilter({ worksWith: null, opensAs: null, query: '' });

  const remoteAccess = <StationExtensionsAccess />;

  const worksFilter = (
    <FacetGroup
      className="discover__facet-group--works"
      shown={catalogueHasWorksWith}
      title={locale.ui('Works with')}
      allLabel="Everything"
      selected={filter.worksWith}
      values={worksWith}
      onSelect={(worksWith: RegistryAppWorksWith | null) =>
        setFilter((current) => ({ ...current, worksWith }))
      }
    />
  );

  const moreFilters = (
    <div className="discover__more-filters">
      <div className="discover__facet-group discover__facet-group--from">
        <MarketplaceSources
          selected={source}
          onSelect={(id) => {
            setSource(id);
            resetFacets();
          }}
          kinds={['plugins']}
          manage="sidebar"
          manageAll
          label={locale.ui('Sources')}
        />
        {mixed && (
          <Checkbox
            checked={showExamples}
            onChange={(checked) => {
              setShowExamples(checked);
              resetFacets();
            }}
          >
            {locale.ui('Show examples')}
          </Checkbox>
        )}
      </div>
      {!phone && worksFilter}
      <FacetGroup
        className="discover__facet-group--opens"
        shown={catalogueHasOpensAs}
        title={locale.ui('Opens as')}
        allLabel="Anywhere"
        selected={filter.opensAs}
        values={opensAs}
        onSelect={(opensAs: RegistryAppPlacement | null) =>
          setFilter((current) => ({ ...current, opensAs }))
        }
      />
      <nav
        {...locale.textProps}
        className="discover__elsewhere"
        aria-label={locale.ui('Explore more')}
      >
        <h2 {...locale.textProps} className="discover__facet-title">
          {locale.ui('Explore more')}
        </h2>
        <Button variant="ghost" onClick={() => navigate('/skills')}>
          <SparkleGlyph /> Skills <ArrowRightGlyph />
        </Button>
        <Button
          variant="ghost"
          onClick={() => navigate('/customize/tools/new?from=list')}
        >
          <PlugGlyph /> Tools <ArrowRightGlyph />
        </Button>
      </nav>
    </div>
  );

  return (
    <div className="discover">
      {extensionAccess.blocked && remoteAccess}
      <AppsLoadFailure />
      <div className="discover__layout">
        <input
          type="search"
          className="page__search-input discover__search"
          placeholder={locale.ui('Search apps')}
          aria-label={locale.ui('Search apps')}
          value={filter.query}
          onChange={(event) =>
            setFilter((current) => ({
              ...current,
              query: event.target.value,
            }))
          }
        />
        {phone && worksFilter}
        <aside
          className="discover__facets"
          aria-label={locale.ui('More filters')}
        >
          {phone ? (
            <PhoneFilters
              active={activeMoreFilters}
              count={catalog.data ? shown.length : undefined}
            >
              {moreFilters}
            </PhoneFilters>
          ) : (
            moreFilters
          )}
        </aside>
        <section className="discover__results" aria-label={locale.ui('Apps')}>
          {stale && (
            <p className="discover__notice" role="status">
              Some apps are from the last list Station could read from their
              source. Refresh the source in Manage sources to see what is there
              now.
            </p>
          )}
          {inventoryFailed && (
            <ErrorState
              variant="compact"
              title="Couldn’t check the apps in Library"
              action={
                <Button
                  {...locale.textProps}
                  size="sm"
                  onClick={() => {
                    if (installedQuery.isError) void installedQuery.refetch();
                    if (pluginsQuery.isError) void pluginsQuery.refetch();
                  }}
                >
                  {locale.ui('Retry')}
                </Button>
              }
            />
          )}
          {message && (
            <p className="discover__notice" role="status">
              {message}
            </p>
          )}
          {catalog.isLoading && catalog.data === undefined ? (
            <SkeletonList count={6} label={locale.ui('Loading apps')} />
          ) : catalog.error && catalog.data === undefined ? (
            <ErrorState
              title={locale.ui("Couldn't load apps")}
              description={describeReadFailure(catalog.error)}
              action={
                <Button
                  {...locale.textProps}
                  size="sm"
                  onClick={() => void catalog.refetch()}
                >
                  {locale.ui('Retry')}
                </Button>
              }
            />
          ) : available.length === 0 ? (
            <Empty
              variant="prominent"
              label={locale.ui('Your sources list no apps yet')}
              description={locale.ui('Add a source to find apps to add.')}
            />
          ) : shown.length === 0 ? (
            <FilteredEmpty
              query={filter.query || 'this filter'}
              noun="apps"
              onClear={clearFilter}
            />
          ) : (
            <ul className="discover__grid">
              {shown.map((item) => {
                const id = getRegistryItemId(item);
                const installed = installedListings.get(id);
                const added =
                  overrides.get(id) ?? (!!installed || !!item.installed);
                const match = added
                  ? undefined
                  : library.get(item.catalog?.itemId ?? id);
                const plugin = added
                  ? (installed?.installedPluginName ?? item.installedPluginName)
                  : match?.name;
                return (
                  <DiscoverCard
                    key={id}
                    item={item}
                    added={added}
                    match={
                      match && {
                        name: match.name,
                        version: 'version' in match ? match.version : undefined,
                      }
                    }
                    inventoryStatus={inventoryStatus}
                    pending={
                      pendingId === id ||
                      (pendingId !== undefined && pendingId === plugin)
                    }
                    outcome={
                      installOutcome.itemId === id &&
                      installOutcome.state.kind !== 'idle' ? (
                        <WriteOutcome
                          lead
                          state={installOutcome.state}
                          words={INSTALL_WORDS}
                          onCheck={installOutcome.check}
                          onRetry={installOutcome.retry}
                        />
                      ) : undefined
                    }
                    onReview={() => {
                      setMessage(null);
                      startInstall('plugins', item, id);
                    }}
                    onRemove={() =>
                      setRemoveConfirm({
                        item,
                        plugin: plugin ?? id,
                        separate: false,
                      })
                    }
                    refocusReview={refocusId === id}
                    onReviewFocused={() => setRefocusId(null)}
                    onManage={() =>
                      navigate(
                        plugin
                          ? `/apps/library/${encodeURIComponent(plugin)}`
                          : '/apps/library',
                      )
                    }
                  />
                );
              })}
            </ul>
          )}
        </section>
      </div>
      {!extensionAccess.blocked && remoteAccess}
      {modal}
      {removeConfirm && (
        <RemovePluginModal
          name={
            removeConfirm.separate
              ? removeConfirm.plugin
              : removeConfirm.item.displayName || removeConfirm.plugin
          }
          pluginName={removeConfirm.plugin}
          retainsData={(pluginsQuery.data ?? []).some(
            (plugin) =>
              plugin.name === removeConfirm.plugin &&
              !('status' in plugin) &&
              plugin.retainedOnRemoval === true,
          )}
          onCancel={() => setRemoveConfirm(null)}
          onConfirm={(appSlugs) => {
            const { item, plugin, separate } = removeConfirm;
            const id = getRegistryItemId(item);
            setRemoveConfirm(null);
            setMessage(null);
            const callbacks = actionCallbacks(
              'plugins',
              item,
              id,
              true,
              separate
                ? () =>
                    setMessage(
                      `Removed ${plugin}. Review ${item.displayName || id} again to install it from this source.`,
                    )
                : undefined,
            );
            pluginMutation.mutate(
              { id: plugin, action: 'uninstall' },
              {
                ...callbacks,
                onSuccess: () => {
                  setRefocusId(id);
                  callbacks.onSuccess();
                  if (appSlugs.length > 0)
                    removeApps.mutate(
                      { plugin, slugs: appSlugs },
                      {
                        onError: () =>
                          setMessage(
                            appsKeptMessage(item.displayName || plugin),
                          ),
                      },
                    );
                },
              },
            );
          }}
        />
      )}
    </div>
  );
}

function FacetGroup<T extends string>({
  className,
  shown,
  title,
  allLabel,
  selected,
  values,
  onSelect,
}: {
  className: string;
  /** Whether the catalogue has any value for this facet at all. */
  shown: boolean;
  title: string;
  allLabel: string;
  selected: T | null;
  values: Array<{ value: T; label: string; count: number }>;
  onSelect: (value: T | null) => void;
}) {
  if (!shown) return null;
  return (
    <fieldset className={`discover__facet-group ${className}`}>
      <legend className="discover__facet-title">{title}</legend>
      <ul className="discover__facet-list">
        <li>
          <button
            type="button"
            className="discover__facet"
            aria-pressed={selected === null}
            onClick={() => onSelect(null)}
          >
            {allLabel}
          </button>
        </li>
        {values.map((entry) => (
          <li key={entry.value}>
            <button
              type="button"
              className="discover__facet"
              aria-pressed={selected === entry.value}
              // Pressing the chosen value again clears it, so a value left at
              // zero by the search can always be let go.
              onClick={() =>
                onSelect(selected === entry.value ? null : entry.value)
              }
            >
              {/* Spaced so the name reads "Knowledge 2 apps", not "Knowledge2". */}
              <span>{entry.label}</span>{' '}
              <span className="discover__facet-count">
                {entry.count}{' '}
                <span className="sr-only">
                  {entry.count === 1 ? 'app' : 'apps'}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

function DiscoverCard({
  item,
  added,
  match,
  inventoryStatus,
  pending,
  outcome,
  onReview,
  onRemove,
  onManage,
  refocusReview,
  onReviewFocused,
}: {
  item: RegistryItem;
  added: boolean;
  match?: { name: string; version?: string };
  inventoryStatus?: 'loading' | 'failed';
  pending: boolean;
  /** How this app's install ended, in place of its trust line while it shows. */
  outcome?: ReactNode;
  onReview: () => void;
  onRemove: () => void;
  onManage: () => void;
  /** This card's app was just removed: focus its Review once it shows. */
  refocusReview: boolean;
  onReviewFocused: () => void;
}) {
  const locale = useLocale();
  const reviewRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!refocusReview || added || pending || !reviewRef.current) return;
    reviewRef.current.focus();
    onReviewFocused();
  }, [refocusReview, added, pending, onReviewFocused]);
  const id = getRegistryItemId(item);
  const name = item.displayName || id;
  const kind = discoverKind(item);
  const facts = appFactsOf(item);
  const brings = facts ? bringsLine(facts) : null;
  const trust = facts ? trustLine(facts) : null;
  const headingId = `discover-card-${id}`;
  const from = [item.catalogSourceName, item.version && `v${item.version}`]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="discover__card" aria-labelledby={headingId}>
      {item.showcase && (
        <AppShowcase
          showcase={item.showcase}
          name={name}
          from={from}
          added={added || !!match}
          busy={pending || !!inventoryStatus}
          onReview={onReview}
          onManage={onManage}
        />
      )}
      <div className="discover__card-head">
        <h3 id={headingId} className="discover__card-name">
          {name}
        </h3>
        {from && (!item.showcase || trust) && (
          <p className="discover__card-from">{from}</p>
        )}
      </div>
      {item.description && (
        <p className="discover__card-description">{item.description}</p>
      )}
      {facts ? (
        <dl className="discover__facts">
          {facts.screens.length > 0 ? (
            <div>
              <dt {...locale.textProps}>{locale.ui('Screens')}</dt>
              <dd>{facts.screens.join(' · ')}</dd>
            </div>
          ) : (
            <div>
              <dt {...locale.textProps}>{locale.ui('Opens as')}</dt>
              <dd>{opensAsLine(facts)}</dd>
            </div>
          )}
          <div>
            <dt {...locale.textProps}>{locale.ui('Brings')}</dt>
            <dd>{brings ?? 'nothing extra'}</dd>
          </div>
          {facts.toolServers.length > 0 && (
            <div>
              <dt {...locale.textProps}>{locale.ui('Needs')}</dt>
              <dd>
                {facts.toolServers.join(', ')}{' '}
                {facts.toolServers.length === 1
                  ? 'tool server'
                  : 'tool servers'}
              </dd>
            </div>
          )}
        </dl>
      ) : item.showcase && kind === 'unknown' ? null : (
        <p className="discover__card-kind">
          {kind === 'no-screen'
            ? 'No screen of its own: it adds skills, agents or providers.'
            : 'What it includes is shown when you review it.'}
        </p>
      )}
      {match && (
        <p className="discover__card-kind">
          <StatusChip tone="neutral">{locale.ui('In library')}</StatusChip>{' '}
          {match.name}
          {match.version ? ` v${match.version}` : ''} is installed separately.
          Review this source to check your options.
        </p>
      )}
      <div className="discover__card-footer">
        {outcome ? (
          outcome
        ) : item.showcase && !trust ? (
          <p className="discover__card-from">{from}</p>
        ) : trust === 'in-window' ? (
          <span {...locale.textProps} className="discover__trust">
            {locale.ui("Runs in Station's window")}
          </span>
        ) : trust === 'sandboxed' ? (
          <span className="discover__trust discover__trust--sandboxed">
            <LockGlyph /> Sandboxed
          </span>
        ) : (
          <span />
        )}
        <div className="discover__card-actions">
          {match && (
            <Button
              {...locale.textProps}
              variant="primary"
              size="sm"
              disabled={pending}
              aria-label={`Manage ${match.name}`}
              onClick={onManage}
            >
              {locale.ui('Manage')}
            </Button>
          )}
          {added ? (
            <>
              <StatusChip tone="active">{locale.ui('Added')}</StatusChip>
              <Button
                variant="secondary"
                size="sm"
                disabled={pending || !!inventoryStatus}
                aria-label={`Remove ${name}`}
                onClick={onRemove}
              >
                {pending ? 'Working…' : 'Remove'}
              </Button>
              <Button
                {...locale.textProps}
                variant="secondary"
                size="sm"
                aria-label={`Manage ${name}`}
                onClick={onManage}
              >
                {locale.ui('Manage')}
              </Button>
            </>
          ) : (
            <Button
              ref={reviewRef}
              variant={item.showcase && !match ? 'primary' : 'secondary'}
              size="sm"
              disabled={pending || !!inventoryStatus}
              aria-label={`Review ${name}`}
              onClick={onReview}
            >
              {inventoryStatus === 'failed'
                ? 'Unavailable'
                : inventoryStatus === 'loading'
                  ? 'Checking…'
                  : pending
                    ? 'Working…'
                    : 'Review'}
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}
