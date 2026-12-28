import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { settingsWindow } from "../features/settings/store";
import { placeStore } from "../features/write/place";
import { findWindow } from "./shell/find";
import { collapseAll, treePick } from "./shell/folderTree";

function inField(el: Element | null) {
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || (el as HTMLElement).isContentEditable);
}

export function primaryModifier(e: KeyboardEvent) {
  return e.metaKey !== e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** Клавиши оболочки: по event.code, работают в русской раскладке. */
export function useHotkeys(h: { focusSearch: () => void }) {
  const navigate = useNavigate();
  useEffect(() => {
    let g = false;
    let gTimer: ReturnType<typeof setTimeout> | undefined;
    function onCapture(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || !primaryModifier(e) || e.code !== "KeyN") return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) findWindow.close(placeStore.openCapture);
    }
    function onKey(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || e.repeat || e.defaultPrevented) return;
      const mod = e.metaKey || e.ctrlKey;
      if (primaryModifier(e) && e.code === "KeyK") {
        e.preventDefault();
        findWindow.key();
        return;
      }
      if (primaryModifier(e) && e.code === "Comma") {
        // настройки — окном поверх рабочей области, как в Obsidian
        e.preventDefault();
        settingsWindow.open();
        return;
      }
      if (inField(document.activeElement) || mod || e.altKey) return;
      if (e.code === "Slash") {
        e.preventDefault();
        h.focusSearch();
      } else if (e.code === "KeyN" && !e.shiftKey) {
        e.preventDefault();
        placeStore.openQuick(true);
      } else if (e.code === "KeyC" && e.shiftKey) {
        // Shift+C — свернуть все папки в панели
        e.preventDefault();
        collapseAll();
      } else if (e.code === "Escape") {
        treePick.clear();
      } else if (e.code === "KeyG") {
        g = true;
        clearTimeout(gTimer);
        gTimer = setTimeout(() => (g = false), 1200);
      } else if (g) {
        g = false;
        if (e.code === "KeyH") navigate({ to: "/" });
        if (e.code === "KeyR") navigate({ to: "/review" });
        if (e.code === "KeyC") navigate({ to: "/changes" });
      }
    }
    window.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onKey);
      clearTimeout(gTimer);
    };
  }, [h, navigate]);
}
