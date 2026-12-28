import {
  type ConversationPullRequestLinkObservation,
  linkedPullRequestChecks,
  linkedPullRequestDescription,
  linkedPullRequestVisualState,
  pullRequestListWording,
  pullRequestWording,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import { useEffect, useState } from 'react';
import { useProjects } from '../../contexts/ProjectsContext';
import { useRegionModelOptional } from '../../contexts/RegionModelContext';
import { toastStore } from '../../contexts/ToastContext';
import { useOpenPullRequestInRegion } from '../../contexts/useOpenInRegion';
import { useLinkedPullRequestsPreview } from '../../hooks/useLinkedPullRequestsPreview';
import { AnchoredMenuActions } from '../AnchoredMenuActions';
import { LinkedPullRequestMark } from '../pull-requests/LinkedPullRequestMark';

const checks = {
  passing: 'Passing',
  failing: 'Failing',
  pending: 'Pending',
  'awaiting-approval': 'Checks need approval',
};

export function InboxLinkedPullRequest({
  links,
  projectSlug,
  forceVisual = false,
}: {
  links: ConversationPullRequestLinkObservation[];
  projectSlug?: string;
  forceVisual?: boolean;
}) {
  const { projects } = useProjects();
  const projectId = projects.find(
    (project) => project.slug === projectSlug,
  )?.id;
  const openPullRequest = useOpenPullRequestInRegion();
  const model = useRegionModelOptional();
  const preview = useLinkedPullRequestsPreview();
  const visual = forceVisual || preview;
  const [opened, setOpened] = useState<{
    surfaceId: string;
    returnFocus: HTMLButtonElement;
  }>();

  useEffect(() => {
    if (!opened || !model) return;
    const visible = Object.values(model.regions).some(
      (region) => region.visible && region.panes.includes(opened.surfaceId),
    );
    if (!visible) {
      opened.returnFocus.focus({ preventScroll: true });
      setOpened(undefined);
    }
  }, [model, opened]);

  function open(
    link: ConversationPullRequestLinkObservation,
    button: HTMLButtonElement,
  ) {
    const result = openPullRequest?.(
      {
        host: link.host,
        owner: link.repository.owner,
        repository: link.repository.name,
        ref: link.ref,
      },
      projectId ?? null,
    );
    if (!result?.ok) {
      toastStore.show(
        `This ${pullRequestWording(link).noun} can’t be opened here.`,
        { tone: 'warning' },
      );
      return;
    }
    setOpened({
      surfaceId: result.surfaceId,
      returnFocus:
        button
          .closest('.inbox-row')
          ?.querySelector<HTMLButtonElement>('.inbox-row__open') ?? button,
    });
  }

  const primary = links[0];
  if (!primary) return null;
  const currentChecks = linkedPullRequestChecks(primary);
  const visualState = linkedPullRequestVisualState(primary);
  const state = currentChecks
    ? checks[currentChecks]
    : visualState === 'merged'
      ? 'Merged'
      : visualState === 'closed'
        ? 'Closed'
        : visualState === 'draft'
          ? 'Draft'
          : undefined;
  const wording = pullRequestWording(primary);
  const list = pullRequestListWording(links);
  const content =
    links.length > 1
      ? `${links.length} ${list.abbreviation}`
      : [wording.reference, state].filter(Boolean).join(' · ');
  // Linked pull requests preview: a state glyph and the number, `+N` for
  // more; the words move to the tooltip and the accessible name.
  const description = linkedPullRequestDescription(primary);
  const triggerContent = visual ? (
    <LinkedPullRequestMark link={primary} extra={links.length - 1} />
  ) : (
    content
  );
  return (
    <span
      className="inbox-row__pull-request"
      data-checks={currentChecks}
      data-visual={visual ? '' : undefined}
    >
      {links.length === 1 ? (
        <button
          className="inbox-row__chip"
          type="button"
          title={visual ? description : undefined}
          aria-label={`Open ${wording.noun} ${visual ? description : content}`}
          onClick={(event) => open(primary, event.currentTarget)}
        >
          {triggerContent}
        </button>
      ) : (
        <AnchoredMenuActions
          label={
            visual
              ? `Open one of ${links.length} linked ${list.plural}, first ${description}`
              : `Open one of ${links.length} linked ${list.plural}`
          }
          triggerClassName="inbox-row__chip"
          triggerContent={triggerContent}
          items={links.map((link) => ({
            id: `${link.provider}:${link.host}/${link.repository.owner}/${link.repository.name}#${link.ref}`,
            label: visual
              ? linkedPullRequestDescription(link)
              : link.status.state === 'current'
                ? `${pullRequestWording(link).reference} ${link.status.title}`
                : `${link.repository.name} ${pullRequestWording(link).reference}`,
            onSelect: (button) => open(link, button),
          }))}
        />
      )}
    </span>
  );
}
