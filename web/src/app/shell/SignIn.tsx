import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { auth, useAuthNeeded } from "../../api/auth";
import { draftFile, editorUnsaved, type LeftDraft, leftDrafts } from "../../features/write/drafts";
import { Check } from "../../ui/Check";
import { IconButton } from "../../ui/IconButton";
import { useCopy } from "../../ui/useCopy";

/** Вход в общую службу: служба ответила 401 — нужен токен владельца (amemo token create). Поверх интерфейса,
 * пока не войдёте; после входа запросы повторяются. */
export function SignIn() {
  const { t } = useTranslation();
  const needed = useAuthNeeded();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [remember, setRemember] = useState(false);
  // токен уже был и служба снова ответила 401 — значит, не подошёл (отозван или опечатка)
  const [rejected, setRejected] = useState(false);
  // an editor with unsaved text stays usable: the sign-in waits in a corner and takes no focus from it
  const aside = needed && editorUnsaved();
  useEffect(() => {
    if (needed && !aside) input.current?.focus();
  }, [needed, aside]);
  if (!needed) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    setRejected(true);
    auth.set(value, remember);
    setValue("");
    void qc.invalidateQueries();
  };
  const content = (
    <>
      <form className="signin__box" onSubmit={submit}>
        <h1 id="signin-title" className="title">
          {t("signin.title")}
        </h1>
        <p className="muted">{t(aside ? "signin.text_here" : "signin.why")}</p>
        {rejected && (
          <p className="fielderr" role="alert">
            {t("signin.rejected")}
          </p>
        )}
        <label className="fl">
          <span>{t("signin.token")}</span>
          <input
            ref={input}
            id="signin-token"
            className="fld"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        <Check className="chk" checked={remember} onChange={(on) => setRemember(on)}>
          {t("signin.remember")}
        </Check>
        <Button type="submit" className="pillbtn" isDisabled={!value.trim()}>
          {t("signin.enter")}
        </Button>
      </form>
      {!aside && <LeftDrafts />}
    </>
  );
  // an editor with unsaved text: a plain region in the corner; otherwise the sign-in covers the app
  return aside ? (
    <section className="signin signin--aside" aria-labelledby="signin-title">
      {content}
    </section>
  ) : (
    <div className="signin" role="dialog" aria-modal="true" aria-labelledby="signin-title">
      {content}
    </div>
  );
}

/** A file in the downloads, made in the browser: the draft needs no service. */
function download(name: string, text: string) {
  const href = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = href;
  a.download = draftFile(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** Drafts still in this browser (unsaved text): copy or download them without signing in. Nothing is removed. */
function LeftDrafts() {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("signin.copy_failed"));
  const [list] = useState<LeftDraft[]>(leftDrafts);
  if (!list.length) return null;
  return (
    <section className="signin__box signin__drafts" aria-labelledby="signin-drafts">
      <h2 id="signin-drafts" className="title">
        {t("signin.drafts")}
      </h2>
      <ul>
        {list.map((d) => {
          const name = d.name || t("signin.untitled");
          return (
            <li key={d.key}>
              <span className="signin__name">{name}</span>
              <IconButton
                icon="copy"
                label={t("signin.copy")}
                onPress={() => void copy(d.text, t("signin.copied"))}
              />
              <IconButton
                icon="download"
                label={t("signin.download")}
                onPress={() => download(d.name, d.text)}
              />
            </li>
          );
        })}
      </ul>
      <span role="status" className="muted">
        {message}
      </span>
    </section>
  );
}
