/** The window that lies over the page now, the upper one of several; one that leaves does not count. */
export const cover = () =>
  [...document.querySelectorAll(".modal-overlay:not([inert]), .signin[aria-modal]")].at(-1);
/** Whether one does: the keys of the page wait until it is gone. */
export const covered = () => !!cover();
