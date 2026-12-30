export type FilePreviewKind = 'pdf' | 'markdown' | 'json' | 'text' | 'none';

const plainType = (mediaType: string) =>
  mediaType.toLowerCase().split(';')[0].trim();

export function filePreviewKind(mediaType: string): FilePreviewKind {
  const type = plainType(mediaType);
  if (type === 'application/pdf') return 'pdf';
  if (type === 'text/markdown') return 'markdown';
  if (type === 'application/json') return 'json';
  if (type.startsWith('text/')) return 'text';
  return 'none';
}

/** What a person calls such a file, or `fallback` where there is no word. */
export function fileKindLabel(
  mediaType: string,
  fallback = plainType(mediaType),
): string {
  const type = plainType(mediaType);
  if (type === 'text/csv') return 'CSV';
  if (type.startsWith('image/')) return 'Image';
  switch (filePreviewKind(type)) {
    case 'pdf':
      return 'PDF';
    case 'markdown':
      return 'Markdown';
    case 'json':
      return 'JSON';
    case 'text':
      return 'Text';
    default:
      return fallback;
  }
}
