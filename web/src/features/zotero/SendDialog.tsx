// «Отправить в Zotero» (literature, lit-37; spec 9.6): one window and one button. «Создать 28» and «Уже есть: 12»;
// the choice «Файлы» is remembered for the own library and for each group on its own (a group's choice leaves the own
// library's as it was). Nothing is written before «Создать». With a one-time permission only the items are created:
// the files wait in «Файлы не переданы: 28.» with «Ссылками» and «Без файлов»; «Передать файлы» shows only when Zotero
// said it remembers the permission, also in a window opened again (remember of the preview).
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { formatSize } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { Radios } from "../../ui/Radios";
import { RegionState } from "../../ui/RegionState";
import { keep, recalled } from "../../ui/remember";
import "./i18n/load";
import "./zotero.css";

type Mode = "stored" | "linked" | "none";
/** how: the press that the count of files answers. */
type Sent = components["schemas"]["ZoteroSent"] & { how?: Mode };

const WENT: Record<Mode, string> = {
  stored: "zotero.send.sent",
  linked: "zotero.send.linked",
  none: "zotero.send.without",
};

/** The remembered «Файлы»: the own library starts at «С файлами», a group at «Без файлов». */
function first(library: string): Mode {
  const was = recalled(`zotero-files:${library}`);
  if (was === "stored" || was === "none" || (was === "linked" && library === "user")) return was;
  return library === "user" ? "stored" : "none";
}

export function SendDialog({
  records,
  library = "user",
  onClose,
}: {
  records?: string[];
  library?: string;
  /** sent: something was created, so the lists that show «В Zotero» are asked again. */
  onClose: (sent: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<Mode>(() => first(library));
  const [sent, setSent] = useState<Sent | null>(null);
  const qc = useQueryClient();
  const close = () => {
    if (sent) void qc.invalidateQueries({ queryKey: ["documents"] });
    onClose(!!sent);
  };
  const preview = useQuery({
    queryKey: ["zotero", "send", library, records ?? null],
    queryFn: async () => data(await api.POST("/zotero/send/preview", { body: { records, library } })),
    staleTime: 0,
  });
  const send = useMutation({
    mutationFn: async () => data(await api.POST("/zotero/send", { body: { records, library, files: mode } })),
    onSuccess: setSent,
  });
  const files = useMutation({
    mutationFn: async (files: Mode) =>
      // only the files of the cards this window was opened for (cards-zotero-4); no records — all of the library
      data(await api.POST("/zotero/send/files", { body: { records, library, files } })),
    onSuccess: (got, how) => setSent((was) => ({ ...was, ...got, how })),
  });
  const choose = (value: Mode) => {
    setMode(value);
    keep(`zotero-files:${library}`, value);
  };
  const p = preview.data;
  const group = library !== "user";
  const options = [
    { value: "stored" as const, label: t("zotero.send.do.stored") },
    ...(!group && (p?.linkable ?? 0) > 0
      ? [{ value: "linked" as const, label: t("zotero.send.do.linked") }]
      : []),
    { value: "none" as const, label: t("zotero.send.do.none") },
  ];
  const busy = send.isPending || files.isPending;
  const failure = send.error ?? files.error ?? preview.error;
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && !busy && close()}
      isDismissable={!busy}
      className="modal-overlay"
    >
      <Modal className="modal zsend">
        <Dialog className="modal__in">
          <Heading slot="title">{t("zotero.send.title")}</Heading>
          {!p && !preview.error && <RegionState state="loading" />}
          {p && !sent && (
            <>
              <p className="zsend__line">{t("zotero.send.there", { count: p.there })}</p>
              {(p.waiting ?? 0) > 0 && (
                // files of an earlier sending that did not go (a failed or cut off upload): reachable again
                <div className="zsend__result">
                  <p>{t("zotero.send.not_sent", { count: p.waiting })}</p>
                  <div className="zsend__actions">
                    {p.remember && (
                      <Button size="sm" isPending={files.isPending} onPress={() => files.mutate("stored")}>
                        {t("zotero.send.do.files")}
                      </Button>
                    )}
                    {!group && (
                      <Button
                        size="sm"
                        variant="ghost"
                        isDisabled={busy}
                        onPress={() => files.mutate("linked")}
                      >
                        {t("zotero.send.do.linked")}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => files.mutate("none")}>
                      {t("zotero.send.do.none")}
                    </Button>
                  </div>
                </div>
              )}
              {p.files > 0 && (
                <div className="zsend__files">
                  <span id="zsend-files">{t("zotero.send.files")}</span>
                  <Radios value={mode} onChange={choose} options={options} labelledBy="zsend-files" row />
                  {mode === "stored" && (
                    <p className="zsend__note">
                      {t("zotero.send.size", { count: p.files, size: formatSize(p.bytes, i18n.language) })}{" "}
                      {group ? t("zotero.send.group") : t("zotero.send.upload")}
                    </p>
                  )}
                  {mode === "linked" && <p className="zsend__note">{t("zotero.send.stay")}</p>}
                </div>
              )}
            </>
          )}
          {sent && (
            <div className="zsend__result" role="status">
              {sent.created !== undefined && <p>{t("zotero.send.created", { count: sent.created })}</p>}
              {sent.how && (sent.files ?? 0) > 0 && <p>{t(WENT[sent.how], { count: sent.files })}</p>}
              {sent.not_sent > 0 && <p>{t("zotero.send.not_sent", { count: sent.not_sent })}</p>}
              {sent.not_linked > 0 && <p>{t("zotero.send.not_linked", { count: sent.not_linked })}</p>}
              {sent.not_sent > 0 && (
                <div className="zsend__actions">
                  {sent.remember && (
                    <Button size="sm" isPending={files.isPending} onPress={() => files.mutate("stored")}>
                      {t("zotero.send.do.files")}
                    </Button>
                  )}
                  {!group && (
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={busy}
                      onPress={() => files.mutate("linked")}
                    >
                      {t("zotero.send.do.linked")}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => files.mutate("none")}>
                    {t("zotero.send.do.none")}
                  </Button>
                </div>
              )}
            </div>
          )}
          {failure && (
            <p className="zsend__error" role="alert">
              {errorText(failure, t("region.offline"))}
            </p>
          )}
          <div className="zsend__actions">
            <Button size="sm" variant="ghost" onPress={close} isDisabled={busy}>
              {sent ? t("window.close") : t("crystals.cancel")}
            </Button>
            {p && !sent && (
              <Button
                size="sm"
                isPending={send.isPending}
                isDisabled={p.create === 0}
                onPress={() => send.mutate()}
              >
                <Icon name="archive" />
                {t("zotero.send.do.create", { count: p.create })}
              </Button>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
