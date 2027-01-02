import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { TimeGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';

const loadLab = () => import('./DeviceLab');
export function DeviceLabEntry({
  scope,
  projectSlug,
  refresh,
}: {
  scope: ApiRequestScope;
  projectSlug: string | null;
  refresh: () => void;
}) {
  const previews = useFeaturePreviewsQuery(scope.apiBase);
  const [open, setOpen] = useState(false);
  if (!previews.data?.some((p) => p.id === 'device-lab' && p.enabled))
    return null;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <TimeGlyph />
        Device lab
      </Button>
      {open && (
        <LazyBoundary
          key={JSON.stringify([scope.apiBase, scope.authorityKey, projectSlug])}
          load={loadLab}
          opens={{ title: 'Device lab', closeLabel: 'Close device lab' }}
          componentProps={{
            scope,
            projectSlug,
            onClose: () => {
              setOpen(false);
              refresh();
            },
          }}
        />
      )}
    </>
  );
}
