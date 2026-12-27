// «Ещё стили» (literature 8.7): a search over the names that come with amemo — the search touches no network — and
// «Скачать», one request a file to the CSL repository on GitHub. A dependent style brings its parent with it.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { type StyleTable, styleApi } from "../../api/references";
import { IconButton } from "../../ui/IconButton";
import { dateOf } from "./StylesTable";

export function MoreStyles({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (table: StyleTable) => void;
}) {
  const { t, i18n } = useTranslation();
  const [q, setQ] = useState("");
  const query = useDeferredValue(q.trim());
  const found = useQuery({
    queryKey: ["style-index", query],
    queryFn: () => styleApi.find(query),
    enabled: query.length > 1,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState("");
  async function download(id: string) {
    setBusy(id);
    setLine("");
    try {
      onAdded(await styleApi.fetch(id));
      void found.refetch();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      setLine(
        code === "style_offline"
          ? t("styles.offline")
          : code === "style_not_found"
            ? t("styles.nothing")
            : t("styles.bad"),
      );
    } finally {
      setBusy(null);
    }
  }
  const items = found.data?.items ?? [];
  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal styles-more">
        <Dialog className="modal__in" aria-label={t("styles.do.more")}>
          <div className="modal__bar">
            <Heading slot="title">{t("styles.do.more")}</Heading>
            <IconButton icon="cross" label={t("window.close")} onPress={onClose} />
          </div>
          <input
            type="search"
            className="fld"
            aria-label={t("styles.search")}
            placeholder={t("styles.search")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <p className="styles-more__from">{t("styles.from")}</p>
          {query.length > 1 && found.data && items.length === 0 && <p>{t("styles.nothing")}</p>}
          <ul className="styles-more__list">
            {items.map((s) => (
              <li key={s.id} className="styles-more__row">
                <span className="styles-more__name" title={s.id}>
                  {s.title}
                </span>
                <span className="styles-more__date">{dateOf(s.updated, i18n.language)}</span>
                {!s.here && (
                  <Button
                    size="sm"
                    variant="outline"
                    isDisabled={busy !== null}
                    aria-label={`${t("styles.do.download")}: ${s.title}`}
                    onPress={() => void download(s.id)}
                  >
                    {t("styles.do.download")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <p className="styles-more__line" role="status">
            {line}
          </p>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
