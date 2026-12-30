import { i18n } from "../../app/i18n";
import { desktop, openLink } from "../../ui/desktop";
import { failed, remark } from "../write/submitQueue";

/** Into the clipboard, and a word about it. False: the browser did not let it. */
export async function copy(
  text: string,
  said = i18n.t("apps.said.copied"),
  onFailure = () => failed(i18n.t("apps.said.not_copied")),
): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    remark(said);
    return true;
  } catch {
    onFailure();
    return false;
  }
}

export const copyLink = (url: string) => copy(url, i18n.t("apps.said.link"));

/** A page of Tailscale, Claude or ChatGPT in the browser; vscode: — the program itself, and this page stays. A browser
 * does not say that it refused, so the steps keep the link beside; the desktop app says it. */
export function openPage(url: string) {
  if (!/^https?:/.test(url)) return window.location.assign(url);
  if (!desktop()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const word = i18n.t("apps.site.copy_link");
  void openLink(url).catch(() =>
    failed(i18n.t("apps.said.no_browser"), { word, press: () => void copyLink(url) }),
  );
}
