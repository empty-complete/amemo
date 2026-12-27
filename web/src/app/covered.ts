/** Whether a window lies over the page: the keys of the page wait until it is gone. One that leaves does not count. */
export const covered = () => !!document.querySelector(".modal-overlay:not([inert]), .signin[aria-modal]");
