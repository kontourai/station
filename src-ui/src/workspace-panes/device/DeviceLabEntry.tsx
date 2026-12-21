import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { TimeGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { graduatedOn } from '../../hooks/useGraduatedFeature';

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
  // Graduated on 2026-12-21; an older Station may list its preview off.
  if (!graduatedOn(previews.data, 'device-lab')) return null;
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
          pending={null}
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
