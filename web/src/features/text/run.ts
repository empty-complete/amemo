// A page with scripts in a text: the block «```html run» (spec of the web interface, «Страница со скриптами»). It is a
// row with a button only where its frame is closed for certain; anywhere else it stays code, and no word is said.

/** As much as the service takes (amemo/limits.py, RUN_BYTES). */
const RUN_BYTES = 200 * 1024;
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

/** Where a row stands (HtmlRun.tsx), and the page it opens. */
export type RunPlace = { node: HTMLElement; html: string };

/** Puts a place for a row instead of each such block of a drawn text (markdownRenderer.ts marks them). */
export function runPlaces(text: DocumentFragment): RunPlace[] {
  const places: RunPlace[] = [];
  for (const block of text.querySelectorAll<HTMLElement>("pre[data-run]")) {
    const html = block.textContent ?? "";
    if (new TextEncoder().encode(html).length > RUN_BYTES) continue;
    const node = document.createElement("div");
    node.className = "run";
    const line = block.dataset.block;
    if (line) node.dataset.block = line;
    block.replaceWith(node);
    places.push({ node, html });
  }
  return places;
}
