// «Выделения» on the page of a document (literature, lit-36; spec 9.5): highlights saved in the PDF itself and, with
// the box «Выделения из PDF», those of Zotero; one row for the same highlight. Each has its text, page and comment
// and «В запись»; a used one shows its record instead. On the page of a card the same rows stand in a closed line
// (card/CardGroups.tsx). The list asks Zotero nothing; «В запись» reads a file of Zotero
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

const keyOf = (id: string) => ["highlights", id];

/** id: of a file, or of a card: then of all the files it holds. */
export function useHighlights(id: string, on = true) {
  return useQuery({
    queryKey: keyOf(id),
    enabled: on,
    queryFn: async () => data(await api.GET("/documents/{id}/highlights", { params: { path: { id } } })),
  });
}

export function HighlightRows({ id }: { id: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const list = useHighlights(id);
  const make = useMutation({
    mutationFn: async (hid: string) =>
      data(await api.POST("/highlights/{id}/record", { params: { path: { id: hid } } })),
    onSettled: () => {
      for (const changed of [keyOf(id), ["document-card", id], ["record", `atm:${id}`], ["documents"]])
        void qc.invalidateQueries({ queryKey: changed });
    },
  });
  const got = list.data;
  if (!got) return null;
  return (
    <div>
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
    </div>
  );
}

export function Highlights({ id }: { id: string }) {
  const { t } = useTranslation();
  const got = useHighlights(id).data;
  if (!got || (got.highlights.length === 0 && !got.failed)) return null;
  const title = t("docs.highlights.count", { count: got.highlights.length });
  return (
    <section className="widget highlights" aria-label={title}>
      <h2>{title}</h2>
      <HighlightRows id={id} />
    </section>
  );
}
