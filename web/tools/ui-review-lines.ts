/** Runs in the page. A label can straddle inline tags, and a single line can have several rectangles. */
export function brokenLines({ scene, theme }: { scene: string; theme: string }) {
  const elements = (selector: string) => new Set(document.querySelectorAll(selector));
  const skip = elements(
    'script,style,svg,textarea,pre,[hidden],.sr-only,[data-lines="2"],' +
      ".prose,.cm-content,.rec__text,.rec__value,.rec__title,.rec__name,.reccard__title,.reccard__text," +
      ".rowgrid__title,.rowgrid__snippet,.firstline,.row .ttl,.thought-suggestions__title,.around__name," +
      ".near__title,.tnote__t,.tbub__text,.diff,.textfrag,.docxview__doc,.derived__seg,.props .gist," +
      'a[href*="/atom/"] [data-name],.news-cite,.vault-details__body tbody th,.src .name,' +
      '.tw-form__options [role="option"],.tw-form__picked .pill,' +
      "blockquote,q,.quote,.lev__quote,.uifile__name,.capture-file-name,.srcpanel__name,.srcpage__doc," +
      ".docs-export__name,.docs-row__name,.docs-row__label,.docs-import__title,.tfile bdi," +
      '.file-block__same .uicheck__text,[data-testid="publish-files"] .settings__label,' +
      '[data-opens="source"],#obj-title',
  );
  const labels = elements(
    'button,.button,.pillbtn,label,dt,th,[role="button"],[role="tab"],[role^="menuitem"],[role="option"],' +
      '[role="columnheader"],[role="rowheader"],.settings__label,.settings__row--page > :first-child,' +
      ".setitem__name,.uifield__name,.uicheck__text,.uiradio__name,.prop > .k,.palette__label," +
      ".crymenu__name,.fmenu__name,.frow__name,.teamrow__name,.people__name,.cryrow__name,.kacc__name," +
      ".keycomp__name,.settings__name,.conn__name,[data-name]",
  );
  // Keep a second line of detail separate from the name above it.
  const copy = elements(
    'p,small,[role="tooltip"],[role="alert"],.uiradio__detail,.settings__ctl,.fielderr,.rowgrid__open > *',
  );
  const groups = new Map<Element, Text[]>();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  next: for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const parent = node.parentElement;
    if (!parent || (!node.nodeValue?.trim() && node.nodeValue !== " ")) continue;
    let owner: Element | undefined;
    for (let el: Element | null = parent; el; el = el.parentElement) {
      if (skip.has(el)) continue next;
      if (!owner && (labels.has(el) || copy.has(el))) owner = el;
    }
    let key = owner ?? parent;
    while (!owner && key.parentElement && /^(SPAN|B|I|STRONG|EM|MARK)$/.test(key.tagName)) {
      key = key.parentElement;
    }
    const group = groups.get(key);
    if (group) group.push(node as Text);
    else groups.set(key, [node as Text]);
  }

  const broken = [];
  const range = document.createRange();
  const apart = (a: DOMRect, b: DOMRect) =>
    Math.abs(a.top + a.bottom - b.top - b.bottom) > Math.max(a.height, b.height);
  for (const [owner, texts] of groups) {
    let first: DOMRect | undefined;
    let last: DOMRect | undefined;
    let before: DOMRect | undefined;
    let tail: Text | undefined;
    let words = "";
    for (const text of texts) {
      if (text.data === " ") {
        words += " ";
        continue;
      }
      if (!text.parentElement?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      range.selectNodeContents(text);
      for (const rect of range.getClientRects()) {
        if (!rect.width || rect.height <= 1) continue;
        if (tail !== text) {
          before = last;
          tail = text;
          words += text.data;
        }
        first ??= rect;
        last = rect;
      }
    }
    if (!first || !last || !tail || !apart(first, last)) continue;
    if (first.top >= innerHeight || last.bottom <= 0 || last.right <= 0 || last.left >= innerWidth) continue;
    if (!labels.has(owner)) {
      // Compare just the last two non-space characters, even when the last one has its own span.
      const pair = /(\S)\s*\S$/u.exec(tail.data.trimEnd());
      if (pair?.[1]) {
        range.setStart(tail, pair.index);
        range.setEnd(tail, pair.index + pair[1].length);
        before = range.getClientRects()[0];
      }
      if (!before || !apart(before, last)) continue;
    }
    const line = words.trim().replace(/\s+/g, " ");
    const text = [...line].slice(0, 40).join("");
    broken.push({ scene, width: innerWidth, theme, text });
  }
  return broken;
}
