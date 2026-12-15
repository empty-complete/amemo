// Страница-образец аморфной оболочки (/ui/shell-demo): шаг 1 показывает основу отдельно от приложения. Её снимает
// tools/ui-review-shell.mjs: рамка, панель у каждого края закрытой, на середине роста и открытой, две панели у одного
// края, панель в углу, узкая панель, элементы. ?scene=<сцена>&p=<0…1> — застывший прогресс для снимков; без
// scene — кнопки открывают и закрывают панели вживую. Поверх приложения (портал в body), его экраны не трогает.
// Тексты — образец, не интерфейс: в словари не входят.

import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ShellEngine } from "./engine";
import type { Edge } from "./geometry";
import { shellShape } from "./geometry";
import { SelectionPill } from "./SelectionPill";
import { ShellLayer, ShellWindow, useShell } from "./Shell";
import { ShellPanel } from "./ShellPanel";
import { StateLayer } from "./StateLayer";
import "./demo.css";

interface DemoPanel {
  id: string;
  title: string;
  edge: Edge;
  offset: number;
  length: number | "full";
  depth: number;
}

// окно 1440×900 с рамкой по умолчанию: окно содержимого 1366×812
const PANELS: Record<string, DemoPanel> = {
  right: { id: "right", title: "Справа", edge: "right", offset: 180, length: 420, depth: 380 },
  top: { id: "top", title: "Сверху", edge: "top", offset: 403, length: 560, depth: 360 },
  bottom: { id: "bottom", title: "Снизу", edge: "bottom", offset: 443, length: 480, depth: 280 },
  left: { id: "left", title: "Слева", edge: "left", offset: 120, length: 380, depth: 340 },
  pairA: { id: "pairA", title: "Первая", edge: "right", offset: 80, length: 240, depth: 260 },
  pairB: { id: "pairB", title: "Вторая", edge: "right", offset: 320, length: 300, depth: 380 },
  corner: { id: "corner", title: "Сообщения", edge: "right", offset: 0, length: 260, depth: 340 },
  cornerBottom: {
    id: "cornerBottom",
    title: "Обмен",
    edge: "bottom",
    offset: 1366 - 300,
    length: 300,
    depth: 220,
  },
  thin: { id: "thin", title: "Узкая", edge: "right", offset: 300, length: 30, depth: 200 },
  thinTop: { id: "thinTop", title: "Узкая", edge: "top", offset: 300, length: 36, depth: 120 },
  catalyst: { id: "catalyst", title: "Каталист", edge: "right", offset: 0, length: "full", depth: 400 },
  search: { id: "search", title: "Поиск", edge: "top", offset: 300, length: 520, depth: 380 },
  capture: { id: "capture", title: "Быстрая запись", edge: "bottom", offset: 280, length: 480, depth: 240 },
};

const SCENES: Record<string, string[]> = {
  frame: [],
  right: ["right"],
  top: ["top"],
  bottom: ["bottom"],
  left: ["left"],
  pair: ["pairA", "pairB"],
  corner: ["corner", "cornerBottom"],
  thin: ["thin", "thinTop"],
  all: ["catalyst", "search", "capture"],
  elements: [],
};

const LINES = [
  "Точка росы по формуле Магнуса",
  "Проверить крепление мачты после ветра",
  "В-2 и психрометр: наблюдения с инеем",
  "Ставим мачту на 2 м",
  "Нужен ли обогрев В-2 зимой?",
  "Руководство МС-1",
  "Сравнить с психрометром в 8:00",
  "Записать расхождение в журнал",
  "Если больше 10 % — снять датчик",
  "Обсудить обогрев корпуса",
  "Вернуться к мачте после ветра",
  "Журнал обхода, март",
];

function PanelBody({ title, onClose }: { title: string; onClose?: () => void }) {
  return (
    <div className="amd-panel">
      <div className="amd-panel__head">
        <h2>{title}</h2>
        {onClose && (
          <button type="button" className="amd-btn amd-btn--text" onClick={onClose}>
            Закрыть
            <StateLayer />
          </button>
        )}
      </div>
      <p className="amd-muted">Панель — выступ рамки. Содержимое — обычная вёрстка, обрезанная по форме.</p>
      <ul className="amd-list">
        {LINES.map((l) => (
          <li key={l}>
            <button type="button" className="amd-row">
              {l}
              <StateLayer />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Rail() {
  const { narrow } = useShell();
  const [sel, setSel] = useState("home");
  if (narrow) return null;
  return (
    <nav className="am-shell__over amd-rail" aria-label="Колонка">
      <SelectionPill selected={sel} />
      {["home", "records", "map", "review", "news"].map((k, i) => (
        <button
          key={k}
          type="button"
          data-pill-key={k}
          aria-pressed={sel === k}
          className="amd-railbtn"
          onClick={() => setSel(k)}
        >
          {"ГЗКПН"[i]}
          <StateLayer />
        </button>
      ))}
    </nav>
  );
}

function Tabs({ initial }: { initial: string }) {
  const [sel, setSel] = useState(initial);
  return (
    <div className="amd-tabs" role="tablist" aria-label="Вкладки">
      <SelectionPill selected={sel} />
      {["Все", "Записи", "Источники", "Черновики"].map((t) => (
        <button
          key={t}
          type="button"
          role="tab"
          data-pill-key={t}
          aria-selected={sel === t}
          className="amd-tab"
          onClick={() => setSel(t)}
        >
          {t}
          <StateLayer />
        </button>
      ))}
    </div>
  );
}

function Chrome({ children }: { children?: ReactNode }) {
  return (
    <>
      <header className="am-shell__over amd-top">
        <span className="amd-word">amemo</span>
        <span className="amd-search">Поиск</span>
      </header>
      <Rail />
      <footer className="am-shell__over amd-status">Образец оболочки · шаг 1</footer>
      {children}
    </>
  );
}

export function ShellDemo({ scene, progress }: { scene?: string; progress?: number }) {
  const [engine] = useState(() => new ShellEngine());
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const live = scene == null;
  const ids = live ? Object.keys(PANELS) : (SCENES[scene] ?? []);

  // замеры для проверки снимков: расчёт контура и кадры двигателя
  useEffect(() => {
    const w = window as unknown as { __amorph?: unknown };
    w.__amorph = {
      stats: () => ({ ...engine.stats }),
      bench: () => {
        const f = {
          width: 1440,
          height: 900,
          top: 56,
          right: 10,
          bottom: 32,
          left: 64,
          windowRadius: 24,
          joinRadius: 20,
        };
        const panels = ["catalyst", "search", "capture", "left", "cornerBottom", "corner"].map((id, i) => {
          const p = PANELS[id] as DemoPanel;
          return {
            id,
            edge: p.edge,
            offset: p.offset,
            length: p.length === "full" ? 812 : p.length,
            depth: p.depth,
            radius: 24,
            progress: 0.3 + i * 0.1,
          };
        });
        for (let i = 0; i < 200; i++) shellShape(f, panels);
        const runs = 2000;
        const t0 = performance.now();
        for (let i = 0; i < runs; i++) shellShape(f, panels);
        return (performance.now() - t0) / runs;
      },
    };
    return () => {
      delete w.__amorph;
    };
  }, [engine]);

  return createPortal(
    <div className="amd" data-scene={scene ?? "live"}>
      <ShellLayer engine={engine}>
        <ShellWindow className="amd-window">
          <h1>Окно содержимого</h1>
          <p className="amd-muted">
            Рамка, колонка и строка состояния — одна поверхность. Панели вырастают из неё с вогнутыми
            переходами.
          </p>
          <Tabs initial={scene === "elements" ? "Записи" : "Все"} />
          <div className="amd-buttons">
            <button type="button" className="amd-btn amd-btn--primary" data-demo="primary">
              Запомнить
              <StateLayer />
            </button>
            <button type="button" className="amd-btn amd-btn--text" data-demo="hover">
              Отмена
              <StateLayer />
            </button>
            <button type="button" className="amd-btn amd-btn--text" data-demo="press">
              Нажатие
              <StateLayer />
            </button>
          </div>
          {live && (
            <div className="amd-buttons">
              {Object.values(PANELS).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="amd-btn amd-btn--tonal"
                  aria-expanded={!!open[p.id]}
                  data-open-panel={p.id}
                  onClick={() => setOpen((o) => ({ ...o, [p.id]: !o[p.id] }))}
                >
                  {p.title}
                  <StateLayer />
                </button>
              ))}
            </div>
          )}
          <ul className="amd-list amd-list--window">
            {LINES.map((l) => (
              <li key={l}>
                <button type="button" className="amd-row">
                  {l}
                  <StateLayer />
                </button>
              </li>
            ))}
          </ul>
        </ShellWindow>
        <Chrome>
          {ids.map((id) => {
            const p = PANELS[id] as DemoPanel;
            const close = () => setOpen((o) => ({ ...o, [id]: false }));
            return (
              <ShellPanel
                key={id}
                open={live ? !!open[id] : true}
                onClose={live ? close : undefined}
                progress={live ? undefined : (progress ?? 1)}
                edge={p.edge}
                offset={p.offset}
                length={p.length}
                depth={p.depth}
                label={p.title}
              >
                <PanelBody title={p.title} onClose={live ? close : undefined} />
              </ShellPanel>
            );
          })}
        </Chrome>
      </ShellLayer>
    </div>,
    document.body,
  );
}
