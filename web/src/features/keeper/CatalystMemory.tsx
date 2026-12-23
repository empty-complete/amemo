// Служебная память Каталиста и его заметки не по правилам (спецификация 2026-12-15, раздел 3): уроки о работе с
// инструментами — не записи, владелец видит их списком и удаляет; найденные обходом заметки он переносит в служебную
// память или оставляет. Только владелец кристалла; на сервере команды блока нет.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { Fold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { RelativeTime } from "../../ui/RelativeTime";
import { PersonalMemory } from "./PersonalMemory";

const LESSONS = ["catalyst-lessons"] as const;
const NOTES = ["catalyst-notes"] as const;

export function CatalystMemory() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const lessons = useQuery({
    queryKey: LESSONS,
    queryFn: async () => data(await api.GET("/maintenance/lessons")),
    retry: false,
  });
  const notes = useQuery({
    queryKey: NOTES,
    queryFn: async () => data(await api.GET("/maintenance/notes")),
    retry: false,
  });
  const refresh = () => {
    for (const k of [LESSONS, NOTES, ["records"], ["record"]]) void qc.invalidateQueries({ queryKey: k });
  };
  const remove = useMutation({
    mutationFn: async (id: string) =>
      data(await api.DELETE("/maintenance/lessons/{id}", { params: { path: { id } } })),
    onSuccess: refresh,
  });
  const decide = useMutation({
    mutationFn: async ({ ref, move }: { ref: string; move: boolean }) =>
      move
        ? data(await api.POST("/maintenance/notes/{ref}/move", { params: { path: { ref } } }))
        : data(await api.POST("/maintenance/notes/{ref}/keep", { params: { path: { ref } } })),
    onSuccess: refresh,
  });
  const flagged = notes.data?.items ?? [];
  const items = lessons.data?.items ?? [];
  return (
    <>
      <PersonalMemory />
      {flagged.length > 0 && (
        <section className="kmem" aria-labelledby="kmem-flagged">
          <h4 id="kmem-flagged" className="kmem__h">
            {t("keeper.flagged", { n: flagged.length })}
          </h4>
          <p className="muted kmem__hint">{t("keeper.flagged_info")}</p>
          <ul className="kmem__list">
            {flagged.map((n) => (
              <li key={n.ref}>
                <span className="kmem__text">
                  <strong>{n.label}</strong>
                  <span className="muted">
                    {n.problems.map((p) => t(`keeper.problem.${p}`, { defaultValue: p })).join(" · ")}
                  </span>
                </span>
                <button
                  type="button"
                  className="pillbtn"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate({ ref: n.ref, move: true })}
                >
                  {t("keeper.flagged_move")}
                </button>
                <button
                  type="button"
                  className="pillbtn kmem__keep"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate({ ref: n.ref, move: false })}
                >
                  {t("keeper.flagged_keep")}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Fold
        className="kmem keeper-set__runs"
        level={4}
        summary={<>{t("keeper.lessons", { n: items.length })}</>}
      >
        <p className="muted kmem__hint">{t("keeper.lessons_info")}</p>
        {items.length === 0 ? (
          <p className="muted">{t("keeper.lessons_empty")}</p>
        ) : (
          <ul className="kmem__list">
            {items.map((l) => (
              <li key={l.id}>
                <span className="kmem__text">
                  {l.text}
                  <span className="muted">
                    <RelativeTime at={l.created_at} />
                  </span>
                </span>
                <button
                  type="button"
                  className="iconbtn"
                  aria-label={t("keeper.lesson_delete")}
                  title={t("keeper.lesson_delete")}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(l.id)}
                >
                  <Icon name="cross" size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Fold>
    </>
  );
}
