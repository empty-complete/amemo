// Виды записей, которые принимает выбранный кристалл (спецификация 2026-12-14-amemo-team-screens-design, раздел 3):
// в поле записи командного кристалла — только разрешённые. Ошибка или кристалл без списка — без отбора.
import { useQuery } from "@tanstack/react-query";
import { tw } from "../../api/queries/teamWork";
import { useCrystal } from "../crystals/choice";

/** Разрешённые виды кристалла записи (выбранного или главного); undefined — любые. */
export function useAllowedKinds(): string[] | undefined {
  const { id, main } = useCrystal();
  const target = id ?? main?.id ?? "";
  const kinds = useQuery({ ...tw.kinds(target), enabled: !!target });
  if (!kinds.data?.restricted) return undefined;
  return kinds.data.allowed ?? undefined;
}
