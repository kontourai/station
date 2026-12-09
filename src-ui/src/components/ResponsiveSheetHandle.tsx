import { useResponsiveSheetGesture } from './useResponsiveSheetGesture';

export default function ResponsiveSheetHandle(
  props: Parameters<typeof useResponsiveSheetGesture>[0],
) {
  const handle = useResponsiveSheetGesture(props);
  if (!handle.showHandle) return null;
  return (
    <div {...handle.handleProps}>
      <span className="responsive-sheet-handle__grip" />
    </div>
  );
}
