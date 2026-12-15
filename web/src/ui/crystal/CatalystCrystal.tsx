// Кристалл Каталиста — публичный компонент. Интерфейс: `state` (без него — из данных приложения), `size` в px,
// `level` — громкость голоса или биение ответа 0…1. Выбирает вид: плоский значок (< 24 px), упрощённый объёмный,
// полный стеклянный (≥ 64 px, эффекты «все», WebGL2, холст свободен). Спецификация:
// docs/superpowers/specs/2026-12-14-amemo-catalyst-crystal-design.md.
import { type CSSProperties, lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { CrystalBoundary } from "./CrystalBoundary";
import { CrystalGlyph } from "./CrystalGlyph";
import {
  hasWebGL2,
  useCrystalGlassAllowed,
  useCrystalMotion,
  useCrystalStill,
  useWindowVisible,
} from "./effects";
import { floatPx, LOOKS, tierOf } from "./look";
import type { CrystalState } from "./state";
import { useCatalystCrystalState } from "./useCatalystCrystalState";
import "./crystal.css";

const CrystalGlass = lazy(() => import("./glass/CrystalGlass"));

export type CatalystCrystalProps = {
  /** Состояние; без него кристалл сам следит за Каталистом. */
  state?: CrystalState;
  /** Размер рамки в px: 16–20 строка состояния, 28–32 шапка и сообщения, 96–160 пустой чат. */
  size?: number;
  /** Громкость голоса («слушает») 0…1. */
  level?: number;
  /** Внутри подписанной кнопки (строка состояния): состояние говорит кнопка, у кристалла нет своей подсказки. */
  decorative?: boolean;
};

export function CatalystCrystal(props: CatalystCrystalProps) {
  return props.state ? <CrystalView {...props} state={props.state} /> : <CrystalLive {...props} />;
}

function CrystalLive(props: CatalystCrystalProps) {
  const live = useCatalystCrystalState();
  return <CrystalView {...props} state={live.state} level={props.level ?? live.level} />;
}

function CrystalView({
  state,
  size = 32,
  level = 0,
  decorative,
}: CatalystCrystalProps & { state: CrystalState }) {
  const { t } = useTranslation();
  const motion = useCrystalMotion();
  const visible = useWindowVisible();
  const still = useCrystalStill();
  const [failed, setFailed] = useState(false);
  const glassAllowed = useCrystalGlassAllowed();
  const look = LOOKS[state];
  const tier = tierOf(size);
  const label = t("crystal.label", { state: t(`crystal.state.${state}`) });
  // состояние словами: для чтения с экрана и в подсказке; внутри подписанной кнопки его говорит кнопка
  const a11y = decorative
    ? ({ "aria-hidden": true } as const)
    : ({ role: "img", "aria-label": label, title: label } as const);
  const glyph = <CrystalGlyph flat={tier === "flat"} />;
  const full = size >= 96 && motion === "all" && glassAllowed && visible && !failed && hasWebGL2();
  const style = {
    "--cr-size": `${size}px`,
    "--cr-glow": look.glow,
    "--cr-tilt": `${look.tilt}deg`,
    "--cr-sway": `${look.sway}deg`,
    "--cr-drop": look.drop,
    "--cr-float": floatPx(size) * look.float,
    // полоса света проходит грань за то же время, за какое полный вид поворачивается на одну грань
    "--cr-sweep": look.spin > 0 ? `${(1 / (look.spin * 6)).toFixed(2)}s` : "0s",
    "--cr-level": Math.max(0, Math.min(1, level)),
    "--cr-t": still ?? 0,
  } as CSSProperties;
  return (
    <span
      className="cr"
      {...a11y}
      data-state={state}
      data-tone={look.tone}
      data-tier={tier}
      data-motion={motion}
      data-spin={look.spin > 0 ? undefined : "0"}
      data-view={full ? "full" : "simple"}
      data-still={still != null ? "" : undefined}
      style={style}
    >
      <span className="cr__halo" />
      <span className="cr__float">
        <span className="cr__lean">
          {full ? (
            <CrystalBoundary fallback={glyph} onError={() => setFailed(true)}>
              <Suspense fallback={glyph}>
                <CrystalGlass
                  state={state}
                  size={size}
                  level={level}
                  still={still}
                  fallback={glyph}
                  onFail={() => setFailed(true)}
                />
              </Suspense>
            </CrystalBoundary>
          ) : (
            glyph
          )}
        </span>
      </span>
    </span>
  );
}
