import type { TFunction } from "i18next";
import { MODES, type Mode, wider } from "./rights";

/** The three rights as entries of a Select. server — the limit of the crystal's server. */
export const rightOptions = (t: TFunction, server: Mode) =>
  MODES.map((mode) => (
    <option key={mode} value={mode} disabled={wider(mode, server)}>
      {t(`rights.${mode}`)}
    </option>
  ));
