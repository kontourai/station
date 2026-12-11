import type { McpAppPreviewReference } from '@kontourai/station-contracts/board';
import type { HtmlReplyReference } from '@kontourai/station-contracts/html-reply';
import {
  parseWorkspacePaneDescriptor,
  parseWorkspacePaneInstance,
  WORKSPACE_PANE_CONTRACT_VERSION,
  type WorkspacePaneInstance,
} from '@kontourai/station-contracts/workspace-pane';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';

export const VISUAL_REPLY_PANE_ID =
  /^(?:visual-reply|mcp-app-preview):[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const VISUAL_REPLY_PANE_RENDERER = 'workspace-visual-reply';

const descriptor = parseWorkspacePaneDescriptor({
  version: WORKSPACE_PANE_CONTRACT_VERSION,
  id: 'pane:builtin:workspace-visual-reply',
  name: 'Visual reply',
  rendererId: 'renderer:builtin:builtin-component:workspace-visual-reply',
  renderer: { kind: 'builtin-component', name: VISUAL_REPLY_PANE_RENDERER },
  placement: { supportedRegions: ['docked'] },
  modes: [{ id: 'default', contextRequirement: {} }],
  provenance: { origin: 'builtin' },
  lifecycle: { stage: 'preview' },
});
if (!descriptor) throw new Error('Invalid visual reply pane descriptor');
export const WORKSPACE_VISUAL_REPLY_PANE_DESCRIPTOR = descriptor;

type VisualReplyPlacement = { authorityKey: string } & (
  | { reference: HtmlReplyReference; mcpAppPreview?: never }
  | { reference?: never; mcpAppPreview: McpAppPreviewReference }
);

// Retain references only in this window. Restored tabs still have a close control.
const placements = new Map<string, VisualReplyPlacement>();

export function mcpAppPreviewPaneId(
  reference: McpAppPreviewReference,
  authorityKey: string,
): string {
  for (const [id, placement] of placements) {
    if (
      placement.authorityKey === authorityKey &&
      placement.mcpAppPreview?.sessionId === reference.sessionId &&
      placement.mcpAppPreview.eventId === reference.eventId
    )
      return id;
  }
  return `mcp-app-preview:${randomCorrelationId()}`;
}

export function visualReplyPaneInstance(
  id: string,
): WorkspacePaneInstance | null {
  if (!VISUAL_REPLY_PANE_ID.test(id)) return null;
  return parseWorkspacePaneInstance({
    version: WORKSPACE_PANE_CONTRACT_VERSION,
    descriptorId: WORKSPACE_VISUAL_REPLY_PANE_DESCRIPTOR.id,
    instanceId: id,
    stateKey: id,
  });
}

export function isVisualReplyPaneInstance(
  instance: WorkspacePaneInstance,
): boolean {
  return (
    instance.descriptorId === WORKSPACE_VISUAL_REPLY_PANE_DESCRIPTOR.id &&
    VISUAL_REPLY_PANE_ID.test(instance.instanceId) &&
    String(instance.instanceId) === String(instance.stateKey) &&
    instance.boundContext === undefined
  );
}

export function readVisualReplyPlacement(
  id: string,
): VisualReplyPlacement | undefined {
  return placements.get(id);
}

export function forgetVisualReplyPlacement(id: string): void {
  placements.delete(id);
}

export function rememberVisualReplyPlacement(
  id: string,
  placement: VisualReplyPlacement,
): void {
  placements.delete(id);
  placements.set(id, placement);
  if (placements.size > 32) {
    const oldest = placements.keys().next();
    if (!oldest.done) placements.delete(oldest.value);
  }
}
