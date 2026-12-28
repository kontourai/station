type RowMenuModule = typeof import('./RowMenuCommands');

let loaded: RowMenuModule | undefined;
let pending: Promise<RowMenuModule> | undefined;

export function loadedMenus() {
  return loaded;
}

export function loadMenus() {
  pending ??= import('./RowMenuCommands').then(
    (module) => {
      loaded = module;
      return module;
    },
    (error: unknown) => {
      pending = undefined;
      throw error;
    },
  );
  return pending;
}

/** A hover is speculative. Only an actual open reports a load failure. */
export function warmMenus() {
  if (!pending) void loadMenus().catch(() => {});
}
