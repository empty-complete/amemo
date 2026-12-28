type MapSelection = {
  view?: string;
  center?: string;
  project?: string;
  tag?: string[];
  kind?: string;
  folder?: string;
  author?: string;
  molecule?: string;
  atoms?: string[];
};

// Only the presence of the old key identifies a map address. Its value has no effect.
export const legacyMap = (address: object) => "f" in address;

// Existing links can open a scoped or centred map without an explicit view parameter.
export function showsMap(s: MapSelection, address: object = s) {
  return (
    s.view === "map" ||
    legacyMap(address) ||
    !!(
      s.center ||
      s.project ||
      s.tag?.length ||
      s.kind ||
      s.folder ||
      s.author ||
      s.molecule ||
      s.atoms?.length
    )
  );
}
