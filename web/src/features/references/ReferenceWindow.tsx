// The window «Список» (literature 8.4, lit-23b): the cards of the chosen records, a folder or a tag as a reference
// list. The style opens on the last choice (Elsevier at first); the order and the language are remembered on this
// computer (ui/remember). A style that sorts itself has no order; a style with its own language has no language.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { type ReferenceList, type ReferenceSource, referenceApi } from "../../api/references";
import { Radios } from "../../ui/Radios";
import { keep, recall } from "../../ui/remember";
import { Select } from "../../ui/Select";
import { Lines } from "./Lines";
import { StyleSelect } from "./StyleSelect";
import "./i18n/load";
import "./references.css";

const ORDERS = ["cited", "alpha"] as const;
const LANGUAGES = ["en", "ru"] as const;
type Order = (typeof ORDERS)[number];
type Language = (typeof LANGUAGES)[number];

/** What goes to the clipboard: the lines without marks, as formatted text and as plain text. */
export async function copyList(list: ReferenceList): Promise<void> {
  const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (Item && navigator.clipboard?.write) {
    await navigator.clipboard.write([
      new Item({
        "text/html": new Blob([list.html], { type: "text/html" }),
        "text/plain": new Blob([list.text], { type: "text/plain" }),
      }),
    ]);
    return;
  }
  await navigator.clipboard.writeText(list.text);
}

function save(list: ReferenceList) {
  const href = URL.createObjectURL(new Blob([`${list.text}\n`], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = href;
  a.download = "references.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export default function ReferenceWindow({
  source,
  onClose,
}: {
  source: ReferenceSource;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const styles = useQuery({ queryKey: ["reference-styles"], queryFn: referenceApi.styles });
  const [style, setStyle] = useState<string | null>(null);
  const [order, setOrder] = useState<Order>(() => recall("refs-order", ORDERS, "cited"));
  const [language, setLanguage] = useState<Language>(() => recall("refs-language", LANGUAGES, "en"));
  useEffect(() => {
    if (style === null && styles.data) setStyle(styles.data.last);
  }, [style, styles.data]);
  const picked = styles.data?.styles.find((s) => s.id === style);
  const list = useQuery({
    queryKey: ["reference-list", source, style, order, language],
    queryFn: () => referenceApi.list(source, style ?? "", order, language),
    enabled: style !== null,
    retry: false,
  });
  const failed = list.error instanceof ApiError && list.error.code === "style_broken";
  const [message, setMessage] = useState("");
  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal refs">
        <Dialog className="modal__in" aria-label={t("refs.title")}>
          <Heading slot="title">{t("refs.title")}</Heading>
          <div className="refs__controls">
            {styles.data && style && (
              <StyleSelect styles={styles.data.styles} value={style} onChange={setStyle} />
            )}
            {picked && !picked.sorts && (
              <Radios
                row
                label={`${t("refs.do.cited")} / ${t("refs.do.alphabet")}`}
                value={order}
                onChange={(v) => {
                  setOrder(v as Order);
                  keep("refs-order", v);
                }}
                options={[
                  { value: "cited", label: t("refs.do.cited") },
                  { value: "alpha", label: t("refs.do.alphabet") },
                ]}
              />
            )}
            {picked && !picked.own_locale && !picked.id.startsWith("gost-") && (
              <Select
                label={t("refs.language")}
                value={language}
                onChange={(v) => {
                  setLanguage(v as Language);
                  keep("refs-language", v);
                }}
              >
                <option value="en">{t("refs.languages.en")}</option>
                <option value="ru">{t("refs.languages.ru")}</option>
              </Select>
            )}
          </div>
          <div className="refs__body" aria-busy={list.isFetching || undefined} lang={i18n.language}>
            {failed ? (
              <p className="refs__failed" role="alert">
                {t("refs.failed")}
              </p>
            ) : list.data ? (
              <Lines lines={list.data.lines} />
            ) : list.error ? (
              <p className="refs__failed" role="alert">
                {list.error instanceof ApiError
                  ? t(`error.code.${list.error.code}`, list.error.title)
                  : String(list.error)}
              </p>
            ) : null}
          </div>
          <div className="refs__acts">
            <span className="refs__note" aria-live="polite">
              {message}
            </span>
            <Button
              size="sm"
              variant="outline"
              isDisabled={!list.data?.lines.length}
              onPress={() =>
                list.data &&
                copyList(list.data).then(
                  () => setMessage(t("record.copied")),
                  () => setMessage(t("record.copy_failed")),
                )
              }
            >
              {t("refs.do.copy")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              isDisabled={!list.data?.lines.length}
              onPress={() => list.data && save(list.data)}
            >
              {t("refs.do.save")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
