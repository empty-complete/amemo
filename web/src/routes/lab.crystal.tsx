// Демо кристалла Каталиста для снимков (web/tools/ui-review.mjs, сцены 45-*): все состояния в трёх размерах и
// полный вид выбранного состояния рядом с упрощёнными. ?state=thinking&t=0.6 — неподвижный кадр на времени t;
// ?measure=1 — замер времени кадра полного вида в window.__crystalStats. В меню страницы нет.
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useContext } from "react";
import { z } from "zod";
import { api } from "../api/client";
import type { MaintenanceProgress } from "../api/queries";
import { q } from "../api/queries";
import { CatalystCrystal } from "../ui/crystal/CatalystCrystal";
import { CrystalEnv } from "../ui/crystal/effects";
import { CatalystPass } from "../ui/crystal/pass/CatalystPass";
import { CRYSTAL_STATES, type CrystalState } from "../ui/crystal/state";
import "../ui/crystal/lab.css";

export const Route = createFileRoute("/lab/crystal")({
  validateSearch: z.object({
    state: z.enum(CRYSTAL_STATES).optional().catch(undefined),
    t: z.coerce.number().min(0).optional().catch(undefined),
    measure: z.coerce.number().optional().catch(undefined),
  }),
  component: CrystalLab,
});

const GRID_SIZES = [16, 20, 32, 128];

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
  const env = useContext(CrystalEnv);
  return (
    <section className="crlab__pass" data-testid="crystal-pass">
      {still ? (
        // общий холст стекла один — в неподвижном кадре он у большого кристалла сверху, здесь упрощённый вид
        <CrystalEnv.Provider value={{ ...env, glass: false }}>
          <CatalystPass data={SAMPLE_PASS} />
        </CrystalEnv.Provider>
      ) : (
        <CatalystPass />
      )}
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

function CrystalLab() {
  const { state = "idle", t } = Route.useSearch();
  const still = t ?? null;
  return (
    <CrystalEnv.Provider value={{ still }}>
      <div className="crlab">
        <section className="crlab__spot" data-testid="crystal-spot" aria-label={state}>
          <figure>
            <CatalystCrystal state={state} size={160} level={0.7} />
            <figcaption>160 · стекло</figcaption>
          </figure>
          <CrystalEnv.Provider value={{ still, glass: false }}>
            <figure>
              <CatalystCrystal state={state} size={160} level={0.7} />
              <figcaption>160 · упрощённый</figcaption>
            </figure>
            <figure>
              <CatalystCrystal state={state} size={32} level={0.7} />
              <figcaption>32</figcaption>
            </figure>
            <figure>
              <CatalystCrystal state={state} size={20} level={0.7} />
              <figcaption>20</figcaption>
            </figure>
          </CrystalEnv.Provider>
        </section>
        <PassLab still={still != null} />
        <CrystalEnv.Provider value={{ still, glass: false }}>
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
                    <CrystalEnv.Provider value={{ still, glass: false, motion: "off" }}>
                      <CatalystCrystal state={s} size={20} />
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
        </CrystalEnv.Provider>
      </div>
    </CrystalEnv.Provider>
  );
}
