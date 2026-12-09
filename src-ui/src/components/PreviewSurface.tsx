import { retryableUiChunk } from '../lib/retryableUiChunk';
import type { PreviewItem } from './ImagePreviewContent';
import { LazyBoundary } from './LazyBoundary';
import { ResponsiveDialogHeader } from './ResponsiveDialogSurface';
import { SkeletonBlock } from './state';

const loadImagePreviewContent = retryableUiChunk(
  'ImagePreviewContent',
  () => import('./ImagePreviewContent'),
);
const loadFilePreviewContent = retryableUiChunk(
  'FilePreviewContent',
  () => import('./FilePreviewContent'),
);

export default function PreviewSurface({
  current,
  items,
  onSelect,
  onClose,
}: {
  current: PreviewItem;
  items: PreviewItem[];
  onSelect: (item: PreviewItem) => void;
  onClose: () => void;
}) {
  const isImage = current.mediaType.startsWith('image/');
  return isImage ? (
    <LazyBoundary
      load={loadImagePreviewContent}
      componentProps={{
        current,
        items,
        onSelect,
        onClose,
      }}
      pending={
        <>
          <ResponsiveDialogHeader
            title={current.name || 'Image preview'}
            closeLabel="Close preview"
            onClose={onClose}
          />
          <SkeletonBlock count={1} label="Loading image preview" />
        </>
      }
    />
  ) : (
    <>
      <ResponsiveDialogHeader
        title={current.name || 'File preview'}
        closeLabel="Close preview"
        onClose={onClose}
      />
      <LazyBoundary
        load={loadFilePreviewContent}
        componentProps={{ current }}
        pending={<SkeletonBlock count={1} label="Loading file preview" />}
      />
    </>
  );
}
