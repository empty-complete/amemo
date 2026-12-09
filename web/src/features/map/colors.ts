import { type RefObject, useEffect, useState } from "react";

export interface MapColors {
  bg: string;
  bg2: string;
  ink: string;
  muted: string;
  focus: string;
  font: string;
  fam: Record<"source" | "work" | "object", string>;
}

/** Цвета карты из токенов CSS — в JS ни одного литерала цвета. */
export function mapColors(el: Element): MapColors {
  const cs = getComputedStyle(el);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return {
    bg: v("--map-bg"),
    bg2: v("--map-bg-2"),
    ink: v("--map-ink"),
    muted: v("--map-muted"),
    focus: v("--focus"),
    font: v("--font") || "system-ui",
    fam: { source: v("--fam-source"), work: v("--fam-work"), object: v("--fam-object") },
  };
}

/** three-forcegraph's color parser accepts sRGB but cannot read our CSS OKLCH tokens. */
export function mapMaterialColors(colors: MapColors) {
  const swatch = document.createElement("canvas");
  swatch.width = swatch.height = 1;
  const ctx = swatch.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Cannot resolve memory map colors without a 2D canvas");
  const rgba = (css: string, opacity = 1) => {
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return `rgba(${r}, ${g}, ${b}, ${opacity})`;
  };
  return {
    link: rgba(colors.muted, 0.55),
    dimLink: rgba(colors.muted, 0.1),
    selectedLink: rgba(colors.ink, 0.75),
    groupLink: rgba(colors.focus, 0.9),
    groupNode: rgba(colors.focus),
    dimNode: rgba(colors.muted),
    fam: {
      source: rgba(colors.fam.source),
      work: rgba(colors.fam.work),
      object: rgba(colors.fam.object),
    },
  };
}

/** Перечитывает цвета при смене темы: атрибут data-theme у <html> и системная схема. */
export function useMapColors(ref: RefObject<Element | null>) {
  const [colors, setColors] = useState<MapColors | null>(null);
  useEffect(() => {
    const read = () => ref.current && setColors(mapColors(ref.current));
    read();
    const mo = new MutationObserver(read);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    mq?.addEventListener?.("change", read);
    return () => {
      mo.disconnect();
      mq?.removeEventListener?.("change", read);
    };
  }, [ref]);
  return colors;
}

export function useReducedMotion() {
  const q = "(prefers-reduced-motion: reduce)";
  const [r, setR] = useState(() => !!window.matchMedia?.(q).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(q);
    const on = () => setR(!!mq?.matches);
    mq?.addEventListener?.("change", on);
    return () => mq?.removeEventListener?.("change", on);
  }, []);
  return r;
}
