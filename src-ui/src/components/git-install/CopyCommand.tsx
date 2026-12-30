import { useState } from 'react';
import { copyToClipboard } from '../../lib/clipboard';
import { Button } from '../Button';

export function CopyCommand({ text }: { text: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <Button
      size="sm"
      onClick={() => void copyToClipboard(text).then(setCopied)}
    >
      {copied === null ? 'Copy' : copied ? 'Copied' : 'Select and copy it'}
    </Button>
  );
}
