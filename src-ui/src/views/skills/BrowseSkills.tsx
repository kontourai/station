import type { RegistryItem } from '@kontourai/station-contracts/catalog';
import {
  useRegistryItemsQuery,
  useRegistrySkillActionMutation,
  useRegistrySkillReviewQuery,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { skillDetailPath } from '../../app-shell/skill-routes';
import { Button } from '../../components/Button';
import { DetailHeader } from '../../components/DetailHeader';
import { Dialog } from '../../components/Dialog';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { MarketplaceSources } from '../../components/registry/MarketplaceSources';
import { getRegistrySkillInstallRefusal } from '../../components/registry/registryCatalogModel';
import { SplitPaneLayout } from '../../components/SplitPaneLayout';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { rankSearchResults } from '../../lib/composerSearch';
import { SkillContentPreview } from './SkillContentPreview';

function title(item: RegistryItem) {
  return item.displayName ?? item.catalog?.itemId ?? item.id;
}

export function BrowseSkills() {
  const { navigate } = useNavigation();
  const mobile = useIsMobile();
  const catalogue = useRegistryItemsQuery<RegistryItem>('skills');
  const action = useRegistrySkillActionMutation();
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('all');
  const [showSources, setShowSources] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<RegistryItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = (catalogue.data ?? []).filter(
    (item) => source === 'all' || item.catalog?.sourceId === source,
  );
  // Best match first; a word in the description still finds a skill.
  const filtered = rankSearchResults(items, search, (item) => [
    { text: title(item), kind: 'name' },
    { text: item.description, kind: 'description' },
  ]);
  const selected = items.find((item) => item.id === selectedId);
  const preview = useRegistrySkillReviewQuery(selected?.id);
  const refusal =
    selected && getRegistrySkillInstallRefusal('skills', selected);

  function select(id: string | null) {
    setSelectedId(id);
    setError(null);
  }

  async function add(item: RegistryItem, digest: string) {
    setError(null);
    try {
      await action.mutateAsync({
        id: item.id,
        action: 'install',
        reviewedMarkdownDigest: digest,
      });
    } catch {
      setError(
        'Could not add this skill. Open it again to review the current version.',
      );
    }
  }

  async function remove(item: RegistryItem) {
    setError(null);
    try {
      await action.mutateAsync({ id: item.id, action: 'uninstall' });
      setRemoving(null);
    } catch {
      setError('Could not remove this skill.');
    }
  }

  const actions = selected && (
    <div className="skill-browse__actions">
      {selected.installed ? (
        <>
          <Button
            variant="primary"
            onClick={() =>
              navigate(skillDetailPath(selected.catalog?.itemId ?? selected.id))
            }
          >
            Open
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              setError(null);
              setRemoving(selected);
            }}
          >
            Remove
          </Button>
        </>
      ) : (
        <Button
          variant="primary"
          disabled={
            !preview.data || !!preview.error || !!refusal || action.isPending
          }
          onClick={() =>
            preview.data && void add(selected, preview.data.digest)
          }
        >
          Add to my skills
        </Button>
      )}
    </div>
  );

  return (
    <>
      <SplitPaneLayout
        label="published skills"
        title="Browse skills"
        items={filtered.map((item) => ({
          id: item.id,
          name: title(item),
          subtitle: item.description,
          badge: item.installed ? (
            <StatusChip tone="active">Added</StatusChip>
          ) : undefined,
        }))}
        loading={catalogue.isLoading}
        error={catalogue.error}
        onRetry={() => void catalogue.refetch()}
        collectionEmpty={items.length === 0}
        selectedId={selected?.id ?? null}
        onSelect={select}
        onDeselect={() => select(null)}
        searchValue={search}
        onSearch={setSearch}
        searchPlaceholder="Search published skills…"
        listEmptyTitle="Choose a source to browse"
        emptyTitle="Select a skill to read it"
        listIntro={
          <div className="skill-browse__intro">
            <p>Adding a skill doesn’t give it to any agent yet.</p>
            <p className="skill-browse__sources-note">
              From the same sources as Apps › Discover.
            </p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setShowSources(true)}
            >
              Sources…
            </Button>
          </div>
        }
      >
        {selected && (
          <article className="skill-detail">
            <DetailHeader
              title={title(selected)}
              subtitle={selected.catalogSourceName}
              mobileFooter={mobile ? actions : undefined}
            />
            {preview.isPending ? (
              <SkeletonBlock label="Loading preview" />
            ) : preview.error ? (
              <ErrorState
                variant="compact"
                mark="glyph"
                title="Couldn't load the verified preview"
              />
            ) : (
              preview.data && (
                <SkillContentPreview
                  key={selected.id}
                  content={preview.data.markdown}
                />
              )
            )}
            {!removing && error && (
              <ErrorState variant="compact" mark="glyph" title={error} />
            )}
            {refusal && !selected.installed && <p role="status">{refusal}</p>}
            {!mobile && actions}
          </article>
        )}
      </SplitPaneLayout>
      {showSources && (
        <Dialog
          title="Skill sources"
          closeLabel="Close skill sources"
          onClose={() => setShowSources(false)}
        >
          <MarketplaceSources
            kinds={['skills']}
            selected={source}
            pathsInOptions={false}
            onSelect={(id) => {
              setSource(id);
              select(null);
            }}
          />
        </Dialog>
      )}
      {removing && (
        <ConfirmModal
          isOpen
          title={`Remove ${title(removing)}?`}
          message="Agents that use it lose it in new chats."
          variant="danger"
          confirmLabel="Remove"
          pending={action.isPending}
          onConfirm={() => void remove(removing)}
          onCancel={() => {
            setError(null);
            setRemoving(null);
          }}
          error={error}
          overlayClassName="responsive-sheet"
        />
      )}
    </>
  );
}
