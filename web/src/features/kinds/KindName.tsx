import { useTranslation } from "react-i18next";
import { useText } from "../../ui/lang";
import { KIND_NEW } from "../settings/places";
import { sentence } from "./shown";
import { useKindList } from "./useKindList";
import "./i18n/load";

/** The name of a kind for the heading over its page; of one that is not there yet — «Новый вид». */
export function KindName({ code }: { code: string }) {
  const { t } = useTranslation();
  const { lang, text } = useText();
  const kinds = useKindList();
  if (code === KIND_NEW) return t("kindpage.new");
  return sentence(text(kinds.data?.find((x) => x.code === code)?.label), lang);
}
