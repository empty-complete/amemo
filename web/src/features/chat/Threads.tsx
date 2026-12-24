// Список чатов: название и дата, свежие сверху. Открыть — нажатием на строку; переименовать и удалить — значками
// строки (видны при наведении и фокусе); удаление спрашивает один раз.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { IconButton } from "../../ui/IconButton";
import { RelativeTime } from "../../ui/RelativeTime";
import type { ChatSlot, Thread } from "./api";

export function Threads({
  slot,
  threads,
  listKey,
  open,
  onOpen,
  onDeleted,
}: {
  slot: ChatSlot;
  threads: Thread[];
  listKey: unknown[];
  open: string | null;
  onOpen: (id: string) => void;
  onDeleted: (id: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(
    null,
  );
  const [deleting, setDeleting] = useState<string | null>(null);
  const path = (id: string) => ({ params: { path: { slot, thread_id: id } } });
  const rename = useMutation({
    mutationFn: async ({ id, title }: { id: string; title: string }) =>
      data(
        await api.PATCH("/chat/threads/{slot}/{thread_id}", {
          ...path(id),
          body: { title },
        }),
      ),
    onSuccess: (thread) => {
      qc.setQueryData<{ threads: Thread[] }>(listKey, (old) =>
        old
          ? {
              threads: old.threads.map((x) =>
                x.id === thread.id ? thread : x,
              ),
            }
          : old,
      );
      setEditing(null);
    },
  });
  const remove = useMutation({
    mutationFn: async (id: string) =>
      data(await api.DELETE("/chat/threads/{slot}/{thread_id}", path(id))),
    onSuccess: (list, id) => {
      qc.setQueryData(listKey, list);
      setDeleting(null);
      onDeleted(id);
    },
  });
  const error = rename.error ?? remove.error;
  if (!threads.length)
    return <p className="chat-note">{t("chat.threads_empty")}</p>;
  return (
    <>
      {error && (
        <p className="chat-error" role="alert">
          {errorText(error, t("chat.offline"))}
        </p>
      )}
      <ul className="chat-threads" aria-label={t("chat.threads")}>
        {threads.map((th) => (
          <li
            key={th.id}
            className="chat-thread"
            aria-current={th.id === open || undefined}
          >
            {editing?.id === th.id ? (
              <form
                className="chat-thread__edit"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (editing.title.trim()) rename.mutate(editing);
                }}
              >
                <input
                  // biome-ignore lint/a11y/noAutofocus: поле появляется по нажатию «Переименовать»
                  autoFocus
                  aria-label={t("chat.rename")}
                  value={editing.title}
                  maxLength={120}
                  onChange={(e) =>
                    setEditing({ id: th.id, title: e.target.value })
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setEditing(null);
                    }
                  }}
                />
                <IconButton
                  icon="check"
                  label={t("chat.save")}
                  type="submit"
                  isDisabled={rename.isPending}
                />
                <IconButton
                  icon="cross"
                  label={t("chat.cancel")}
                  onPress={() => setEditing(null)}
                />
              </form>
            ) : deleting === th.id ? (
              <fieldset
                className="chat-thread__confirm"
                aria-label={t("chat.delete_confirm")}
              >
                <span>{t("chat.delete_confirm")}</span>
                <button
                  type="button"
                  className="chat-textbtn chat-textbtn--danger"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(th.id)}
                >
                  {t("chat.delete")}
                </button>
                <button
                  type="button"
                  className="chat-textbtn"
                  onClick={() => setDeleting(null)}
                >
                  {t("chat.cancel")}
                </button>
              </fieldset>
            ) : (
              <>
                <button
                  type="button"
                  className="chat-thread__open"
                  onClick={() => onOpen(th.id)}
                >
                  <span className="chat-thread__title">{th.title}</span>
                  <span className="chat-thread__date">
                    <RelativeTime at={th.updated_at} />
                  </span>
                </button>
                <span className="chat-thread__actions">
                  <IconButton
                    icon="pencil"
                    label={t("chat.rename")}
                    onPress={() => setEditing({ id: th.id, title: th.title })}
                  />
                  <IconButton
                    icon="trash"
                    label={t("chat.delete")}
                    onPress={() => setDeleting(th.id)}
                  />
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
