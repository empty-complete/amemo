// «Исходник» beside a record: its Markdown with its head, to read and to copy.
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { IconButton } from "../../ui/IconButton";
import { useDocumentNames } from "../source/documentNames";
import { copyText } from "./copyText";
import { wholeDocument } from "./doc";
import { sourceName } from "./Sources";
import "./i18n/load";

type View = components["schemas"]["RecordView"];

function useDocument(view: View): string {
  const { t, i18n } = useTranslation();
  const name = useDocumentNames(view.sources);
  return wholeDocument(
    view,
    view.sources.map((s) => sourceName({ ...s, object_name: name(s) }, t)),
    i18n.language,
  );
}

export function SourceText({ view }: { view: View }) {
  return <pre className="srctext">{useDocument(view)}</pre>;
}

export function CopySource({ view }: { view: View }) {
  const { t } = useTranslation();
  const text = useDocument(view);
  return (
    <IconButton icon="copy" label={t("page.copy")} onPress={() => void copyText(text, t("page.copied"))} />
  );
}
