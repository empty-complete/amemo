import { inApp } from "./shell/WindowControls";

function onSelectedContent(target: Element, event: MouseEvent) {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(target)) return false;
  // Keyboard context menus act on the selection without a pointer position.
  if (event.button !== 2) return true;
  const { clientX: x, clientY: y } = event;
  return Array.from(range.getClientRects()).some(
    (rect) => rect.left <= x && x <= rect.right && rect.top <= y && y <= rect.bottom,
  );
}

function onContextMenu(event: MouseEvent) {
  const target = event.target;
  if (event.defaultPrevented || !(target instanceof Element)) return;
  if (target.closest("textarea, .cm-editor") || (target instanceof HTMLElement && target.isContentEditable))
    return;
  if (target instanceof HTMLInputElement && /^(text|search|email|url|tel|password|number)$/.test(target.type))
    return;

  if (!onSelectedContent(target, event)) event.preventDefault();
}

export function watchDesktopContextMenu() {
  if (!inApp) return;
  document.addEventListener("contextmenu", onContextMenu);
  return () => document.removeEventListener("contextmenu", onContextMenu);
}
