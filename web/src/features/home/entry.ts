type MapSelection = {
  view?: string;
  f?: string;
  pending?: boolean;
  center?: string;
  project?: string;
  tag?: string[];
  kind?: string;
  folder?: string;
  author?: string;
  molecule?: string;
  atoms?: string[];
};

// Existing links can open a scoped or centred map without an explicit view parameter.
export function showsMap(s: MapSelection) {
  return (
    s.view === "map" ||
    !!(
      s.f ||
      s.pending ||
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
