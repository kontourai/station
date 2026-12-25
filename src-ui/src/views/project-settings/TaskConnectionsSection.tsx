import {
  declaredContributionIds,
  isContributionEnabled,
  type ProjectExecutionOfferMutation,
} from '@kontourai/station-contracts/contribution';
import {
  type ProjectIdentityView,
  type ProjectPortableIdentity,
  selectPrimaryResource,
} from '@kontourai/station-contracts/project-identity';
import {
  useProjectIdentityQuery,
  useProjectResolutionQuery,
} from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { isProjectIdentityNotPrepared } from '@kontourai/station-sdk/project-identity';
import {
  usePrepareTaskProject,
  useTaskConnectionOwner,
  useTaskProjectOffers,
} from '@kontourai/station-sdk/project-task-connections';
import { useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { PageSection, PageSectionGroup } from '../../components/PageSection';
import { StationPath } from '../../components/StationPath';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { Tag } from '../../components/Tag';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import { copyToClipboard } from '../../lib/clipboard';
import { projectSetupObstacle } from '../../lib/project-setup';

interface Props {
  scope: ApiRequestScope;
  slug: string;
  projectId: string;
  sources: () => void;
}

export function TaskConnectionsSection(props: Props) {
  const { scope, slug, projectId } = props;
  const owner = useTaskConnectionOwner(scope);
  const identity = useProjectIdentityQuery(slug, {
    requestScope: scope,
    requireRequestScope: true,
    expectedProjectId: projectId,
    enabled: owner.isSuccess,
    retry: false,
    refetchOnMount: 'always',
    keepPreviousData: false,
  });
  const prepare = usePrepareTaskProject(scope, slug, projectId);
  const missing =
    identity.isError && isProjectIdentityNotPrepared(identity.error);
  return (
    <PageSection
      id="section-task-connections"
      className="project-settings__section"
      title="Task connections"
      description="Choose where this Project can run. Each Station controls its own folders."
    >
      {owner.isError ? (
        <ErrorState
          title={
            (owner.error as { status?: number }).status === 403
              ? 'Owner access required'
              : "Couldn't verify task access"
          }
          description="Sign in as the owner and enable the Station Fleet preview."
          action={<Button onClick={() => void owner.refetch()}>Retry</Button>}
        />
      ) : missing ? (
        <div className="content-stack">
          <p>
            Prepare a Project ID to match copies across Stations. You’ll choose
            folders separately.
          </p>
          {prepare.isError ? (
            <ErrorState
              variant="compact"
              title="Couldn't prepare this Project"
              description={projectSetupObstacle(prepare.error)?.text}
              action={
                <Button
                  onClick={() => {
                    prepare.reset();
                    void identity.refetch();
                  }}
                >
                  Check again
                </Button>
              }
            />
          ) : (
            <Button
              variant="primary"
              pending={prepare.isPending}
              onClick={() => prepare.mutate(undefined)}
            >
              Prepare project
            </Button>
          )}
        </div>
      ) : identity.isError ? (
        <ErrorState
          title="Couldn't load project details"
          action={
            <Button onClick={() => void identity.refetch()}>Retry</Button>
          }
        />
      ) : !identity.data ||
        !identity.isFetchedAfterMount ||
        !owner.isSuccess ? (
        <SkeletonList label="Checking task connections" />
      ) : (
        <PreparedProject
          key={identity.data.identity.id}
          {...props}
          view={identity.data}
        />
      )}
    </PageSection>
  );
}

function Transfer({ identity }: { identity: ProjectPortableIdentity }) {
  const [copied, setCopied] = useState<boolean>();
  const content = JSON.stringify(identity, null, 2);
  return (
    <PageSectionGroup
      title="Run tasks elsewhere"
      description="On the other computer, open Station and choose Attach a project."
    >
      <PageGroupList>
        <PageRow
          label="Project setup"
          description="Includes the Project ID and repository names. Files, local paths and access stay here."
          control={
            <ActionRow
              primaryFirst
              overflowLabel="Project setup options"
              primary={
                <Button
                  onClick={async () =>
                    setCopied(await copyToClipboard(content))
                  }
                >
                  {copied ? 'Copied' : 'Copy setup'}
                </Button>
              }
              secondary={
                <Button
                  variant="ghost"
                  onClick={() => {
                    const url = URL.createObjectURL(
                      new Blob([content], { type: 'application/json' }),
                    );
                    const anchor = document.createElement('a');
                    anchor.href = url;
                    anchor.download = 'station-project.json';
                    anchor.click();
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                >
                  Download
                </Button>
              }
            />
          }
        />
      </PageGroupList>
      {copied === false && (
        <p>Clipboard unavailable. Download the setup file instead.</p>
      )}
    </PageSectionGroup>
  );
}

function PreparedProject({
  scope,
  slug,
  sources,
  view,
}: Props & { view: ProjectIdentityView }) {
  const stationName = useActiveStationName() ?? 'this Station';
  const { review, change } = useTaskProjectOffers(scope, view.association);
  const resolution = useProjectResolutionQuery(slug, {
    requestScope: scope,
    requireRequestScope: true,
    retry: false,
  });
  const [pending, setPending] = useState<{
    input: ProjectExecutionOfferMutation;
    folder?: string;
  }>();
  const expected = review.data?.expected ?? undefined;
  const declared = declaredContributionIds(expected, 'execution');
  const available =
    resolution.isSuccess && resolution.data?.posture === 'backing'
      ? resolution.data.resources
      : [];
  const { identity } = view;
  return (
    <div className="content-stack">
      {selectPrimaryResource(identity.repos).ok ? (
        <Transfer identity={identity} />
      ) : (
        <Empty
          label={
            identity.repos.length
              ? 'Choose one primary folder in Sources to export setup'
              : 'Add a source before setting up task connections'
          }
        />
      )}
      <PageSectionGroup
        title="Run incoming tasks here"
        description="Stations with task access can start work in folders you offer."
      >
        {review.isError ? (
          <ErrorState
            title="Couldn't load folder offers"
            action={
              <Button onClick={() => void review.refetch()}>Retry</Button>
            }
          />
        ) : !review.data ||
          !review.isFetchedAfterMount ||
          resolution.isLoading ? (
          <SkeletonList label="Checking folders" />
        ) : (
          <>
            {resolution.isError && (
              <ErrorState
                variant="compact"
                title="Couldn't check local folders"
                action={
                  <Button onClick={() => void resolution.refetch()}>
                    Retry
                  </Button>
                }
              />
            )}
            {identity.repos.length > 0 && (
              <PageGroupList>
                {identity.repos.map((repo) => {
                  const resource = available.find(
                    (row) => row.resourceId === repo.id,
                  );
                  const folder =
                    resource?.state === 'bound' ? resource.path : undefined;
                  const marked = declared.includes(repo.id);
                  const offered = marked && isContributionEnabled(expected);
                  const withdraw = offered || (marked && !folder);
                  return (
                    <PageRow
                      key={repo.id}
                      label={repo.id}
                      tag={
                        <Tag>
                          {offered ? 'Offered' : marked ? 'Paused' : 'Private'}
                        </Tag>
                      }
                      description={
                        folder ? (
                          <StationPath
                            path={folder}
                            stationName={stationName}
                          />
                        ) : (
                          'Check this folder in Sources.'
                        )
                      }
                      control={
                        folder || withdraw ? (
                          <Button
                            disabled={review.isFetching || change.isPending}
                            onClick={() => {
                              if (!review.data) return;
                              change.reset();
                              setPending({
                                input: {
                                  ...review.data,
                                  resourceId: repo.id,
                                  enabled: !withdraw,
                                  ...(!withdraw && { expectedFolder: folder }),
                                },
                                folder,
                              });
                            }}
                          >
                            {withdraw ? 'Withdraw' : 'Offer folder'}
                          </Button>
                        ) : undefined
                      }
                    />
                  );
                })}
              </PageGroupList>
            )}
            <Button variant="ghost" onClick={sources}>
              Manage sources
            </Button>
          </>
        )}
      </PageSectionGroup>
      {pending && (
        <ConfirmModal
          isOpen
          title={
            pending.input.enabled
              ? 'Offer this folder?'
              : 'Withdraw this folder?'
          }
          message={
            pending.input.enabled
              ? 'Stations with task access can run commands and change files in this Project folder.'
              : 'This stops new tasks from using this offer. Work already running may continue.'
          }
          details={
            <PageGroupList>
              <PageRow
                label={pending.input.resourceId}
                description={
                  pending.folder ? (
                    <StationPath
                      path={pending.folder}
                      stationName={stationName}
                    />
                  ) : (
                    stationName
                  )
                }
              />
            </PageGroupList>
          }
          confirmLabel={
            pending.input.enabled ? 'Offer folder' : 'Withdraw folder'
          }
          pending={change.isPending}
          error={
            change.isError
              ? 'The offer could not be confirmed. Close and check the current settings.'
              : undefined
          }
          confirmDisabled={
            change.isError ||
            review.isError ||
            (pending.input.enabled &&
              !available.some(
                (row) =>
                  row.state === 'bound' &&
                  row.resourceId === pending.input.resourceId &&
                  row.path === pending.folder,
              ))
          }
          onConfirm={() =>
            change.mutate(pending.input, {
              onSuccess: () => setPending(undefined),
            })
          }
          onCancel={() => {
            if (!change.isPending) {
              setPending(undefined);
              if (change.isError) {
                void review.refetch();
                void resolution.refetch();
              }
            }
          }}
        />
      )}
    </div>
  );
}
