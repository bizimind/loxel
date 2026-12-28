/**
 * Moving DOM focus on the user's behalf (keyboard navigation, a panel asked to take focus). DOM
 * focus is the one source of truth for where the user is; these only ever call `element.focus()`
 * and report whether focus actually got there.
 */

const TABBABLE =
  'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Focus `element` and show it as focused. Chromium doesn't count keystrokes with Ctrl, Alt or Meta
 * as keyboard use, so focus moved from a shortcut after any mouse use would get no focus ring (and
 * no `:focus-visible`) unless asked for. Returns whether focus is now on the element.
 */
export function focusVisibly(element: HTMLElement): boolean {
  element.focus({ focusVisible: true });
  return document.activeElement === element;
}

/**
 * Focus the element inside `container` marked `preferred` (an attribute), or its first tabbable
 * element outside what `skip` matches, or the container itself. Returns whether focus is now inside
 * the container.
 */
export function focusWithin(
  container: HTMLElement,
  { preferred, skip }: { preferred?: string; skip?: string } = {},
): boolean {
  const target =
    (preferred && container.querySelector<HTMLElement>(`[${preferred}]`)) ||
    [...container.querySelectorAll<HTMLElement>(TABBABLE)].find(
      (el) => !skip || el.closest(skip) === null,
    );
  if (target && focusVisibly(target)) return true;
  focusElementItself(container);
  return container.contains(document.activeElement);
}

/** Focus `element` itself, making it focusable from script if it isn't. */
function focusElementItself(element: HTMLElement): void {
  if (!element.hasAttribute("tabindex")) element.tabIndex = -1;
  focusVisibly(element);
}

/** Whether DOM focus is on `element` or inside it. */
export function holdsFocus(element: Element | null | undefined): boolean {
  const active = document.activeElement;
  return !!element && !!active && element.contains(active);
}
