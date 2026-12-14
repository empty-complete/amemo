// Демо кристалла Каталиста для снимков (web/tools/ui-review.mjs, сцены 39-*): все состояния в трёх размерах и
// полный вид выбранного состояния рядом с упрощёнными. ?state=thinking&t=0.6 — неподвижный кадр на времени t;
// ?measure=1 — замер времени кадра полного вида в window.__crystalStats. В меню страницы нет.
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { CatalystCrystal } from "../ui/crystal/CatalystCrystal";
import { CrystalEnv } from "../ui/crystal/effects";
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
