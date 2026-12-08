/** ent: — постоянный псевдоним atm: (спецификация objects-as-atoms, разд. 2.4). */
export function atomRef(ref: string): string {
  return ref.startsWith("ent:") ? `atm:${ref.slice(4)}` : ref;
}

/** Любая запись открывается на странице записи; ent: — тот же адрес, что atm:. */
export function recordPath(ref: string) {
  return { to: "/atom/$ref", params: { ref: atomRef(ref) } } as const;
}
