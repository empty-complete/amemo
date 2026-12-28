import { i18n } from "../../app/i18n";
import { failed, remark } from "../write/submitQueue";

/** Into the clipboard, and a word about it. */
export async function copyText(text: string, said: string) {
  try {
    await navigator.clipboard.writeText(text);
    remark(said);
  } catch {
    failed(i18n.t("record.copy_failed"));
  }
}
