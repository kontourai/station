import '../components/ImageInspector.css';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { PreviewItem } from '../components/ImagePreviewContent';
import { LazyBoundary, LazyBoundaryError } from '../components/LazyBoundary';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../components/ResponsiveDialogSurface';
import { SkeletonBlock } from '../components/state';
import { retryableUiChunk } from '../lib/retryableUiChunk';

const loadPreviewSurface = retryableUiChunk(
  'PreviewSurface',
  () => import('../components/PreviewSurface'),
);

interface PreviewContextType {
  openPreview: (item: PreviewItem, items?: PreviewItem[]) => void;
  closePreview: () => void;
}

const PreviewContext = createContext<PreviewContextType | undefined>(undefined);

export function PreviewProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<PreviewItem | null>(null);
  const [items, setItems] = useState<PreviewItem[]>([]);

  useEffect(() => {
    const preload = () => void loadPreviewSurface().catch(() => {});
    if (typeof globalThis.requestIdleCallback === 'function') {
      const handle = globalThis.requestIdleCallback(preload, {
        timeout: 2_000,
      });
      return () => globalThis.cancelIdleCallback?.(handle);
    }
    const timer = setTimeout(preload, 0);
    return () => clearTimeout(timer);
  }, []);

  const openPreview = useCallback(
    (item: PreviewItem, allItems?: PreviewItem[]) => {
      setCurrent(item);
      setItems(allItems || [item]);
    },
    [],
  );

  const closePreview = useCallback(() => {
    setCurrent(null);
    setItems([]);
  }, []);

  // archive#3796: one memoised value per provider — a fresh object literal
  // here republishes the context to every consumer on any render of this
  // provider, whatever the render was actually about.
  const value = useMemo(
    () => ({ openPreview, closePreview }),
    [openPreview, closePreview],
  );

  const isImage = current?.mediaType.startsWith('image/');
  const previewHeader = (
    <ResponsiveDialogHeader
      title={current?.name || (isImage ? 'Image preview' : 'File preview')}
      closeLabel="Close preview"
      onClose={closePreview}
    />
  );

  return (
    <PreviewContext.Provider value={value}>
      {children}
      {current && (
        <ResponsiveDialogSurface
          onClose={closePreview}
          ariaLabel="Preview"
          layer="dialog"
          overlayClassName={
            isImage
              ? 'image-preview-overlay image-preview-overlay--gallery'
              : 'image-preview-overlay'
          }
          panelClassName={
            isImage
              ? 'image-preview-panel image-preview-panel--gallery'
              : 'image-preview-panel'
          }
          sheetGesture={!isImage}
        >
          <LazyBoundary
            load={loadPreviewSurface}
            componentProps={{
              current,
              items,
              onSelect: setCurrent,
              onClose: closePreview,
            }}
            pending={
              <>
                {previewHeader}
                <SkeletonBlock count={1} label="Loading preview" />
              </>
            }
            unavailable={(onRetry) => (
              <>
                {previewHeader}
                <LazyBoundaryError
                  onRetry={onRetry}
                  surface={{ id: 'preview', label: 'this preview' }}
                />
              </>
            )}
          />
        </ResponsiveDialogSurface>
      )}
    </PreviewContext.Provider>
  );
}

/**
 * The previewer when one is mounted, else `undefined` — for renderers (such as
 * markdown) that also appear outside the chat shell and must degrade to plain
 * content there rather than throw.
 */
export function useOptionalPreview() {
  return useContext(PreviewContext);
}

export function usePreview() {
  const ctx = useContext(PreviewContext);
  if (!ctx) throw new Error('usePreview must be used within PreviewProvider');
  return ctx;
}
