import { useEffect, useState } from 'react';
import { useOptionalPreview } from '../../contexts/PreviewContext';

/** An image file's thumbnail; it opens the transcript's previewer. */
export default function StartFileThumbnail({ file }: { file: File }) {
  const [preview, setPreview] = useState<string>();
  const previewer = useOptionalPreview();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  if (!preview) return null;
  const image = (
    <img
      className="start-composer__file-thumbnail"
      src={preview}
      alt={previewer ? '' : file.name}
    />
  );
  if (!previewer) return image;
  return (
    <button
      type="button"
      className="start-composer__file-preview"
      aria-label={`Preview ${file.name}`}
      title={`Preview ${file.name}`}
      onClick={() =>
        previewer.openPreview({
          url: preview,
          mediaType: file.type,
          name: file.name,
        })
      }
    >
      {image}
    </button>
  );
}
