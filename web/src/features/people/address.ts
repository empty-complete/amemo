// «Сайт» and «Ссылка» of a Pass Card are written by strangers. A press opens only a site over https or a letter, and
// the person sees the address itself; everything else is plain text. Nothing is loaded from there.

/** Where a press on this text leads; null — it stays text. */
export function addressOf(text: string | null | undefined): string | null {
  const said = (text ?? "").trim();
  if (!said || /\s/.test(said)) return null;
  const mail = said.replace(/^mailto:/i, "");
  if (/^[\w.+-]+@[\w-]+(\.[\w-]+)*\.[a-z]{2,}$/i.test(mail)) return `mailto:${mail}`;
  const secure = /^https:\/\//i.test(said);
  // «example.org/anna» is a site; «http:», «javascript:», «tg:» and any other scheme are not opened
  if (!secure && /^[a-z][a-z\d+.-]*:/i.test(said)) return null;
  let url: URL;
  try {
    url = new URL(secure ? said : `https://${said}`);
  } catch {
    return null;
  }
  // a name before @ would show one site and open another; a number or a bare word is no site
  if (url.username || url.password || !/\.([a-z]{2,}|xn--[a-z\d-]+)$/i.test(url.hostname)) return null;
  return url.href;
}

/** Up to here an address says whom it leads to: a site up to the end of its host, a letter all of it. The browser
 * reads «\» as «/», so the host ends there too. */
export function hostEnd(said: string): number {
  return /^(?:https:\/\/)?[^/?#\\]*/i.exec(said)?.[0].length ?? said.length;
}

/** The person typed an address; «http://» is one too, though nobody opens it from a card. */
export function looksAddress(text: string): boolean {
  const said = text.trim();
  return !!addressOf(said.replace(/^http:/i, "https:"));
}
