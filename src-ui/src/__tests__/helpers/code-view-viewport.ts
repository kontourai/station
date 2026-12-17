// jsdom has no layout. CodeView checks its root's box before mounting any
// items and reads clientHeight to decide which ones fit in the viewport.
export function installCodeViewViewport() {
  class ViewportObserver implements ResizeObserver {
    observe(target: Element, options?: ResizeObserverOptions) {
      // CodeView observes the root's border box and its content separately.
      if (options?.box !== 'border-box') return;
      const width = 1024;
      const height = 768;
      Object.defineProperties(target, {
        clientWidth: { configurable: true, value: width },
        clientHeight: { configurable: true, value: height },
        getBoundingClientRect: {
          configurable: true,
          value: () => new DOMRect(0, 0, width, height),
        },
      });
    }
    unobserve() {}
    disconnect() {}
  }

  const previous = Object.getOwnPropertyDescriptor(
    globalThis,
    'ResizeObserver',
  );
  globalThis.ResizeObserver = ViewportObserver;
  return () => {
    if (previous) Object.defineProperty(globalThis, 'ResizeObserver', previous);
    else Reflect.deleteProperty(globalThis, 'ResizeObserver');
  };
}
