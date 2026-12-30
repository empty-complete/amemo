// Retry the public list locally. A failed download never turns a retry into an upload of identifiers.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { Window, WindowFoot } from "../../ui/Window";
import { recordPath } from "../record/ref";
import { Fault } from "../settings/Row";
import { useDocument } from "./card/query";
import "./i18n/load";

function Retracted({ id }: { id: string }) {
  const card = useDocument(id, true);
  return (
    <Link {...recordPath(`atm:${id}`)} className="docs-line">
      {card.data?.label ?? "…"}&nbsp;
      <Icon name="chev" />
    </Link>
  );
}

export function Retractions({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const request = useRef<AbortController | null>(null);
  const check = useMutation({
    mutationFn: async () => {
      request.current = new AbortController();
      const { signal } = request.current;
      return data(await api.POST("/documents/retractions/check", { body: {}, signal }));
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ["documents"] });
      void client.invalidateQueries({ queryKey: ["document-card"] });
    },
  });
  const code = check.error instanceof ApiError ? check.error.code : null;
  const done = check.data;
  const count = done?.retracted.length ?? 0;
  const close = () => {
    request.current?.abort();
    onClose();
  };
  return (
    <Window title={t("docs.retract.title")} onOpenChange={(open) => !open && close()}>
      {done ? (
        <>
          <p role="status">
            {count ? t("docs.retract.found", { count, total: done.checked }) : t("docs.retract.none")}
          </p>
          {!count && <p className="muted">{t("docs.retract.compared", { count: done.checked })}</p>}
          {done.retracted.map((id) => (
            <Retracted key={id} id={id} />
          ))}
        </>
      ) : check.error ? (
        <Fault role="alert">
          {code === "lookup_busy"
            ? t("docs.page.busy")
            : code === "lookup_offline"
              ? t("docs.page.offline")
              : errorText(check.error, t("docs.page.offline"))}
        </Fault>
      ) : (
        <p role="status">{t(check.isPending ? "docs.retract.wait" : "docs.retract.list")}</p>
      )}
      <WindowFoot>
        {done || check.isPending ? (
          <Button size="sm" onPress={close}>
            {t(done ? "docs.page.done" : "docs.page.cancel")}
          </Button>
        ) : (
          <Button size="sm" onPress={() => check.mutate()}>
            {t(check.error ? "docs.page.retry" : "docs.retract.do.check")}
          </Button>
        )}
      </WindowFoot>
    </Window>
  );
}
