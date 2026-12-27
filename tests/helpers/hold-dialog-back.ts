/** Hold one cleanup request in the page. The browser still performs the
 * traversal and delivers popstate. Leaving it held models a refused Back. */
export function holdDialogBack() {
  const back = history.back.bind(history);
  const navigateBack = window.navigation?.back?.bind(window.navigation);
  let pending: (() => void) | undefined;
  const restore = () => {
    history.back = back;
    if (navigateBack) window.navigation.back = navigateBack;
  };
  history.back = () => {
    restore();
    pending = back;
  };
  if (navigateBack) {
    window.navigation.back = (options) => {
      restore();
      const result = new Promise<NavigationResult>((resolve) => {
        pending = () => resolve(navigateBack(options));
      });
      return {
        committed: result.then((step) => step.committed!),
        finished: result.then((step) => step.finished!),
      };
    };
  }
  return {
    pending: () => !!pending,
    release: () =>
      new Promise<void>((resolve, reject) => {
        if (!pending) return reject(new Error('No dialog Back was requested'));
        const settled = (event: PopStateEvent) => {
          if (
            !event.isTrusted ||
            history.state?.__stationDialog ||
            history.state?.__stationDialogClosed
          )
            return;
          window.removeEventListener('popstate', settled);
          resolve();
        };
        window.addEventListener('popstate', settled);
        pending();
      }),
  };
}
