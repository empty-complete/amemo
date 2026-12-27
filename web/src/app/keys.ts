import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { settingsWindow } from "../features/settings/store";
import { placeStore } from "../features/write/place";
import { covered } from "./covered";
import { foldColumn } from "./shell/fold";
import { collapseAll, treePick } from "./shell/folderTree";
import { inApp } from "./shell/WindowControls";
import { zoom } from "./zoom";

function inField(el: Element | null) {
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || (el as HTMLElement).isContentEditable);
}

export function primaryModifier(e: KeyboardEvent) {
  return e.metaKey !== e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** G, затем буква — на страницу. */
const PAGES = { KeyH: "/", KeyN: "/news", KeyR: "/review", KeyC: "/changes" } as const;

/** Клавиши окна программы: в браузере они его собственные. Что на клавише — или ничего, если она не наша. */
function ofProgram(e: KeyboardEvent, find: () => void): (() => void) | undefined {
  if (e.code === "F10" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey)
    return () => {
      if (!covered()) document.querySelector<HTMLElement>(".bar__dots")?.click();
    };
  if (e.metaKey === e.ctrlKey || e.altKey) return undefined;
  // «+» стоит на клавише «=» с Shift и без него
  if (e.code === "Equal" || e.code === "NumpadAdd") return () => zoom.step(1);
  if (e.shiftKey) return undefined;
  if (e.code === "Minus" || e.code === "NumpadSubtract") return () => zoom.step(-1);
  if (e.code === "Digit0" || e.code === "Numpad0") return zoom.reset;
  return e.code === "KeyP" ? find : undefined;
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
      if (!e.repeat) placeStore.openCapture();
    }
    function onKey(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      const deed = inApp ? ofProgram(e, h.focusSearch) : undefined;
      if (deed) {
        // удержанная клавиша тоже не достаётся окну: у него на F10 своё меню, на Ctrl+P — печать
        e.preventDefault();
        if (!e.repeat) deed();
        return;
      }
      if (e.repeat) return;
      const mod = e.metaKey || e.ctrlKey;
      if (primaryModifier(e) && e.code === "KeyK") {
        e.preventDefault();
        h.focusSearch();
        return;
      }
      if (primaryModifier(e) && e.code === "Comma") {
        // настройки — окном поверх рабочей области, как в Obsidian
        e.preventDefault();
        settingsWindow.open();
        return;
      }
      if (inField(document.activeElement)) return;
      if (primaryModifier(e) && e.code === "KeyB") {
        // в тексте это жирный шрифт, над страницей окно — колонки не видно
        if (covered()) return;
        e.preventDefault();
        foldColumn();
        return;
      }
      if (mod || e.altKey) return;
      const page = g && !e.shiftKey ? PAGES[e.code as keyof typeof PAGES] : undefined;
      if (e.code !== "KeyG") g = false;
      if (page) {
        e.preventDefault();
        void navigate({ to: page });
      } else if (e.code === "Slash") {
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
