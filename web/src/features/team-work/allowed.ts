// Виды записей, которые принимает выбранный кристалл (спецификация 2026-12-14-amemo-team-screens-design, раздел 3):
// в поле записи командного кристалла — только разрешённые. Ошибка или кристалл без списка — без отбора.
// Object kinds (person, place, document…) are not governed by the list: the server always allows them.
import { useQuery } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { tw } from "../../api/queries/teamWork";
import { useCrystal } from "../crystals/choice";

/** Разрешённые виды кристалла, куда ляжет новая запись: выбранного для записи, при «Все кристаллы» — «Входящих»
 * (как в NewRecord), иначе главного; undefined — любые. */
export function useAllowedKinds(): string[] | undefined {
  const { writeId, inbox, main } = useCrystal();
  return useKindsOf(writeId ?? inbox?.id ?? main?.id ?? "");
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
  // object kinds of this crystal's own ontology (a cloud crystal may have kinds the main crystal lacks)
  const vocab = useQuery({ ...q.vocab("kind", crystal), enabled: !!kinds.data?.restricted });
  if (!kinds.data?.restricted || !kinds.data.allowed) return undefined;
  const objects = (vocab.data ?? []).filter((v) => v.family === "object").map((v) => v.code);
  return [...new Set([...kinds.data.allowed, ...objects])];
}
