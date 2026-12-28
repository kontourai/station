import { type RefObject, useLayoutEffect } from 'react';

/**
 * Where the model has no room beside its Agent's name, it wraps onto a line
 * the label clips, but the label stays as wide as the room there was. It then
 * takes the Agent's width, so the caret stands right behind the name.
 */
export function useAgentAlone(
  label: RefObject<HTMLElement | null>,
  /** Both names; absent when the label does not lead with the Agent's. */
  names: string | undefined,
): void {
  useLayoutEffect(() => {
    const line = label.current;
    const [agent, model] = line?.children ?? [];
    const slot = line?.closest('.composer-choices');
    if (
      !names ||
      !line ||
      !slot ||
      !(agent instanceof HTMLElement) ||
      !(model instanceof HTMLElement)
    )
      return;
    const start = slot.matches('.start-composer__run > .start-composer__chips');
    const measure = () => {
      // Measure the slot, not the label whose own width changes as it stacks.
      if (start) {
        const rem = Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        );
        line.toggleAttribute('data-stacked', slot.clientWidth < 14 * rem);
      }
      line.style.maxWidth = '';
      // A second line inside the button still needs the model’s full width.
      if (
        model.offsetTop > agent.offsetTop &&
        line.scrollHeight > line.clientHeight
      )
        line.style.maxWidth = `${Math.ceil(agent.getBoundingClientRect().width)}px`;
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    // The room for the control, and the size of its text.
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    observer.observe(agent);
    return () => {
      observer.disconnect();
      line.removeAttribute('data-stacked');
      line.style.maxWidth = '';
    };
  }, [label, names]);
}
