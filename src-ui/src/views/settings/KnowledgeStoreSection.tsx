import {
  type KnowledgeStoreRoot,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import {
  useCreateKnowledgeRootMutation,
  useDeleteKnowledgeRootMutation,
  useKnowledgeAdaptersQuery,
  useKnowledgeRootsQuery,
  useKnowledgeSourceCapabilitiesQuery,
  useValidateKnowledgeRootMutation,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { knowledgeRootIncarnationKey } from '@kontourai/station-shared/knowledge-root-identity';
import { type ReactNode, useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ArchiveGlyph, BrainGlyph } from '../../components/icons/Glyph';
import {
  KnowledgeSourceSearch,
  useScopedRecallAuthority,
} from '../../components/KnowledgeSourceSearch';
import { MarkdownFolderRow } from '../../components/MarkdownFolderRow';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageRow } from '../../components/PageRow';
import { PathAutocomplete } from '../../components/PathAutocomplete';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { userFacingErrorMessage } from '../../utils/errorText';
import './KnowledgeStoreSection.css';
import { KnowledgeSnapshot } from './KnowledgeSnapshot';
import { MemoryErasurePreview } from './MemoryErasurePreview';
import { MemoryReview } from './MemoryReview';
import { SettingsSection } from './SettingsSection';
import { settingsRow } from './settings-catalog';

const PERSONAL_DEFAULT_ADAPTER_ID = 'kit-default-store';
const OBSIDIAN_ADAPTER_ID = 'kit-obsidian-store';
/** `root:conversations`: personal-scoped but read-only, so not the person's store. */
const CONVERSATION_ADAPTER_ID = 'conversation-store';

function ConnectPersonalSource({
  authority,
  folder = false,
  onClose,
}: {
  authority?: ApiRequestScope;
  folder?: boolean;
  onClose: () => void;
}) {
  const createRoot = useCreateKnowledgeRootMutation(authority);
  const validateRoot = useValidateKnowledgeRootMutation(authority);
  const pathId = useId();
  const hintId = useId();
  const [path, setPath] = useState('');
  const adapterId = folder ? MARKDOWN_FOLDER_ADAPTER_ID : OBSIDIAN_ADAPTER_ID;
  const target = { adapterId, storeRoot: path };
  const validation =
    validateRoot.variables?.storeRoot === path ? validateRoot.data : undefined;
  const identity = folder ? validation?.folderIdentity : undefined;
  const checked = validation?.ok === true && (!folder || !!identity);
  return (
    <div className="knowledge-store-section__connect content-stack">
      <PageRow
        className="page-row--control-inline"
        label={
          <label htmlFor={pathId} className="settings__field-label">
            {folder ? 'Folder on this Station' : 'Obsidian vault path'}
          </label>
        }
        control={
          <Button
            variant="ghost"
            disabled={createRoot.isPending}
            onClick={onClose}
          >
            Cancel
          </Button>
        }
      />
      <PathAutocomplete
        id={pathId}
        aria-describedby={hintId}
        disabled={createRoot.isPending}
        value={path}
        onChange={(value) => {
          setPath(value);
          validateRoot.reset();
          if (createRoot.isError) createRoot.reset();
        }}
        browsable
        placeholder={folder ? '/path/to/notes' : '/path/to/vault'}
        className="editor-input"
      />
      <p id={hintId} className="settings__field-hint">
        {folder
          ? 'You and your personal agents can read Markdown and text files here, including future edits.'
          : 'Choose a nonempty vault on this Station. Only compatible records appear in search.'}
      </p>
      <ActionRow
        overflowLabel="More connection actions"
        secondary={
          !checked && (
            <Button
              disabled={!path.trim()}
              pending={validateRoot.isPending}
              onClick={() => {
                if (createRoot.isError) createRoot.reset();
                validateRoot.mutate(target);
              }}
            >
              {folder ? 'Check folder' : 'Validate'}
            </Button>
          )
        }
        primary={
          <Button
            variant="primary"
            disabled={!checked}
            pending={createRoot.isPending}
            onClick={() => {
              const input = { scope: { kind: 'personal' as const }, ...target };
              if (!folder) createRoot.mutate(input);
              else if (identity)
                createRoot.mutate(
                  { ...input, expectedFolderIdentity: identity },
                  { onSuccess: onClose, onError: () => validateRoot.reset() },
                );
            }}
          >
            {folder ? 'Connect read only' : 'Connect'}
          </Button>
        }
      />
      {folder && !path && <KnowledgeSnapshot />}
      {validation?.ok && !checked && (
        <ErrorState
          variant="compact"
          title="Update Station to verify this folder."
        />
      )}
      {validation?.ok === false && (
        <ErrorState
          variant="compact"
          title={folder ? 'Check the folder' : 'Vault validation failed'}
          description={validation.reason}
        />
      )}
      {validateRoot.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t check the folder"
          description={userFacingErrorMessage(validateRoot.error)}
          action={
            <Button onClick={() => validateRoot.mutate(target)}>Retry</Button>
          }
        />
      )}
      {createRoot.isError && (
        <ErrorState
          variant="compact"
          title={
            folder
              ? 'Couldn’t connect the folder'
              : "Couldn't connect that vault"
          }
          description={userFacingErrorMessage(createRoot.error)}
        />
      )}
    </div>
  );
}

function PersonalFolders({
  authority,
  folders,
}: {
  authority: ApiRequestScope;
  folders: KnowledgeStoreRoot[];
}) {
  const capabilities = useKnowledgeSourceCapabilitiesQuery(authority);
  const disconnect = useDeleteKnowledgeRootMutation(authority);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<KnowledgeStoreRoot>();
  const checking =
    capabilities.isPending ||
    capabilities.isFetching ||
    capabilities.isPlaceholderData;
  const manage =
    !checking && !capabilities.isError && capabilities.data?.canManageSources;
  const canConnect = manage && capabilities.data?.canCheckHostPaths;
  if (capabilities.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t check folder access"
        action={
          <Button onClick={() => void capabilities.refetch()}>Retry</Button>
        }
      />
    );
  if (capabilities.isPending)
    return <SkeletonBlock count={1} label="Checking folder access" />;
  if (!canConnect && !folders.length) return null;
  return (
    <div className="content-stack">
      <PageRow
        className="page-row--control-inline"
        label="Markdown folders"
        description={
          !folders.length && !open
            ? 'Search live notes from a folder or Obsidian vault.'
            : undefined
        }
        control={
          canConnect &&
          !open && <Button onClick={() => setOpen(true)}>Connect folder</Button>
        }
      />
      {canConnect && open && (
        <ConnectPersonalSource
          authority={authority}
          folder
          onClose={() => setOpen(false)}
        />
      )}
      {folders.map((root) => (
        <MarkdownFolderRow
          key={knowledgeRootIncarnationKey(root)}
          root={root}
          control={
            manage && (
              <Button
                variant="ghost"
                onClick={() => {
                  disconnect.reset();
                  setSelected(root);
                }}
              >
                Disconnect
              </Button>
            )
          }
        />
      ))}
      <ConfirmModal
        isOpen={!!selected}
        title="Disconnect folder?"
        message={`Stop searching ${selected?.displayName ?? 'this folder'} in Station. Your files stay in place.`}
        confirmLabel="Disconnect"
        confirmDisabled={!manage}
        pending={disconnect.isPending}
        error={
          disconnect.isError
            ? userFacingErrorMessage(disconnect.error)
            : undefined
        }
        onCancel={() => setSelected(undefined)}
        onConfirm={() => {
          if (!selected || !manage) return;
          disconnect.mutate(
            { rootId: selected.id, expectedRoot: selected },
            { onSuccess: () => setSelected(undefined) },
          );
        }}
      />
    </div>
  );
}

/** `children`: this card's Station setting rows; `SettingsView` owns their draft and save. */
export function KnowledgeStoreSection({
  children,
}: {
  children?: ReactNode;
} = {}) {
  const { navigate } = useNavigation();
  const authority = useHostRequestAuthorityScope() ?? undefined;
  const recall = useScopedRecallAuthority();
  const query = {
    requestScope: authority,
    requireRequestScope: true,
    keepPreviousData: false,
  };
  const rootsQuery = useKnowledgeRootsQuery(query);
  const adaptersQuery = useKnowledgeAdaptersQuery(query);
  const createRoot = useCreateKnowledgeRootMutation(authority);
  const [connectingVault, setConnectingVault] = useState(false);
  const ordinary = (rootsQuery.data ?? []).filter(
    (root) =>
      root.scope.kind === 'personal' &&
      !root.readPolicy &&
      root.adapterId !== CONVERSATION_ADAPTER_ID,
  );
  const personalRoot = ordinary.find(
    (root) => root.adapterId !== MARKDOWN_FOLDER_ADAPTER_ID,
  );
  const folders = ordinary.filter(
    (root): root is KnowledgeStoreRoot =>
      root.adapterId === MARKDOWN_FOLDER_ADAPTER_ID &&
      root.storeRoot !== undefined,
  );
  const hasFolders =
    !adaptersQuery.isError &&
    adaptersQuery.data?.some(
      (adapter) => adapter.id === MARKDOWN_FOLDER_ADAPTER_ID,
    );
  const scopeKey = JSON.stringify([
    authority?.apiBase,
    authority?.authorityKey,
  ]);

  const adapterDisplayName = (adapterId: string) =>
    adaptersQuery.data?.find((adapter) => adapter.id === adapterId)
      ?.displayName ?? adapterId;

  return (
    <SettingsSection
      icon={<BrainGlyph />}
      title="Your knowledge"
      id="section-knowledge"
      action={
        <Button
          variant="ghost"
          tone="link"
          onClick={() => navigate('/customize/knowledge')}
        >
          Open Knowledge
        </Button>
      }
    >
      <MemoryReview />
      <MemoryErasurePreview />
      <div
        {...settingsRow('personal-knowledge-store')}
        className="content-stack"
        tabIndex={-1}
      >
        {!authority ? (
          <p>Connect to this Station to manage personal knowledge.</p>
        ) : rootsQuery.isLoading ? (
          <div className="knowledge-store-section__skeleton">
            <SkeletonBlock count={2} label="Loading knowledge stores" />
          </div>
        ) : rootsQuery.isError ? (
          <ErrorState
            title="Couldn't load your knowledge store"
            description={userFacingErrorMessage(rootsQuery.error)}
            action={<Button onClick={() => rootsQuery.refetch()}>Retry</Button>}
          />
        ) : (
          <>
            {!personalRoot ? (
              <>
                <Empty
                  variant="prominent"
                  icon={
                    <span
                      className="knowledge-store-section__icon"
                      aria-hidden="true"
                    >
                      <ArchiveGlyph />
                    </span>
                  }
                  label={
                    folders.length
                      ? 'Save personal notes'
                      : 'Personal knowledge is off'
                  }
                  description="Optional. Nothing is imported automatically."
                  action={
                    <Button
                      variant="primary"
                      disabled={createRoot.isPending}
                      onClick={() =>
                        createRoot.mutate({
                          scope: { kind: 'personal' },
                          adapterId: PERSONAL_DEFAULT_ADAPTER_ID,
                        })
                      }
                    >
                      {createRoot.isPending
                        ? 'Creating…'
                        : 'Create recommended store'}
                    </Button>
                  }
                />
                {createRoot.isError && (
                  <ErrorState
                    className="knowledge-store-section__create-error"
                    variant="default"
                    title="Couldn't create your knowledge store"
                    description={userFacingErrorMessage(createRoot.error)}
                  />
                )}
                {connectingVault ? (
                  <ConnectPersonalSource
                    key={scopeKey}
                    authority={authority}
                    onClose={() => setConnectingVault(false)}
                  />
                ) : (
                  <Button
                    variant="ghost"
                    tone="link"
                    onClick={() => setConnectingVault(true)}
                  >
                    {recall && hasFolders
                      ? 'Connect a writable Obsidian store'
                      : 'Connect an existing Obsidian vault instead'}
                  </Button>
                )}
              </>
            ) : (
              <div className="knowledge-store-section__card">
                <div className="knowledge-store-section__status">
                  Personal knowledge is on. Agents with access can look up saved
                  records.
                </div>
                <KnowledgeSourceSearch root={personalRoot} />
                <details className="knowledge-store-section__details">
                  <summary>
                    <span>{personalRoot.displayName}</span> ·{' '}
                    <span>{adapterDisplayName(personalRoot.adapterId)}</span>
                  </summary>
                  <code className="knowledge-store-section__path">
                    {personalRoot.storeRoot}
                  </code>
                </details>
              </div>
            )}
            {recall && adaptersQuery.isError && (
              <ErrorState
                variant="compact"
                title="Couldn't load folder options"
                action={
                  <Button onClick={() => void adaptersQuery.refetch()}>
                    Retry
                  </Button>
                }
              />
            )}
            {recall && hasFolders && (
              <PersonalFolders
                key={scopeKey}
                authority={recall}
                folders={folders}
              />
            )}
          </>
        )}
      </div>
      {children}
    </SettingsSection>
  );
}
