// Демо Каталиста для снимков (web/tools/ui-review.mjs, сцены 45-*): выбранное состояние в 160, 128, 32, 20 и 16 px
// и сетка всех состояний в 128, 32, 20 и 16 px. ?state=thinking&t=0.6 — неподвижный кадр на времени t. В меню
// страницы нет.
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { api } from "../api/client";
import type { MaintenanceProgress } from "../api/queries";
import { q } from "../api/queries";
import { CatalystCrystal } from "../ui/crystal/CatalystCrystal";
import { CrystalEnv } from "../ui/crystal/effects";
import type { Dot } from "../ui/crystal/look";
import { CatalystPass } from "../ui/crystal/pass/CatalystPass";
import { CRYSTAL_STATES, type CrystalState } from "../ui/crystal/state";
import { halfTurn } from "../ui/crystal/turn";
import "../ui/crystal/lab.css";

export const Route = createFileRoute("/lab/crystal")({
  validateSearch: z.object({
    state: z.enum(CRYSTAL_STATES).optional().catch(undefined),
    t: z.coerce.number().min(0).optional().catch(undefined),
    strip: z.coerce.number().optional().catch(undefined),
  }),
  component: CrystalLab,
});

const GRID_SIZES = [16, 20, 24, 32, 128];

const ref = (n: number) => `atm:0193b7c2-5e1a-7d40-9f2e-${String(n).padStart(12, "0")}`;
/** Снимок хода для неподвижного кадра: обход на 34-й записи из 120, названия — из русского образца. */
const SAMPLE_PASS: MaintenanceProgress = {
  running: true,
  run: { id: "0193b7c2-5e1a-7d40-9f2e-0000000000a1", role: "linker", started_at: "2026-12-15T09:00:00Z" },
  phase: "reading",
  total: 120,
  seen: 34,
  recent: [
    { ref: ref(31), label: "Погрешность влажности В-2 при обмерзании" },
    { ref: ref(32), label: "Нужен ли обогрев датчика зимой?" },
    { ref: ref(33), label: "Сравнить с психрометром в 8:00" },
  ],
  events: [
    {
      id: "link:1",
      ref: ref(30),
      label: "Точка росы",
      outcome: "linked",
      at: "2026-12-15T09:01:00Z",
    },
  ],
  proposed: { links: 4, groups: 1, other: 0, verdicts: 0 },
  last: null,
};

function PassLab({ still }: { still: boolean }) {
  const qc = useQueryClient();
  return (
    <section className="crlab__pass" data-testid="crystal-pass">
      {still ? <CatalystPass data={SAMPLE_PASS} /> : <CatalystPass />}
      {!still && (
        <button
          type="button"
          className="pillbtn"
          onClick={async () => {
            await api.POST("/maintenance/run");
            await qc.invalidateQueries({ queryKey: q.maintenanceProgress().queryKey });
          }}
        >
          Запустить обход
        </button>
      )}
    </section>
  );
}

const SPOT_SIZES = [160, 128, 32, 20, 16];

const DOTS: Dot[] = ["new", "needs", "seen"];
const DOT_SIZES = [16, 20, 24, 40, 128];

/** Неподвижные кадры движения состояния (секунды; для «слушает» — громкость голоса). В покое — пол-оборота,
 * на которые он иногда поворачивается; кто стоит, у того кадр один. */
const STRIPS: Record<CrystalState, number[]> = {
  idle: [0, 1.5, 2.4, 3, 3.6, 4.5],
  listening: [0, 0.2, 0.4, 0.6, 0.8, 1],
  thinking: [0, 0.4, 0.8, 1.2, 1.6, 2],
  answering: [0, 1, 2, 3, 4, 5],
  done: [0, 0.08, 0.16, 0.24, 0.3, 0.35],
  attention: [0],
  error: [0],
  sleeping: [0],
};

function Strip({ state }: { state: CrystalState }) {
  return (
    <section className="crlab__strip" data-testid="crystal-strip" aria-label={state}>
      {STRIPS[state].map((v) => (
        <CrystalEnv.Provider key={v} value={{ still: state === "listening" ? 0 : v }}>
          <figure>
            <CatalystCrystal
              state={state}
              size={96}
              level={state === "listening" ? v : 0.7}
              angle={state === "idle" ? halfTurn(v / 6) : undefined}
            />
            <figcaption>{state === "listening" ? `level ${v}` : `${v} s`}</figcaption>
          </figure>
        </CrystalEnv.Provider>
      ))}
    </section>
  );
}

function CrystalLab() {
  const { state = "idle", t, strip } = Route.useSearch();
  const still = t ?? null;
  if (strip) return <Strip state={state} />;
  return (
    <CrystalEnv.Provider value={{ still }}>
      <div className="crlab">
        <section className="crlab__spot" data-testid="crystal-spot" aria-label={state}>
          {SPOT_SIZES.map((size) => (
            <figure key={size}>
              <CatalystCrystal state={state} size={size} level={0.7} />
              <figcaption>{size}</figcaption>
            </figure>
          ))}
        </section>
        <section className="crlab__spot" data-testid="crystal-dots">
          {DOTS.map((dot) =>
            DOT_SIZES.map((size) => (
              <CatalystCrystal key={`${dot}-${size}`} state="idle" size={size} dot={dot} />
            )),
          )}
        </section>
        <PassLab still={still != null} />
        <table className="crlab__grid" data-testid="crystal-grid">
          <tbody>
            {CRYSTAL_STATES.map((s: CrystalState) => (
              <tr key={s}>
                <th scope="row">{s}</th>
                {GRID_SIZES.map((size) => (
                  <td key={size}>
                    <CatalystCrystal state={s} size={size} level={0.7} />
                  </td>
                ))}
                <td className="crlab__off">
                  <CrystalEnv.Provider value={{ still, motion: "off" }}>
                    <CatalystCrystal state={s} size={32} />
                  </CrystalEnv.Provider>
                </td>
                <td className="crlab__line">
                  <span className="crlab__bar">
                    <CatalystCrystal state={s} size={16} />
                    <span>Каталист</span>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </CrystalEnv.Provider>
  );
}
