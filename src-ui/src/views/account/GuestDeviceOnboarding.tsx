import { JoinDevicePairingPanel } from '@kontourai/station-connect';
import type { MemberProjectView } from '@kontourai/station-contracts/project';
import {
  getProjectView,
  listProjectViews,
  StationHttpError,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { IconButton } from '../../components/IconButton';
import { ArrowLeftGlyph, RefreshGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { PageRow } from '../../components/PageRow';
import { useIsPageFramed } from '../../components/page-frame';
import { MyAccessPanel } from '../../components/profile/MyAccessPanel';
import { Empty, SkeletonList } from '../../components/state';
import { ToolLibraryClientContext } from '../agent-editor/ToolLibraryContext';
import {
  rememberSharedWork,
  type SharedWorkDestination,
} from './account-entry-continuation';
import {
  classifyGuestReadFailure,
  GuestAccountRequired,
  GuestAccountUnavailable,
  GuestApprovalRequired,
  requireGuestAccount,
} from './guest-account-authority';

const loadSharedTasks = () =>
  import('./GuestSharedTaskView').then(({ GuestSharedTaskView }) => ({
    default: GuestSharedTaskView,
  }));

const loadProjectAccess = () =>
  import('./GuestProjectAccessView').then(({ GuestProjectAccessView }) => ({
    default: GuestProjectAccessView,
  }));

const options = (signal: AbortSignal) => ({
  authentication: 'omit' as const,
  signal,
  timeoutMs: 15_000,
  maxResponseBytes: 64 * 1024,
});

function member(value: unknown): MemberProjectView {
  if (
    !value ||
    typeof value !== 'object' ||
    !('version' in value) ||
    value.version !== 'station.member-project/v1' ||
    !('kind' in value) ||
    value.kind !== 'member-project' ||
    !('actions' in value) ||
    !Array.isArray(value.actions)
  )
    throw new Error('Station returned a personal Project view to guest entry.');
  return value as MemberProjectView;
}

export function GuestDeviceOnboarding({
  apiBase,
  principalId,
  destination,
  onWorkChange,
  onAccountRequired,
}: {
  apiBase: string;
  principalId: string;
  destination?: SharedWorkDestination;
  onWorkChange?: (destination?: SharedWorkDestination) => void;
  onAccountRequired: () => void;
}) {
  const client = useQueryClient();
  const framed = useIsPageFramed();
  const [request, setRequest] = useState<{ clientInstanceId: string }>();
  const [invitedBrowserRequest] = useState(() => ({
    clientInstanceId: randomCorrelationId(),
  }));
  const [pairingDismissed, setPairingDismissed] = useState(false);
  const projectRows = useRef(new Map<string, HTMLLIElement>());
  const [work, setWork] = useState(destination);
  const openWork = useCallback(
    (next?: SharedWorkDestination) => {
      setWork(next);
      rememberSharedWork(next);
      onWorkChange?.(next);
    },
    [onWorkChange],
  );
  const [hiddenProject, setHiddenProject] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const onAccountRequiredRef = useRef(onAccountRequired);
  onAccountRequiredRef.current = onAccountRequired;
  const projects = useQuery({
    queryKey: ['guest-projects', apiBase, principalId],
    queryFn: async ({ signal }) => {
      try {
        await requireGuestAccount(apiBase, principalId, signal);
        const values = await listProjectViews(apiBase, options(signal));
        await requireGuestAccount(apiBase, principalId, signal);
        return values.map(member);
      } catch (cause) {
        return classifyGuestReadFailure(cause, apiBase, principalId, signal);
      }
    },
    retry: false,
    gcTime: 0,
  });
  const selected = projects.isSuccess
    ? projects.data.find((project) => project.id === work?.projectId)
    : undefined;
  const selectedProject = selected?.slug;
  const detail = useQuery({
    queryKey: [
      'guest-project',
      apiBase,
      principalId,
      selectedProject,
      selected?.id,
    ],
    queryFn: async ({ signal }) => {
      try {
        await requireGuestAccount(apiBase, principalId, signal);
        const value = member(
          await getProjectView(apiBase, selectedProject!, options(signal)),
        );
        await requireGuestAccount(apiBase, principalId, signal);
        if (value.id !== selected?.id || value.slug !== selectedProject)
          throw new StationHttpError(404, 'Project access changed.');
        return value;
      } catch (cause) {
        return classifyGuestReadFailure(cause, apiBase, principalId, signal);
      }
    },
    // Each shared read checks the current account and exact publication.
    // Opening a Task needs only its verified catalogue Project. Load the
    // administration view when the guest actually visits the Project.
    enabled: !!selectedProject && !work?.shareId,
    retry: false,
    gcTime: 0,
  });
  const accountRequired =
    projects.error instanceof GuestAccountRequired ||
    detail.error instanceof GuestAccountRequired;
  const approvalRequired =
    projects.error instanceof GuestApprovalRequired ||
    detail.error instanceof GuestApprovalRequired;
  useEffect(() => {
    if (!accountRequired) return;
    onAccountRequiredRef.current();
  }, [accountRequired]);
  useEffect(() => {
    if (
      !selectedProject ||
      !(detail.error instanceof StationHttpError) ||
      detail.error.status !== 404
    )
      return;
    let current = true;
    const slug = selectedProject;
    openWork();
    setHiddenProject(slug);
    setNotice(
      'Project details are unavailable. Shared Projects were refreshed.',
    );
    void projects.refetch().finally(() => {
      if (current) setHiddenProject(undefined);
    });
    return () => {
      current = false;
    };
  }, [detail.error, projects, selectedProject, openWork]);
  useEffect(
    () => () => {
      void client.cancelQueries({
        queryKey: ['guest-projects', apiBase, principalId],
      });
      void client.removeQueries({
        queryKey: ['guest-projects', apiBase, principalId],
      });
      void client.cancelQueries({
        queryKey: ['guest-project', apiBase, principalId],
      });
      void client.removeQueries({
        queryKey: ['guest-project', apiBase, principalId],
      });
    },
    [apiBase, client, principalId],
  );

  const pairingRequest =
    request ??
    (approvalRequired && destination?.projectId && !pairingDismissed
      ? invitedBrowserRequest
      : undefined);
  if (pairingRequest && !accountRequired)
    return (
      <div className="account-entry__device-onboarding">
        <JoinDevicePairingPanel
          initialMode="direct"
          originIsStation
          accountBoundDeviceRequest={pairingRequest}
          onCancel={() => {
            setRequest(undefined);
            setPairingDismissed(true);
          }}
          onPaired={(result) => {
            const expected = result.requiredAccountBinding;
            const actual = result.device.principalBinding;
            if (
              !expected ||
              !actual ||
              !('kind' in actual) ||
              actual.kind !== 'account' ||
              actual.issuer !== expected.issuer ||
              actual.subject !== expected.subject
            )
              throw new Error(
                'Station did not issue the requested account-bound Device.',
              );
            setRequest(undefined);
            setPairingDismissed(true);
            setNotice(undefined);
            void projects.refetch();
          }}
        />
      </div>
    );

  if (projects.isPending || accountRequired)
    return <SkeletonList count={2} label="Checking browser access" />;

  if (approvalRequired || projects.error) {
    return (
      <section className="account-entry__guest-access">
        <p>
          Ask the Station owner to approve this browser to open your shared
          work.
        </p>
        {projects.error instanceof GuestAccountUnavailable ? (
          <p role="alert">Station could not verify the current account.</p>
        ) : !approvalRequired ? (
          <p role="alert">Shared Projects are unavailable.</p>
        ) : null}
        {approvalRequired ? (
          <Button
            variant="primary"
            onClick={() => {
              setNotice(undefined);
              setRequest({ clientInstanceId: randomCorrelationId() });
            }}
          >
            Request access for this browser
          </Button>
        ) : (
          <Button onClick={() => void projects.refetch()}>Retry</Button>
        )}
      </section>
    );
  }

  const focusedTask = Boolean(selected && work?.shareId);
  const backToProjects = () => {
    openWork();
    if (selected)
      requestAnimationFrame(() =>
        projectRows.current.get(selected.id)?.querySelector('button')?.focus(),
      );
  };
  return (
    <section
      className={
        focusedTask
          ? 'account-entry__guest-home account-entry__guest-home--task'
          : 'account-entry__guest-home'
      }
      aria-label={selected?.name}
      aria-labelledby={selected ? undefined : 'shared-projects-title'}
    >
      {!focusedTask && selected && (
        <div className="account-entry__guest-heading">
          <Button variant="ghost" tone="link" onClick={backToProjects}>
            <ArrowLeftGlyph /> All shared Projects
          </Button>
          <IconButton
            aria-label="Refresh Project"
            onClick={() => {
              void projects.refetch();
              void detail.refetch();
              void client.invalidateQueries({
                queryKey: [
                  'guest-shared-tasks',
                  apiBase,
                  principalId,
                  selected.id,
                  selected.slug,
                ],
              });
            }}
          >
            <RefreshGlyph />
          </IconButton>
        </div>
      )}
      {!selected && (
        <>
          <div className="account-entry__guest-heading">
            <div>
              <h2
                id="shared-projects-title"
                className={framed ? 'sr-only' : undefined}
              >
                Available Projects
              </h2>
            </div>
            <IconButton
              aria-label="Refresh"
              onClick={() => {
                openWork();
                void projects.refetch();
              }}
            >
              <RefreshGlyph />
            </IconButton>
          </div>
          {notice && <p role="alert">{notice}</p>}
          {work && !selected && (
            <p role="status">This Project is unavailable to this account.</p>
          )}
          {projects.data.length === 0 ? (
            <Empty
              variant="compact"
              label="Projects are not currently shared with this account."
            />
          ) : (
            <ul className="account-entry__project-list">
              {projects.data
                .filter((project) => project.slug !== hiddenProject)
                .map((project) => (
                  <li
                    key={project.id}
                    ref={(element) => {
                      if (element) projectRows.current.set(project.id, element);
                      else projectRows.current.delete(project.id);
                    }}
                  >
                    <PageRow
                      title={project.name}
                      description={project.description}
                      onSelect={() => openWork({ projectId: project.id })}
                    />
                  </li>
                ))}
            </ul>
          )}
        </>
      )}
      {detail.isError && !accountRequired && !approvalRequired && (
        <section className="account-entry__project-detail" role="alert">
          <p>Project details are unavailable.</p>
          <Button onClick={backToProjects}>Close</Button>
        </section>
      )}
      {selected && !detail.isError && (
        <section
          className="account-entry__project-detail account-entry__project-detail--open"
          aria-label={`${selected.name} details`}
        >
          {!focusedTask && !framed && <h3>{selected.name}</h3>}
          <LazyBoundary
            key={`${principalId}:${selected.id}:${selected.slug}`}
            load={loadSharedTasks}
            componentProps={{
              apiBase,
              principalId,
              initialShareId: work?.shareId,
              onSelectShare: (shareId?: string) =>
                openWork({ projectId: selected.id, shareId }),
              project: {
                name: selected.name,
                id: selected.id,
                slug: selected.slug,
              },
              onScopeLost: () => {
                openWork();
                setNotice(
                  'Task access changed. Ask the sender for a new link.',
                );
                void projects.refetch();
              },
            }}
            pending={<SkeletonList count={1} label="Opening shared Tasks" />}
          />
          {!focusedTask && detail.isPending && (
            <SkeletonList count={1} label="Reading Project details" />
          )}
          {!focusedTask && detail.isSuccess && (
            <>
              <ToolLibraryClientContext.Provider
                value={{
                  apiBase,
                  principalId,
                  options: { authentication: 'omit' },
                }}
              >
                <details>
                  <summary>My access</summary>
                  <MyAccessPanel />
                </details>
              </ToolLibraryClientContext.Provider>
              {detail.data.description && <p>{detail.data.description}</p>}

              {/* An admin still needs an independent read and Device grant.
                  Other members don't need to discover that by failing a request. */}
              {detail.data.actions.includes('manage-members') && (
                <LazyBoundary
                  key={`access:${principalId}:${detail.data.id}:${detail.data.slug}`}
                  load={loadProjectAccess}
                  componentProps={{
                    apiBase,
                    principalId,
                    project: {
                      id: detail.data.id,
                      slug: detail.data.slug,
                    },
                    onAccountRequired: () => {
                      void client.resetQueries({
                        queryKey: ['account', apiBase, 'session'],
                      });
                    },
                    onAccessLost: () => {
                      openWork();
                      setNotice(
                        'Shared Project access changed. Projects refreshed.',
                      );
                      void projects.refetch();
                    },
                  }}
                  pending={
                    <SkeletonList
                      count={1}
                      label="Checking Project administration"
                    />
                  }
                />
              )}
            </>
          )}
        </section>
      )}
    </section>
  );
}
