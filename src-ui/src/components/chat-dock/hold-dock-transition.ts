/**
 * Lets the dock take a new height at once rather than through its height
 * transition (`.chat-dock` in index.css animates every height change). The
 * transition is held off for the frame that commits the new height, then
 * returned to whatever the dock had. For height changes that are a handover,
 * not a person's resize: the Coding layout's Chat position, and a shell that
 * starts holding Chat in the commit it takes Chat's height.
 */
const dockTransitions = new WeakMap<
  HTMLElement,
  { duration: string; frame: number }
>();

export function holdDockTransition(dock: HTMLElement) {
  const pending = dockTransitions.get(dock);
  if (pending) cancelAnimationFrame(pending.frame);
  const duration =
    pending?.duration ?? dock.style.getPropertyValue('--dock-transition');
  dock.style.setProperty('--dock-transition', '0s');
  const frame = requestAnimationFrame(() => {
    // Commit the new height while transitions are disabled, then return
    // manual dock changes to their normal animation.
    void dock.offsetHeight;
    if (duration) dock.style.setProperty('--dock-transition', duration);
    else dock.style.removeProperty('--dock-transition');
    dockTransitions.delete(dock);
  });
  dockTransitions.set(dock, { duration, frame });
}
