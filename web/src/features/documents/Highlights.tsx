// «Выделения» on the page of a document (literature, lit-36; spec 9.5): highlights saved in the PDF itself and, with
// the box «Заметки и выделения», those of Zotero; one row for the same highlight. Each has its text, page and comment
// and «В запись»; a used one shows its record instead. The list asks Zotero nothing; «В запись» reads a file of Zotero
// amemo has not read yet (9.3), so the card is asked again after it. Shown only when there is a highlight or Zotero
// gave none.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { recordPath } from "../record/ref";
import "./i18n/load";
import "./documents.css";

export function Highlights({ id }: { id: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ["highlights", id];
  const list = useQuery({
    queryKey: key,
    queryFn: async () => data(await api.GET("/documents/{id}/highlights", { params: { path: { id } } })),
  });
  const make = useMutation({
    mutationFn: async (hid: string) =>
      data(await api.POST("/highlights/{id}/record", { params: { path: { id: hid } } })),
    onSettled: () => {
      for (const changed of [key, ["document-card", id], ["record", `atm:${id}`], ["documents"]])
        void qc.invalidateQueries({ queryKey: changed });
    },
  });
  const got = list.data;
  if (!got || (got.highlights.length === 0 && !got.failed)) return null;
  return (
    <section
      className="widget highlights"
      aria-label={t("docs.highlights.count", { count: got.highlights.length })}
    >
      <h2>{t("docs.highlights.count", { count: got.highlights.length })}</h2>
      {got.failed && <p className="muted">{t("docs.highlights.failed")}</p>}
      <ul className="highlights__list">
        {got.highlights.map((h) => (
          <li key={h.id} className="highlights__row">
            <blockquote style={h.color ? { borderInlineStartColor: h.color } : undefined}>
              {h.text}
            </blockquote>
            <span className="muted">
              {h.page_label ?? h.page ?? ""}
              {h.author ? ` · ${h.author}` : ""}
            </span>
            {h.comment && <p>{h.comment}</p>}
            {h.record ? (
              <Link {...recordPath(h.record)}>{t("docs.highlights.record")}</Link>
            ) : (
              h.can && (
                <Button
                  size="sm"
                  variant="ghost"
                  isPending={make.isPending && make.variables === h.id}
                  onPress={() => make.mutate(h.id)}
                >
                  {t("docs.do.to_record")}
                </Button>
              )
            )}
          </li>
        ))}
      </ul>
      {make.error && (
        <p role="alert" className="muted">
          {errorText(make.error, t("region.offline"))}
        </p>
      )}
    </section>
  );
}
