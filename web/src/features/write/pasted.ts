// What was pasted into a text, not typed: Catalyst does what the person asks in a note, and a pasted letter or page is
// not the person's word (amemo/catalyst/requests.py). A short paste is.

/** letters: a longer piece, or one of several lines, is remembered. places: the service takes no more of them. */
const LIMIT = { letters: 200, places: 200 };

/** The pieces of a draft with one more. Words that stand in the text already, or were the last ones cut out of it
 * (cut), are the person's own: copied or moved. */
export function withPasted(
  pieces: string[] | undefined,
  text: string,
  piece: string,
  cut = "",
): string[] | undefined {
  const words = piece.replace(/\r\n?/gu, "\n");
  const small = words.length <= LIMIT.letters && !words.trim().includes("\n");
  const own = [text, cut].some((mine) => mine.includes(words.trim()));
  if (small || own || pieces?.includes(words)) return pieces;
  return [...(pieces ?? []), words];
}

/** Where the pieces stand in the text as it is sent, [from, to) in characters (not UTF-16 units). A piece that was
 * changed counts line by line: a line that still stands as it was pasted. */
export function pastedPlaces(text: string, pieces: readonly string[] = []): number[][] {
  const found: [number, number][] = [];
  const everywhere = (piece: string) => {
    const before = found.length;
    for (let at = text.indexOf(piece); at >= 0; at = text.indexOf(piece, at + piece.length))
      found.push([at, at + piece.length]);
    return found.length > before;
  };
  const lines = new Set<string>();
  for (const piece of pieces) {
    if (everywhere(piece)) continue;
    for (const line of piece.split("\n"))
      if (line.length <= LIMIT.letters || !everywhere(line)) lines.add(line.trim());
  }
  lines.delete("");
  let start = 0;
  for (const line of text.split("\n")) {
    if (lines.has(line.trim())) found.push([start, start + line.length]);
    start += line.length + 1;
  }
  found.sort((a, b) => a[0] - b[0]);
  const joined: [number, number][] = [];
  for (const [from, to] of found) {
    const last = joined.at(-1);
    if (last && !text.slice(last[1], from).trim()) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  const first = joined[0];
  const last = joined.at(-1);
  const places: number[][] = first && last && joined.length > LIMIT.places ? [[first[0], last[1]]] : joined;
  let unit = 0;
  let letters = 0;
  const count = (end: number) => {
    for (; unit < end; letters += 1) unit += (text.codePointAt(unit) ?? 0) > 0xffff ? 2 : 1;
    return letters;
  };
  return places.map(([from = 0, to = 0]) => [count(from), count(to)]);
}

/** `pasted` of a submission: only when something pasted still stands in the text. */
export function pastedField(text: string, pieces?: readonly string[]): { pasted?: number[][] } {
  const pasted = pieces?.length ? pastedPlaces(text, pieces) : [];
  return pasted.length ? { pasted } : {};
}

/** The pieces a copy of the draft on the device tells by their places. */
export function pastedPieces(text: string, places?: number[][] | null): string[] | undefined {
  if (!places?.length) return undefined;
  const letters = Array.from(text);
  return places.map(([from, to]) => letters.slice(from, to).join(""));
}
