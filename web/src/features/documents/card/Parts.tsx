// Several works in one file and several files of one work on the block «Файл» (literature 6.10, lit-19). «Страницы»
// lists the cards of ranges of pages of this file; «Ещё документ» makes one more (POST /documents/{card}/parts, pages
// of the file) and opens it; «Ещё файл» adds a file amemo already knows to the card of this file (POST
// /documents/{card}/files), chosen by its name among the documents. No path is typed here.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import type { components } from "../../../api/schema";
import { Icon } from "../../../ui/icons";
import { recordPath } from "../../record/ref";
import { useDebounced } from "../../write/Suggest";
import "../i18n/load";

type ObjectView = components["schemas"]["ObjectView"];
type Rows = components["schemas"]["DocumentRows"];

const PAGES = /^\s*(\d+)\s*[-–]\s*(\d+)\s*$/;

export function Parts({ o }: { o: ObjectView }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState<"part" | "file" | null>(null);
  const [pages, setPages] = useState("");
  const [find, setFind] = useState("");
  const q = useDebounced(find.trim(), 250);
  const cards = o.cards ?? [];
  const whole = cards.find((c) => !c.part);
  const parts = cards.filter((c) => c.part);
  const id = (ref: string) => ref.replace(/^atm:/, "");
  const refresh = () => void client.invalidateQueries({ queryKey: ["object", o.id] });

  const part = useMutation({
    mutationFn: async () =>
      data(
        await api.POST("/documents/{id}/parts", {
          params: { path: { id: id(whole?.id ?? "") } },
          // the file this block shows: a card of two files must not bind the range to the first (read-5 pages-1)
          body: { pages: pages.trim().replace(/\s|–/g, (c) => (c === "–" ? "-" : "")), object: o.id },
        }),
      ),
    onSuccess: (got) => {
      refresh();
      void navigate(recordPath(`atm:${got.card}`));
    },
  });
  const file = useMutation({
    mutationFn: async (object: string) =>
      data(
        await api.POST("/documents/{id}/files", {
          params: { path: { id: id(whole?.id ?? "") } },
          body: { object },
        }),
      ),
    onSuccess: () => {
      setOpen(null);
      setFind("");
      refresh();
      void client.invalidateQueries({ queryKey: ["document-card", id(whole?.id ?? "")] });
    },
  });
  const found = useQuery({
    queryKey: ["documents", "another-file", q],
    enabled: open === "file" && q.length > 0,
    queryFn: async () => data(await api.GET("/documents", { params: { query: { q } } })) as Rows,
  });
  if (!whole) return null;
  const mine = o.id.replace(/^obj:/, "");
  const choices = (found.data?.items ?? []).filter((r) => r.object && r.kind === "file" && r.object !== mine);
  const err = part.error ?? file.error;
  return (
    <div className="file-parts">
      {parts.length > 0 && (
        <section className="file-parts__list" aria-label={t("docs.parts.pages")}>
          <h3>{t("docs.parts.pages")}</h3>
          <ul>
            {parts.map((c) => (
              <li key={c.id}>
                <span className="file-parts__range">{c.part?.replace("-", "–")}</span>
                <Link {...recordPath(c.id)}>{c.label}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="file-block__do">
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open === "part"}
          onPress={() => setOpen(open === "part" ? null : "part")}
        >
          <Icon name="plus" />
          {t("docs.file.do.another_document")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open === "file"}
          onPress={() => setOpen(open === "file" ? null : "file")}
        >
          <Icon name="plus" />
          {t("docs.file.do.another_file")}
        </Button>
      </div>
      {open === "part" && (
        <form
          className="file-block__do"
          onSubmit={(e) => {
            e.preventDefault();
            if (PAGES.test(pages)) part.mutate();
          }}
        >
          <input
            className="fld"
            aria-label={t("docs.parts.pages")}
            placeholder="120-131"
            inputMode="numeric"
            value={pages}
            onChange={(e) => setPages(e.target.value)}
          />
          <Button
            size="sm"
            variant="secondary"
            type="submit"
            isDisabled={!PAGES.test(pages) || part.isPending}
          >
            {t("docs.do.create")}
          </Button>
        </form>
      )}
      {open === "file" && (
        <div className="file-parts__find">
          <input
            className="fld"
            type="search"
            aria-label={t("docs.title")}
            value={find}
            onChange={(e) => setFind(e.target.value)}
          />
          <ul>
            {choices.map((r) => (
              <li key={r.id}>
                <Button size="sm" variant="ghost" onPress={() => file.mutate(r.object as string)}>
                  {r.name ?? r.label}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </div>
  );
}
