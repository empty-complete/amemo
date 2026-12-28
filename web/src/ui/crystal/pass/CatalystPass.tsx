// Обход на кристалле (спецификация кристалла, раздел «Обход: кристалл работает с записями»): пока Каталист работает
// над записями, к кристаллу по одной подлетают плашки с настоящими названиями, входят в него, свет вспыхивает, и
// плашка выходит с другой стороны со значком того, что с записью произошло. Под кристаллом — строка хода, по
// окончании — итог со ссылкой на проверку. «Спокойные» эффекты — без плашек; «выключены» — только строка.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type MaintenanceProgress, q } from "../../../api/queries";
import { useConnections } from "../../../features/chat/api";
import { Icon, type IconName } from "../../icons";
import { CatalystCrystal } from "../CatalystCrystal";
import { useCrystalMotion, useCrystalStill } from "../effects";
import type { CrystalState } from "../state";
import { type Chip, MAX_ON_SCREEN, MAX_QUEUE, newChips, type Outcome, truncate } from "./feed";
import "./pass.css";

/** Полёт одной плашки, мс; вход в кристалл — на 42 % пути. */
export const FLY_MS = 2600;
const ENTER_AT = 0.42;
/** Плашки выходят не чаще, чем раз в 700 мс: вспышка света — не чаще 1,5 раза в секунду. */
const GAP_MS = 700;

const ICON: Record<Outcome, IconName> = {
  read: "check",
  linked: "link",
  grouped: "stack",
  classified: "tag",
  split: "merge",
  accepted: "check",
  rejected: "cross",
  deferred: "clock",
  countered: "refresh",
};

type Flying = Chip & { id: number };

/** Плашки в полёте по снимкам хода: очередь, не больше трёх на экране, вспышка при входе каждой. */
function useFlight(p: MaintenanceProgress | undefined, live: boolean) {
  const seen = useRef(new Set<string>());
  const first = useRef(true);
  const queue = useRef<Chip[]>([]);
  const [flying, setFlying] = useState<Flying[]>([]);
  const [flash, setFlash] = useState(0);
  const counter = useRef(0);

  useEffect(() => {
    if (!p?.running) {
      first.current = true;
      queue.current = [];
      return;
    }
    const chips = newChips(seen.current, p, first.current);
    first.current = false;
    if (live) queue.current = [...queue.current, ...chips].slice(-MAX_QUEUE);
  }, [p, live]);

  useEffect(() => {
    if (!live) {
      setFlying([]);
      return;
    }
    const timers: number[] = [];
    const tick = window.setInterval(() => {
      setFlying((now) => {
        if (now.length >= MAX_ON_SCREEN || !queue.current.length) return now;
        const [next, ...rest] = queue.current;
        queue.current = rest;
        if (!next) return now;
        const chip = { ...next, id: ++counter.current };
        timers.push(window.setTimeout(() => setFlash((f) => f + 1), FLY_MS * ENTER_AT));
        timers.push(window.setTimeout(() => setFlying((l) => l.filter((c) => c.id !== chip.id)), FLY_MS));
        return [...now, chip];
      });
    }, GAP_MS);
    return () => {
      clearInterval(tick);
      for (const t of timers) clearTimeout(t);
    };
  }, [live]);
  return { flying, flash };
}

/** Строка хода: что делает и сколько сделано. */
function progressLine(p: MaintenanceProgress, t: TFunction) {
  if (p.phase === "reviewing") return t("crystal.pass.reviewing", { count: p.proposed?.verdicts ?? 0 });
  if (p.phase === "verifying")
    return p.total
      ? t("crystal.pass.verifying_count", { seen: p.seen, total: p.total })
      : t("crystal.pass.verifying");
  if (p.total != null && p.total > 0) return t("crystal.pass.reading", { seen: p.seen, total: p.total });
  return t("crystal.pass.starting");
}

function resultLine(p: MaintenanceProgress, t: TFunction) {
  const links = p.last?.proposed?.links ?? 0;
  const groups = p.last?.proposed?.groups ?? 0;
  if (p.last?.result && !["done", "partial"].includes(p.last.result)) return t("crystal.pass.result_failed");
  if (!links && !groups) return t("crystal.pass.result_none");
  const parts = [
    links ? t("crystal.pass.links", { count: links }) : null,
    groups ? t("crystal.pass.groups", { count: groups }) : null,
  ].filter(Boolean);
  return t("crystal.pass.result", { what: parts.join(t("crystal.pass.and")) });
}

/** Кристалл с потоком записей обхода; ничего не показывает, пока обхода нет и итога этого сеанса нет. */
export function CatalystPass({
  size = 96,
  data,
  line = true,
}: {
  size?: number;
  data?: MaintenanceProgress;
  /** false — без своей строки хода (в панели строку показывает PassStatus); после обхода сцена уходит. */
  line?: boolean;
}) {
  const { t } = useTranslation();
  const { owner } = useConnections();
  const query = useQuery({ ...q.maintenanceProgress(), enabled: owner && !data });
  const p = data ?? query.data;
  const motion = useCrystalMotion();
  const [watched, setWatched] = useState(false);
  const [doneAt, setDoneAt] = useState<number | null>(null);
  const running = !!p?.running;
  const was = useRef(running);
  useEffect(() => {
    if (running) setWatched(true);
    if (was.current && !running) setDoneAt(Date.now());
    was.current = running;
  }, [running]);
  const [, setNow] = useState(0);
  useEffect(() => {
    if (doneAt == null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), 1300);
    return () => clearTimeout(timer);
  }, [doneAt]);
  const still = useCrystalStill();
  const live = useFlight(p, motion === "all" && still == null);
  // неподвижный кадр (снимки): три последние плашки снимка на точках пути 20, 50 и 80 %, кивок на подъёме
  const frozen: (Flying & { delay?: number })[] =
    still != null && motion === "all"
      ? newChips(new Set(), p, false)
          .slice(-MAX_ON_SCREEN)
          .map((c, i, all) => ({ ...c, id: i, delay: -FLY_MS * (0.8 - 0.3 * (all.length - 1 - i)) }))
      : [];
  const flying = still != null ? frozen : live.flying;
  const flash = still != null ? 1 : live.flash;
  if (!p || (!running && !watched && still == null)) return null;
  // без своей строки после обхода остаётся только вспышка «готово»
  if (!line && !running && (doneAt == null || Date.now() - doneAt >= 1200)) return null;
  const state: CrystalState = running
    ? "thinking"
    : doneAt != null && Date.now() - doneAt < 1200
      ? "done"
      : "idle";
  return (
    <section
      className="crpass"
      aria-label={t("crystal.pass.title")}
      data-motion={motion}
      data-still={still != null || undefined}
    >
      {motion !== "off" && (
        <div className="crpass__stage" style={{ "--crpass-size": `${size}px` } as React.CSSProperties}>
          {/* запись вошла в кристалл: он моргает и чуть кивает; два имени анимации по очереди — чтобы каждая
              новая запись начинала её заново, не пересоздавая кристалл */}
          <span
            className="crpass__nod"
            data-on={flash > 0 ? (flash % 2 ? "a" : "b") : undefined}
            style={still != null ? ({ animationDelay: "-0.17s" } as React.CSSProperties) : undefined}
          >
            <CatalystCrystal state={state} size={size} />
          </span>
          {flying.map((c) => (
            <span
              key={c.id}
              className="crpass__chip"
              data-outcome={c.outcome}
              data-tip={truncate(c.label) === c.label ? "" : c.label}
              style={
                "delay" in c && c.delay != null
                  ? ({ "--crpass-delay": `${c.delay}ms` } as React.CSSProperties)
                  : undefined
              }
            >
              <span className="crpass__text" data-name>
                {truncate(c.label)}
              </span>
              <span className="crpass__mark" aria-hidden="true">
                <Icon name={ICON[c.outcome]} size={12} />
              </span>
            </span>
          ))}
        </div>
      )}
      {!line ? null : running ? (
        <p className="crpass__line">{progressLine(p, t)}</p>
      ) : (
        <p className="crpass__line" role="status">
          {resultLine(p, t)}{" "}
          {(p.last?.proposed?.links ?? 0) + (p.last?.proposed?.groups ?? 0) > 0 && (
            <Link to="/review" className="crpass__link">
              {t("crystal.pass.open_review")}
            </Link>
          )}
        </p>
      )}
    </section>
  );
}
