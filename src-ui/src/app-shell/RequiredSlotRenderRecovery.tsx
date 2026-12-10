import {
  Component,
  type ContextType,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react';
import {
  WorkspacePaneFailure,
  type WorkspacePaneFailureContext,
  type WorkspacePaneFailureDetail,
  workspacePaneFailureDetail,
} from '../workspace-panes/WorkspacePaneFailure';

const eventPath = Event.prototype.composedPath;
const apply = Reflect.apply;
const afterCommit = queueMicrotask;
let acceptingBuiltinBoundaries = true;
const builtinBoundaries = new WeakMap<object, 'Home' | 'Chat'>();
const findBuiltinBoundary = builtinBoundaries.get.bind(builtinBoundaries);

function createRecoveryControls() {
  const controls = new WeakMap<EventTarget, () => void>();
  const read = controls.get.bind(controls);
  const register = controls.set.bind(controls);
  const unregister = controls.delete.bind(controls);
  return {
    bind(action: () => void) {
      let previous: HTMLButtonElement | null = null;
      return (button: HTMLButtonElement | null) => {
        if (previous) unregister(previous);
        previous = button;
        if (button) register(button, action);
      };
    },
    onClick(event: MouseEvent) {
      if (!event.isTrusted) return;
      for (const target of apply(eventPath, event, [])) {
        const action = read(target);
        if (action) {
          action();
          return;
        }
      }
    },
  };
}

const KernelRecovery = createContext<{
  controls: ReturnType<typeof createRecoveryControls>;
  enterSafeMode: () => void;
} | null>(null);

export const RequiredSlotFailureContext = createContext<
  (() => WorkspacePaneFailureContext | undefined) | undefined
>(undefined);

export function RequiredSlotRecoveryKernel({
  children,
  enterSafeMode,
}: {
  children: ReactNode;
  enterSafeMode: () => void;
}) {
  const [controls] = useState(createRecoveryControls);
  useLayoutEffect(() => {
    // Listen before plugin admission. A descendant cannot hide Retry by
    // stopping propagation or spoof it by calling a renderer handler.
    acceptingBuiltinBoundaries = false;
    window.addEventListener('click', controls.onClick, true);
    return () => window.removeEventListener('click', controls.onClick, true);
  }, [controls]);
  return (
    <KernelRecovery.Provider value={{ controls, enterSafeMode }}>
      {children}
    </KernelRecovery.Provider>
  );
}

function RenderCommit({ onSuccess }: { onSuccess: () => void }) {
  useEffect(() => {
    // React can still catch a mount effect after the DOM has committed.
    let mounted = true;
    afterCommit(() => {
      if (mounted) onSuccess();
    });
    return () => {
      mounted = false;
    };
  }, [onSuccess]);
  return null;
}

class BuiltinRenderBoundary extends Component<
  {
    children: ReactNode;
    paneName: string;
    readFailureContext?: () => WorkspacePaneFailureContext | undefined;
    kernel: NonNullable<ContextType<typeof KernelRecovery>>;
  },
  {
    error: WorkspacePaneFailureDetail | null;
    context?: WorkspacePaneFailureContext;
  }
> {
  state: {
    error: WorkspacePaneFailureDetail | null;
    context?: WorkspacePaneFailureContext;
  } = { error: null };

  #failed = false;
  #retries = 0;

  static getDerivedStateFromError(error: unknown) {
    return { error: workspacePaneFailureDetail(error) };
  }

  componentDidCatch() {
    if (!this.state.error || this.#failed) return;
    this.#failed = true;
    if (this.#retries === 2) {
      this.props.kernel.enterSafeMode();
      return;
    }
    this.setState({ context: this.props.readFailureContext?.() });
  }

  #recover() {
    this.#failed = false;
    this.setState({ error: null, context: undefined });
  }

  #actions = {
    retry: this.props.kernel.controls.bind(() => {
      if (!this.#failed) return;
      this.#retries += 1;
      this.#recover();
    }),
    back: this.props.kernel.controls.bind(() => {
      this.state.context?.back?.onBack();
      this.#retries = 0;
      this.#recover();
    }),
    dismiss: this.props.kernel.controls.bind(() =>
      this.state.context?.dismiss?.onDismiss(),
    ),
  };

  #renderSucceeded = () => {
    if (!this.#failed) this.#retries = 0;
  };

  render() {
    const { error, context } = this.state;
    if (error) {
      return (
        <WorkspacePaneFailure
          paneName={this.props.paneName}
          detail={error}
          context={{ ...context, preferRetry: true }}
          trustedActions={this.#actions}
        />
      );
    }
    return (
      <>
        {this.props.children}
        <RenderCommit onSuccess={this.#renderSucceeded} />
      </>
    );
  }
}

export function registerBuiltinRecovery(paneName: 'Home' | 'Chat'): object {
  if (!acceptingBuiltinBoundaries)
    throw new Error(
      'Required surfaces register recovery before plugin admission.',
    );
  const registration = {};
  builtinBoundaries.set(registration, paneName);
  return registration;
}

export function RequiredSlotRenderBoundary({
  registration,
  children,
}: {
  registration: object;
  children: ReactNode;
}) {
  const kernel = useContext(KernelRecovery);
  const readFailureContext = useContext(RequiredSlotFailureContext);
  const paneName = findBuiltinBoundary(registration);
  if (!kernel || !paneName) return children;
  return (
    <BuiltinRenderBoundary
      paneName={paneName}
      readFailureContext={readFailureContext}
      kernel={kernel}
    >
      {children}
    </BuiltinRenderBoundary>
  );
}
