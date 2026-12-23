import { type ComponentProps, type ComponentType, createElement } from 'react';
import {
  type LazyBoundaryLoad,
  renewableLazy,
} from '../components/LazyBoundary';

type Module<T> = { default: T };

export type PreloadableLazy<T extends ComponentType<any>> = ComponentType<
  ComponentProps<T>
> & { preload: () => Promise<unknown> };

/**
 * `React.lazy` that a navigation can warm ahead of its first render.
 *
 * Warming the chunk alone is not enough: React's lazy only learns its module
 * through the promise its loader returns on first render, and a promise never
 * settles synchronously, so that render suspends even when the code is
 * already here. On a navigation that commits the route placeholder and React
 * then holds it for its fallback throttle (about 300 ms) before revealing the
 * page. Once `preload` has resolved, the loader instead returns a thenable
 * that settles synchronously, and the first render shows the page in the
 * same commit, as a return visit does.
 *
 * A failed preload is forgotten, so the first render imports again and the
 * route's boundary owns that failure and can ask again.
 */
export function preloadableLazy<T extends ComponentType<any>>(
  load: () => Promise<Module<T>>,
): PreloadableLazy<T> {
  let loaded: Module<T> | undefined;
  let pending: Promise<Module<T>> | undefined;
  const preload = () => {
    pending ??= load().then(
      (module) => (loaded = module),
      (error: unknown) => {
        pending = undefined;
        throw error;
      },
    );
    return pending;
  };
  const page = renewableLazy(preload as LazyBoundaryLoad, () => {
    const module = loaded;
    if (!module) return undefined;
    return {
      // biome-ignore lint/suspicious/noThenProperty: a thenable that settles synchronously is the point; see above.
      then: (resolve: (value: Module<T>) => void) => resolve(module),
    } as Promise<Module<T>>;
  });
  return Object.assign(
    (props: ComponentProps<T>) => createElement(page.current, props),
    { preload },
  );
}
