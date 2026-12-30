import type {
  ProjectIdentityView,
  ProjectPortableIdentity,
} from '@kontourai/station-contracts/project-identity';
import {
  getJson,
  mutateJson,
  readEnvelopeOrThrow,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { ErrorState, SkeletonBlock } from '../../components/state';

/** Only open checkout details ask the Station to inspect the folder. */
export function ProjectRepositoryCorrection({
  slug,
  projectId,
  authority,
  identity,
}: {
  slug: string;
  projectId: string;
  authority: ApiRequestScope;
  identity: ProjectPortableIdentity;
}) {
  const client = useQueryClient();
  const input = useId();
  const [choice, choose] = useState('');
  const url = `${authority.apiBase}/api/projects/${encodeURIComponent(slug)}/identity`;
  const scope = [authority.apiBase, authority.authorityKey];
  const key = ['projects', slug];
  const refresh = async () => {
    // The Project list shows the primary remote too. Leave other Stations alone.
    await Promise.all(
      [
        [...key, 'identity', ...scope, projectId],
        [...key, 'resolution', ...scope],
        [...key, 'detail', ...scope],
        ['projects', 'list', ...scope],
        ['projects', ...scope],
      ].map((queryKey) => client.invalidateQueries({ queryKey })),
    );
  };
  const options = useQuery({
    queryKey: [
      ...key,
      'repository-choices',
      ...scope,
      projectId,
      identity.id,
      identity.updatedAt,
      identity.repos[0].id,
    ],
    retry: false,
    queryFn: async ({ signal }) => {
      const view = await readEnvelopeOrThrow<
        ProjectIdentityView & { repositoryChoices?: string[] }
      >(
        await getJson(`${url}?repositoryChoices=1`, {
          requestScope: authority,
          signal,
        }),
      );
      // Older Stations and callers without permission get the ordinary identity.
      if (!view?.repositoryChoices) return [];
      if (
        !Array.isArray(view.repositoryChoices) ||
        !view.repositoryChoices.every(
          (address) => typeof address === 'string' && address.length > 0,
        ) ||
        view.association.portableProjectId !== identity.id ||
        view.association.localProjectId !== projectId ||
        view.association.localProjectSlug !== slug ||
        view.identity.id !== identity.id ||
        view.identity.updatedAt !== identity.updatedAt ||
        view.identity.repos[0]?.id !== identity.repos[0].id
      )
        throw new Error('This Project changed.');
      return view.repositoryChoices;
    },
  });
  const save = useMutation({
    retry: false,
    mutationFn: async (replaceWith: string) => {
      const response = await mutateJson(
        `${url}/repositories`,
        'POST',
        { requestScope: authority },
        {
          expectedIdentity: identity,
          expectedLocalProjectId: projectId,
          replaceWith,
        },
      );
      const saved = await readEnvelopeOrThrow<ProjectIdentityView>(response);
      if (
        saved?.association.localProjectId !== projectId ||
        saved.association.localProjectSlug !== slug ||
        saved.identity.id !== identity.id ||
        saved.identity.repos[0]?.id !== replaceWith
      )
        throw new Error('Station could not confirm the repository.');
    },
    onSuccess: refresh,
  });
  if (options.isError || save.isError)
    return (
      <ErrorState
        variant="compact"
        title={
          save.isError
            ? 'Couldn’t confirm the change'
            : 'Couldn’t check the other repositories in this folder'
        }
        description={
          save.isError
            ? 'Check the current repository before trying again.'
            : undefined
        }
        action={
          <Button
            variant="secondary"
            disabled={options.isFetching}
            onClick={() => {
              choose('');
              save.reset();
              void options.refetch();
              void refresh();
            }}
          >
            Check again
          </Button>
        }
      />
    );
  if (options.isPending)
    return <SkeletonBlock count={1} label="Checking for other repositories…" />;
  if (!options.data.length) return null;
  const selected = options.data.includes(choice) ? choice : '';
  const busy = save.isPending || save.isSuccess || options.isFetching;
  return (
    <section className="project-sources__form" aria-label="Change repository">
      <label htmlFor={input}>Repository for this Project</label>
      <select
        id={input}
        className="editor-input"
        value={selected}
        disabled={busy}
        onChange={(event) => choose(event.target.value)}
      >
        <option value="">Choose another repository</option>
        {options.data.map((address) => (
          <option value={address} key={address}>
            {address}
          </option>
        ))}
      </select>
      <p className="project-sources__hint">
        The Project keeps this folder. Git remotes and files stay as they are.
      </p>
      <Button
        variant="secondary"
        disabled={!selected || busy}
        onClick={() => save.mutate(selected)}
      >
        {save.isPending ? 'Changing…' : 'Change repository'}
      </Button>
    </section>
  );
}
