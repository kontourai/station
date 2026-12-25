import '../components/image-preview-frame.css';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
} from 'react';
import type { PreviewItem } from '../components/ImagePreviewContent';
import { LazyBoundary } from '../components/LazyBoundary';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../components/ResponsiveDialogSurface';
import { SkeletonBlock } from '../components/state';

const loadImagePreviewContent = () =>
  import('../components/ImagePreviewContent');
const loadFilePreviewContent = () => import('../components/FilePreviewContent');

interface PreviewContextType {
  openPreview: (item: PreviewItem, items?: PreviewItem[]) => void;
  closePreview: () => void;
}

function isImage(item: PreviewItem): boolean {
  return item.mediaType.startsWith('image/');
}

const PreviewContext = createContext<PreviewContextType | undefined>(undefined);

export function PreviewProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<PreviewItem | null>(null);
  const [items, setItems] = useState<PreviewItem[]>([]);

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

  return (
    <PreviewContext.Provider value={value}>
      {children}
      {current && (
        <ResponsiveDialogSurface
          onClose={closePreview}
          ariaLabel="Preview"
          layer="dialog"
          overlayClassName={
            isImage(current)
              ? 'image-preview-overlay image-preview-overlay--gallery'
              : 'image-preview-overlay'
          }
          panelClassName={
            isImage(current)
              ? 'image-preview-panel image-preview-panel--gallery'
              : 'image-preview-panel'
          }
          sheetGesture={!isImage(current)}
        >
          {isImage(current) ? (
            <LazyBoundary
              load={loadImagePreviewContent}
              componentProps={{
                current,
                items,
                onSelect: setCurrent,
                onClose: closePreview,
              }}
              pending={
                <>
                  <ResponsiveDialogHeader
                    title={current.name || 'Image preview'}
                    closeLabel="Close preview"
                    onClose={closePreview}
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
                onClose={closePreview}
              />
              <LazyBoundary
                load={loadFilePreviewContent}
                componentProps={{ current }}
                pending={
                  <SkeletonBlock count={1} label="Loading file preview" />
                }
              />
            </>
          )}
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
