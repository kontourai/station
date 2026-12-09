import type { ToolLibrarySource } from '@kontourai/station-contracts/tool-library';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import { Empty } from '../../components/state';
import type { ToolServerStatus } from '../integrations/toolServerStatus';

export function AgentToolPicker({
  sources,
  statusFor,
  onAdd,
  onClose,
}: {
  sources: readonly ToolLibrarySource[];
  statusFor: (source: ToolLibrarySource) => ToolServerStatus;
  onAdd: (source: ToolLibrarySource) => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title="Add tool server"
      closeLabel="Close tool servers"
      onClose={onClose}
      footer={<Button onClick={onClose}>Cancel</Button>}
    >
      {sources.length === 0 ? (
        <Empty variant="compact" label="No available tool servers" />
      ) : (
        <PageGroupList>
          {sources.map((source) => {
            const status = statusFor(source);
            return (
              <PageRow
                key={source.id}
                title={source.name}
                status={
                  <StatusChip tone={status.tone}>{status.label}</StatusChip>
                }
                onSelect={() => onAdd(source)}
              />
            );
          })}
        </PageGroupList>
      )}
    </Dialog>
  );
}
