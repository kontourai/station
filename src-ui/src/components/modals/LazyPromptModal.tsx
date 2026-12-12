import { LazyBoundary } from '../LazyBoundary';
import { ConfirmModal } from './ConfirmModal';
import type { PromptModalProps } from './PromptModal';

const loadPrompt = () => import('./PromptModal');

export function LazyPromptModal(props: PromptModalProps) {
  return (
    <LazyBoundary
      load={loadPrompt}
      pending={null}
      shareAcrossMounts
      componentProps={props}
      unavailable={(retry) => (
        <ConfirmModal
          isOpen
          title={props.title}
          message="Couldn't load the prompt."
          eyebrow={
            props.paneHost?.requester && `From ${props.paneHost.requester}`
          }
          overlayClassName={props.paneHost ? undefined : 'modal-overlay'}
          returnFocusTarget={props.returnFocusTarget}
          confirmLabel="Retry"
          onConfirm={retry}
          onCancel={props.onCancel}
        />
      )}
    />
  );
}
