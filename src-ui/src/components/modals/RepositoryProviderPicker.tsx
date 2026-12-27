import type {
  RepositoryProvider,
  RepositoryProviderPage,
} from '@kontourai/station-contracts/project';
import { getJson, readEnvelopeOrThrow } from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { InlineLink } from '../InlineLink';
import { ForgeMark } from '../icons/ForgeMark';
import { LinkGlyph } from '../icons/Glyph';
import { RepositoryProviderRecovery } from './RepositoryProviderRecovery';
import './RepositoryProviderPicker.css';

const hosts = [
  { id: 'github', label: 'GitHub' },
  { id: 'gitlab', label: 'GitLab' },
] as const;

/**
 * "Where is the repository? GitHub · GitLab · URL". GitHub and GitLab list what the
 * account signed in on this Station can see; choosing one fills the URL and
 * returns to URL, so the chosen address is the one field left to read.
 */
export function RepositoryProviderPicker({
  scope,
  onChoose,
}: {
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  onChoose: (url: string, branch: string | undefined) => void;
}) {
  const [provider, setProvider] = useState<RepositoryProvider>();
  const [page, setPage] = useState(1);
  const [protocol, setProtocol] = useState<'https' | 'ssh'>('https');
  const protocolId = useId();
  const labelId = useId();

  const catalog = useQuery({
    queryKey: [
      'repository-provider',
      scope.apiBase,
      scope.authorityKey,
      provider,
      page,
    ],
    enabled: Boolean(provider),
    retry: false,
    staleTime: 0,
    queryFn: async () => {
      if (!provider || !scope.isCurrent())
        throw new Error('Station access changed. Choose the repository again.');
      const response = await getJson(
        `${scope.apiBase}/api/projects/repository-providers/${provider}?page=${page}`,
        { requestScope: scope },
      );
      const data = await readEnvelopeOrThrow<RepositoryProviderPage>(response);
      if (!data || !scope.isCurrent())
        throw new Error('Repository account could not be confirmed.');
      return data;
    },
  });
  return (
    <section aria-label="Repository source">
      {/* biome-ignore lint/a11y/useSemanticElements: the label sits inline with the chips, which a fieldset legend cannot do. */}
      <div
        className="repository-provider-picker"
        role="group"
        aria-labelledby={labelId}
      >
        <span
          className="repository-provider-picker__label editor-label"
          id={labelId}
        >
          Where is the repository?
        </span>
        <span className="repository-provider-picker__choices">
          {hosts.map(({ id, label }) => (
            <Button
              key={id}
              type="button"
              variant="secondary"
              aria-pressed={provider === id}
              onClick={() => {
                setProvider(id);
                setPage(1);
              }}
            >
              <ForgeMark forge={id} /> {label}
            </Button>
          ))}
          <Button
            type="button"
            variant="secondary"
            aria-pressed={!provider}
            onClick={() => setProvider(undefined)}
          >
            <LinkGlyph /> URL
          </Button>
        </span>
      </div>
      {provider && (
        <>
          {catalog.isFetching ? (
            <p role="status">Reading accessible repositories…</p>
          ) : catalog.isError ? (
            <RepositoryProviderRecovery
              provider={provider}
              authority={scope}
              error={catalog.error}
              onRetry={() => void catalog.refetch()}
            />
          ) : catalog.data ? (
            <>
              <p className="editor-hint">
                Signed in as {catalog.data.account.login}
                {provider === 'github' ? (
                  <>
                    {' · '}
                    <InlineLink
                      to="/customize/engines"
                      label="Manage the GitHub sign-in"
                    >
                      Manage
                    </InlineLink>
                  </>
                ) : null}
              </p>
              <label htmlFor={protocolId}>Clone protocol</label>
              <select
                id={protocolId}
                className="editor-input"
                value={protocol}
                onChange={(event) =>
                  setProtocol(event.target.value === 'ssh' ? 'ssh' : 'https')
                }
              >
                <option value="https">HTTPS</option>
                <option value="ssh">SSH</option>
              </select>
              <ul className="repository-provider-picker__list">
                {catalog.data.repositories.map((repository) => (
                  <li key={repository.id}>
                    <span>
                      <strong>{repository.fullName}</strong> ·{' '}
                      {repository.visibility}
                      {repository.defaultBranch
                        ? ` · ${repository.defaultBranch}`
                        : ''}
                    </span>
                    <Button
                      type="button"
                      aria-label={`Use ${repository.fullName}`}
                      onClick={() => {
                        if (
                          catalog.isError ||
                          catalog.isFetching ||
                          !scope.isCurrent()
                        )
                          return;
                        onChoose(
                          protocol === 'ssh'
                            ? repository.sshCloneUrl
                            : repository.httpsCloneUrl,
                          repository.defaultBranch,
                        );
                        setProvider(undefined);
                      }}
                    >
                      Use
                    </Button>
                  </li>
                ))}
              </ul>
              {!catalog.data.repositories.length && (
                <p>
                  No repositories on this page. Paste a Git URL if the
                  repository is outside this account listing.
                </p>
              )}
            </>
          ) : null}
          <ActionRow
            overflowLabel="More repository actions"
            primary={
              !catalog.isFetching &&
              !catalog.isError &&
              catalog.data?.hasMore ? (
                <Button
                  type="button"
                  onClick={() => setPage((current) => current + 1)}
                >
                  Next repositories
                </Button>
              ) : undefined
            }
            secondary={
              !catalog.isFetching &&
              !catalog.isError &&
              catalog.data &&
              page > 1 ? (
                <Button
                  type="button"
                  onClick={() => setPage((current) => current - 1)}
                >
                  Previous repositories
                </Button>
              ) : undefined
            }
            overflow={[
              {
                key: 'refresh',
                label: 'Refresh repositories',
                disabled: catalog.isFetching,
                onSelect: () => void catalog.refetch(),
              },
            ]}
          />
        </>
      )}
    </section>
  );
}
