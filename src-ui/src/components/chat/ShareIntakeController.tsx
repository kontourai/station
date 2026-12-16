import { nativePlatformPromise } from '../../platform/native';
import { LazyBoundary } from '../LazyBoundary';

// The native host buffers shares until the receiver subscribes and drains them.
// Web text shares use a separate path and never need this chunk.
async function loadReceiver() {
  const adapter = await nativePlatformPromise;
  if (adapter.capability('image-share-intake').state !== 'enabled')
    return { default: () => null };
  const { SharedImageReceiver } = await import('./SharedImageReceiver');
  return { default: () => <SharedImageReceiver adapter={adapter} /> };
}

export function ShareIntakeController() {
  return (
    <LazyBoundary
      load={loadReceiver}
      componentProps={{}}
      pending={null}
      surface={{ id: 'image-share-intake', label: 'shared images' }}
    />
  );
}
