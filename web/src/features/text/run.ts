// A page with scripts in a text: the block «```html run» (spec of the web interface, «Страница со скриптами»). It is a
// row with a button only where its frame is closed for certain; anywhere else it stays code. On the page of a record a
// long one is closed: its first lines, and a button that shows the rest.

/** As much as the service takes (amemo/limits.py, RUN_BYTES). */
const RUN_BYTES = 200 * 1024;
/** Code of more lines than this is closed: four are seen (record.css), and one or two more are not worth a button. */
const SHORT = 6;
/** The first Chromium that keeps a page from the whole network when its service says so (Connection-Allowlist). */
const CLOSES = 152;

type Browser = { mobile: boolean; brands: readonly { brand: string; version: string }[] };

/** May this window open such a page. `port`: where the service of this very computer listens (session, run_port); the
 * interface at any other address is not its own page. */
export function runsHere(port?: number | null): boolean {
  const at = window.location;
  if (!port || at.port !== String(port) || !["127.0.0.1", "localhost"].includes(at.hostname)) return false;
  const browser = (navigator as Navigator & { userAgentData?: Browser }).userAgentData;
  if (!browser || browser.mobile) return false;
  return browser.brands.some(({ brand, version }) => brand === "Chromium" && Number(version) >= CLOSES);
}

/** Where a row stands (HtmlRun.tsx), and the page it opens. With `code` it only opens that block of code. */
export type RunPlace = { node: HTMLElement; html: string; code?: HTMLElement };

/** Puts a place for a row instead of each such block of a drawn text (markdownRenderer.ts marks them), or under it
 * where the page does not open. `runs`: it may open in this window (runsHere). */
export function runPlaces(text: DocumentFragment, runs: boolean): RunPlace[] {
  const places: RunPlace[] = [];
  for (const block of text.querySelectorAll<HTMLElement>("pre[data-run]")) {
    const html = block.textContent ?? "";
    const node = document.createElement("div");
    if (!runs || new TextEncoder().encode(html).length > RUN_BYTES) {
      if (html.trimEnd().split("\n").length <= SHORT) continue;
      node.className = "run__more";
      block.dataset.closed = "true";
      block.after(node);
      places.push({ node, html, code: block });
      continue;
    }
    node.className = "run";
    const line = block.dataset.block;
    if (line) node.dataset.block = line;
    block.replaceWith(node);
    places.push({ node, html });
  }
  return places;
}
