import { useState } from 'react';
import { Button } from '../../components/Button';
import { inItsPlace, latePart } from '../../components/LazyBoundary';
import { PageHeaderScope } from '../../components/page-frame';
import { SkeletonList } from '../../components/state';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';

const Connections = latePart(
  () =>
    import('../IntegrationsView').then((module) => ({
      default: module.IntegrationsView,
    })),
  inItsPlace(
    'the connection',
    <SkeletonList count={3} label="Loading connection" />,
  ),
);

export function AgentToolConnection({
  id,
  onBack,
  onDirtyChange,
}: {
  id: string;
  onBack: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(id);
  const [dirty, setDirty] = useState(false);
  const { guard, DiscardModal } = useUnsavedGuard(dirty);
  return (
    <PageHeaderScope>
      <div className="agent-tool-picker__setup">
        <Button variant="ghost" onClick={() => guard(onBack)}>
          Back to tools
        </Button>
        <Connections
          selection={{
            selectedId,
            saved: (next) => {
              setDirty(false);
              onDirtyChange(false);
              setSelectedId(next);
            },
            select: (next) => guard(() => setSelectedId(next)),
            deselect: () => guard(onBack),
          }}
          onDirtyChange={(next) => {
            setDirty(next);
            onDirtyChange(next);
          }}
        />
        <DiscardModal />
      </div>
    </PageHeaderScope>
  );
}
