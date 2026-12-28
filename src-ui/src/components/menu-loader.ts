type Panels = typeof import('./MenuPanels');

let panels: Panels | undefined;
let pending: Promise<Panels> | undefined;

export function loadedMenus() {
  return panels;
}

export function loadMenus() {
  pending ??= import('./MenuPanels').then(
    (module) => {
      panels = module;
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
