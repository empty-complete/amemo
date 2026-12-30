// The name of a place of records: a folder of a crystal, or the crystal itself.
import type { components } from "../../api/schema";
import type { Crystal } from "../crystals/choice";

type Folder = components["schemas"]["Folder"];
type Named = Pick<Crystal, "name">;

export const pathsOf = (folders: readonly Folder[]): string[] =>
  folders.flatMap((folder) => [folder.path, ...pathsOf(folder.children)]);

/** The folder, with the one it lies in where its crystal has another of this name; without a folder the crystal. */
export function shortOf({ name }: Named, folder: string | null, paths: readonly string[]) {
  if (!folder) return name;
  const [last = folder, above] = folder.split("/").reverse();
  const same = paths.filter((path) => path.split("/").at(-1) === last);
  return above && same.length > 1 ? `${above} › ${last}` : last;
}

const plain = (text: string) =>
  ` ${text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
/** The crystals these words call by their whole names. */
export const calledIn = <T extends Named>(words: string, crystals: readonly T[]) =>
  crystals.filter(({ name }) => plain(words).includes(plain(name)));

/** The whole way: «Основной · Идеи». */
export const wholeOf = ({ name }: Named, folder: string | null) =>
  folder ? `${name} · ${folder.split("/").join(" › ")}` : name;
