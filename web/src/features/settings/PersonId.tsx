// «Мой id» in Settings, Profile (spec 2026-12-13-amemo-person-identity-design, «Один человек на нескольких
// машинах»): the permanent id of the person, to copy to another machine, and «Это я на другой машине» — take the id
// this person already has there (POST /identity/adopt). The service refuses the id of another person of this base
// (identity_taken); the change is confirmed first, since it changes who the records here belong to.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { IconButton } from "../../ui/IconButton";
import { InfoTip } from "../../ui/InfoTip";
import { useCopy } from "../../ui/useCopy";
// strings of the identity and project rows: a small bundle of the lazy settings chunk
import "./i18n/load";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function PersonId() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const session = useQuery(q.session());
  // only the person of their own local service: a token on a shared service cannot change the person of the base
  const own = !!session.data?.local && session.data.agent.startsWith("person:");
  const me = useQuery({
    queryKey: ["identity"],
    queryFn: async () => data(await api.GET("/identity")),
    enabled: own,
    retry: false,
  });
  const copy = useCopy(t("settings.id_copy_failed"));
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [sure, setSure] = useState(false);
  const [done, setDone] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const question = useRef<HTMLFieldSetElement>(null);
  const close = () => {
    setOpen(false);
    setSure(false);
    setText("");
    adopt.reset();
    requestAnimationFrame(() => opener.current?.focus());
  };
  const adopt = useMutation({
    mutationFn: async (uid: string) => data(await api.POST("/identity/adopt", { body: { uid } })),
    onSuccess: (next) => {
      qc.setQueryData(["identity"], next);
      qc.setQueryData(q.session().queryKey, (old) =>
        old ? { ...old, person: { uid: next.uid, name: next.name } } : old,
      );
      for (const key of ["record", "records", "changes", "history", "news"])
        void qc.invalidateQueries({ queryKey: [key] });
      setSure(false);
      setOpen(false);
      setText("");
      setDone(true);
      requestAnimationFrame(() => opener.current?.focus());
    },
    onError: () => setSure(false),
  });
  if (!own) return null;
  const mine = me.data?.uid ?? "";
  const uid = text.trim();
  const valid = UUID.test(uid);
  const same = valid && uid.toLowerCase() === mine.toLowerCase();
  const refused = adopt.error instanceof ApiError ? adopt.error : null;
  const failure = adopt.error
    ? refused?.code === "identity_taken"
      ? t("settings.adopt_taken")
      : refused?.code === "identity_remote"
        ? t("settings.adopt_remote", {
            names: ((refused.extra.crystals as string[] | undefined) ?? []).map((n) => `«${n}»`).join(", "),
          })
        : errorText(adopt.error, t("region.offline"))
    : uid && !valid
      ? t("settings.adopt_invalid")
      : same
        ? t("settings.adopt_same")
        : "";
  return (
    <>
      <div className="settings__row settings__row--flush settings__row--id">
        <span>
          <span className="settings__label">
            {t("settings.id")}
            <InfoTip>{t("settings.id_info")}</InfoTip>
          </span>
        </span>
        <span className="settings__ctl settings__id">
          {me.isError ? (
            <span className="fielderr settings__iderr" role="alert">
              {errorText(me.error, t("region.offline"))}
              <Button size="sm" variant="ghost" onPress={() => void me.refetch()}>
                {t("region.retry")}
              </Button>
            </span>
          ) : (
            <code>{mine}</code>
          )}
          <IconButton
            icon="copy"
            label={t("settings.id_copy")}
            isDisabled={!mine}
            onPress={() => void copy.copy(mine, t("settings.id_copied"))}
          />
          <IconButton
            ref={opener}
            icon="device"
            label={t("settings.adopt")}
            isDisabled={!mine}
            aria-expanded={open}
            onPress={() => {
              if (open) return close();
              setOpen(true);
              setDone(false);
              adopt.reset();
            }}
          />
        </span>
      </div>
      <span role="status" className="muted settings__note">
        {copy.message || (done ? t("settings.adopt_done") : "")}
      </span>
      {open && (
        <form
          className="settings__adopt"
          aria-label={t("settings.adopt")}
          onSubmit={(e) => {
            // Enter leads only to the question; the id is replaced only by its own button there
            e.preventDefault();
            if (!valid || same || sure) return;
            setSure(true);
            requestAnimationFrame(() => question.current?.focus());
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // the settings window stays open: Esc closes this form only
            e.preventDefault();
            e.stopPropagation();
            close();
          }}
        >
          <h3 className="settings__sub">{t("settings.adopt")}</h3>
          <p className="muted">{t("settings.adopt_intro")}</p>
          <input
            className="fld"
            aria-label={t("settings.adopt_field")}
            placeholder="0193b000-0000-7000-8000-000000000000"
            spellCheck={false}
            autoComplete="off"
            // biome-ignore lint/a11y/noAutofocus: the form opens on the person's press; the field is its only input
            autoFocus
            value={text}
            disabled={adopt.isPending}
            aria-invalid={failure ? true : undefined}
            aria-describedby={failure ? "adopt-error" : undefined}
            onChange={(e) => {
              setText(e.target.value);
              setSure(false);
              adopt.reset();
            }}
          />
          {failure && (
            <p id="adopt-error" className="fielderr" role="alert">
              {failure}
            </p>
          )}
          {sure ? (
            <fieldset
              ref={question}
              tabIndex={-1}
              className="settings__confirm"
              aria-label={t("settings.adopt_do")}
            >
              <p>{t("settings.adopt_confirm", { uid })}</p>
              <p className="muted">{t("settings.adopt_current", { uid: mine })}</p>
              <span className="settings__buttons">
                <Button
                  size="sm"
                  variant="danger"
                  isPending={adopt.isPending}
                  onPress={() => adopt.mutate(uid)}
                >
                  {t("settings.adopt_do")}
                </Button>
                <Button size="sm" variant="ghost" onPress={() => setSure(false)}>
                  {t("settings.adopt_cancel")}
                </Button>
              </span>
            </fieldset>
          ) : (
            <span className="settings__buttons">
              <Button type="submit" size="sm" isDisabled={!valid || same}>
                {t("settings.adopt_next")}
              </Button>
              <Button size="sm" variant="ghost" onPress={close}>
                {t("settings.adopt_cancel")}
              </Button>
            </span>
          )}
        </form>
      )}
    </>
  );
}
