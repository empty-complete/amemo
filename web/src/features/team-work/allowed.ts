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

/** «Записать отклонение» на странице записи: человек, запись в обороте и не сама отклонение, а в её кристалл можно
 * писать новое (читатель командного кристалла, отозванная или отключённая связь — нельзя: create не null). */
export function mayDeviate(o: {
  person: boolean;
  live: boolean;
  kind: string;
  create: string | null;
  /** Разрешённые виды кристалла записи; undefined — любые (или список не прочитать). */
  allowed?: string[];
}): boolean {
  return (
    o.person &&
    o.live &&
    o.kind !== "deviation" &&
    o.create === null &&
    (!o.allowed || o.allowed.includes("deviation"))
  );
}

/** Разрешённые виды данного кристалла; undefined — любые. */
export function useKindsOf(crystal: string | null | undefined): string[] | undefined {
  const kinds = useQuery({ ...tw.kinds(crystal ?? ""), enabled: !!crystal });
  if (!kinds.data?.restricted) return undefined;
  return kinds.data.allowed ?? undefined;
}
