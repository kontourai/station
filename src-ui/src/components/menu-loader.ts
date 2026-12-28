type InboxMenuModule = typeof import('./chat-dock/InboxContextMenu');

let loaded: InboxMenuModule | undefined;
let pending: Promise<InboxMenuModule> | undefined;

export function loadedMenus() {
  return loaded;
}

export function loadMenus() {
  pending ??= import('./chat-dock/InboxContextMenu').then(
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
