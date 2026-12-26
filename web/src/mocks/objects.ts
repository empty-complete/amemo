// Виды-объекты моков: бывшие классы сущностей — виды записей семьи object (objects-as-atoms, разд. 2.1).
import vocabKind from "./fixtures/vocab-kind.json";

export const OBJECT_KINDS = new Set(vocabKind.filter((k) => k.family === "object").map((k) => k.code));

/** Запись — атом вида-объекта (проект, документ, изделие, …). */
export const isObjectKind = (kind: string | null | undefined) => !!kind && OBJECT_KINDS.has(kind);
