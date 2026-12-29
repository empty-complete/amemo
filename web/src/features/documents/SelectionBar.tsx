import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Check } from "../../ui/Check";
import { IconButton } from "../../ui/IconButton";
import { Leaving, useStays } from "../../ui/Leaving";
import { useReferenceWindow } from "../references/open";
import { failed, remark, say } from "../write/submitQueue";
import { useZoteroOn } from "../zotero/useZoteroOn";
import { CardAction } from "./CardAction";
import { chosenCards } from "./chosen";
import { DocumentMenu } from "./DocumentMenu";
import { askRowsAgain, CHOICE, type DocumentRowData } from "./useDocuments";
import "./i18n/load";

const Export = lazy(() => import("./Export"));

export type ActionProps = {
  /** The chosen rows, in the order of the list. */
  rows: DocumentRowData[];
  /** Called after an action changed the rows: the choice is cleared and the list asked again. */
  done: () => void;
};

/** The tick «Все»: the rows of the current filter and search. */
export type Every = {
  on: boolean;
  /** More rows than one choice takes. */
  cut: boolean;
  busy: boolean;
  error: unknown;
  pick: (on: boolean) => void;
};

export function useRestore() {
  const { t } = useTranslation();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (doc: DocumentRowData) => {
      if (doc.merged) data(await api.POST("/merges/{id}/undo", { params: { path: { id: doc.merged.id } } }));
      else data(await api.POST("/documents/restore", { body: { ids: [doc.id] } }));
    },
    onSuccess: (_, doc) => {
      if (doc.merged) remark(t("docs.page.unmerged"));
      else
        say(doc.id, t("docs.page.restored"), t("write.undo"), async () => {
          try {
            data(await api.POST("/documents/remove", { body: { ids: [doc.id] } }));
            await askRowsAgain(client);
          } catch (e) {
            failed(errorText(e, t("region.offline")));
          }
        });
      void askRowsAgain(client);
    },
    onError: (e) => failed(errorText(e, t("region.offline"))),
  });
}

export function SelectionBar({
  rows,
  done,
  clear,
  every,
}: ActionProps & { clear: () => void; every?: Every }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const list = useReferenceWindow(rows.length);
  const [dialog, setDialog] = useState<"export" | "fill" | "send">();
  const { refs, left } = chosenCards(rows);
  const cards = refs.map((ref) => ref.slice(4));
  const zotero = useZoteroOn();
  const ids = rows.filter((r) => !r.records && !r.cloud).map((r) => r.id);
  const cloud = rows.filter((r) => r.cloud).length;
  const cited = rows.length - ids.length - cloud;
  const error = (e: unknown) =>
    failed(
      e instanceof ApiError && e.code === "document_cited"
        ? t("docs.page.cited")
        : errorText(e, t("region.offline")),
    );
  const remove = useMutation({
    mutationFn: async () => {
      if (ids.length) data(await api.POST("/documents/remove", { body: { ids } }));
    },
    onSuccess: () => {
      const count = ids.length;
      const removed = cited
        ? t("docs.page.partial", { count, left: cited })
        : count === 1
          ? t("docs.page.removed")
          : t("docs.page.removed_many_docs", { count });
      const text = cloud ? `${removed}. ${t("docs.page.cloud_stay", { count: cloud })}` : removed;
      say("documents", text, t("docs.page.back"), async () => {
        try {
          data(await api.POST("/documents/restore", { body: { ids } }));
          await askRowsAgain(client);
        } catch (e) {
          error(e);
        }
      });
      done();
    },
    onError: error,
  });
  const files = rows.flatMap((r) =>
    r.object &&
    r.version &&
    r.kind === "file" &&
    ["in_place", "in_zotero", "no_place"].includes(r.state ?? "")
      ? [{ id: r.object, n: r.version }]
      : [],
  );
  const keep = useMutation({
    mutationFn: async () => {
      for (const path of files) data(await api.POST("/objects/{id}/versions/{n}/copy", { params: { path } }));
    },
    onSuccess: () => {
      // Only a live path is another copy. Zotero and held bytes cannot be the last one.
      const undoable = files.filter(({ id }) => rows.some((r) => r.object === id && r.state === "in_place"));
      if (!undoable.length) {
        remark(t("docs.page.kept"));
        done();
        return;
      }
      say("copies", t("docs.page.kept"), t("write.undo"), async () => {
        for (const path of undoable) {
          try {
            data(await api.DELETE("/objects/{id}/versions/{n}/copy", { params: { path } }));
          } catch (e) {
            error(e);
          }
        }
        await askRowsAgain(client);
      });
      done();
    },
    onError: error,
  });
  const label = t("docs.selected", { count: rows.length });
  const here = useStays();
  return (
    <section className={here ? "docs-select" : undefined} aria-label={label} hidden={!here}>
      {every && (
        <Check checked={every.on} disabled={every.busy} onChange={every.pick}>
          {label}
        </Check>
      )}
      {every?.cut && <span role="status">{t("docs.at_most", { most: CHOICE })}</span>}
      {every?.error ? <span role="alert">{errorText(every.error, t("chat.offline"))}</span> : null}
      <Button
        size="sm"
        variant="outline"
        isDisabled={!ids.length || every?.busy}
        isPending={remove.isPending}
        onPress={() => remove.mutate()}
      >
        {t("docs.page.remove")}
      </Button>
      <DocumentMenu
        label={t("docs.do.more")}
        deeds={[
          {
            id: "list",
            label: t("docs.page.list"),
            disabled: !refs.length,
            run: () => list.open({ refs }, left),
          },
          {
            id: "export",
            label: t("docs.page.export"),
            disabled: !refs.length,
            run: () => setDialog("export"),
          },
          { id: "fill", label: t("docs.page.fill"), disabled: !cards.length, run: () => setDialog("fill") },
          {
            id: "keep",
            label: t("docs.file.do.keep"),
            disabled: !files.length || keep.isPending,
            run: () => keep.mutate(),
          },
          ...(zotero
            ? [
                {
                  id: "send",
                  label: t("docs.page.send"),
                  disabled: !cards.length,
                  run: () => setDialog("send"),
                },
              ]
            : []),
        ]}
      />
      <IconButton icon="cross" label={t("docs.do.clear")} onPress={clear} />
      {list.window}
      <Leaving>
        {dialog === "export" ? (
          <Suspense fallback={null}>
            <Export
              source={{ refs }}
              count={refs.length}
              left={left.length}
              onClose={() => setDialog(undefined)}
            />
          </Suspense>
        ) : dialog ? (
          <CardAction cards={cards} action={dialog} close={() => setDialog(undefined)} done={done} />
        ) : null}
      </Leaving>
    </section>
  );
}
