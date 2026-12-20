import { LazyBoundary } from './LazyBoundary';

const loadAutomationChatMarker = () =>
  import('./AutomationChatMarker').then(({ AutomationChatMarker }) => ({
    default: AutomationChatMarker,
  }));

export function LazyAutomationChatMarker(props: { held: boolean }) {
  return props.held ? (
    <LazyBoundary
      load={loadAutomationChatMarker}
      componentProps={props}
      pending={null}
    />
  ) : null;
}
