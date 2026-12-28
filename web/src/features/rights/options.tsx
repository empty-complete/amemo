import type { TFunction } from "i18next";
import { MODES, type Mode, wider } from "./rights";

/** The three rights as entries of a Select. server — the limit of the crystal's server; reads — the agent may only read
 * there: Catalyst in a cloud crystal as yet, the service refuses more (amemo/rights.py, choose). */
export const rightOptions = (t: TFunction, server: Mode, reads: boolean) =>
  MODES.map((mode) => (
    <option key={mode} value={mode} disabled={wider(mode, server) || (reads && mode === "service")}>
      {t(`rights.${mode}`)}
    </option>
  ));
